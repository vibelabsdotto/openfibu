import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { type DbExecutor, writeAudit } from '../common/audit';
import { masterdataWrite } from '../common/masterdata-history';
import { readOwnCompany } from '../common/own-company';
import {
  deDate,
  type ReportDocument,
  type ReportSection,
} from '../common/report-output';
import { MEMBER_CONTRIBUTION_SKR04 } from '../common/tax-cases';
import { currentTenant, tenantId } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import {
  type CompanyPartner,
  LegalFormsService,
  today,
} from '../legal-forms/legal-forms.service';
import { formatDe, fromMinor, roundMinor, toMinor } from '../money';
import { ledgerFacts, VAT_ACCOUNT } from '../nonprofit/facts';
import { SpheresService } from '../nonprofit/spheres.service';
import type { CreatePlanDto, PlanQueryDto, SavePlanDto } from './dto';
import {
  allocate,
  type Allocation,
  DISTRIBUTION_KEYS,
  type DistributionKey,
  PlanError,
  type PlanPosition,
  type PlanUnit,
  settle,
  type StatementAllocation,
  type VatShare,
} from './plan';

export type PlanKind = 'budget' | 'statement';
interface OtherAsset {
  label: string;
  amount: number | null;
}
interface AssetLine {
  label: string;
  amount: number;
}
/** Vermögensbericht, § 28 Abs. 4 WEG. Minor units. */
interface AssetReport {
  as_of: string;
  reserve_opening: number;
  reserve_added: number;
  reserve_used: number;
  reserve_closing: number;
  money: AssetLine[];
  receivables: AssetLine[];
  liabilities: AssetLine[];
}
interface StoredReport {
  reserve_opening?: number;
  other_assets?: OtherAsset[];
  void_reason?: string;
  /** Frozen with the resolution. */
  assets?: AssetReport;
}
interface PlanRow {
  id: string;
  year: number;
  kind: PlanKind;
  version: number;
  status: 'draft' | 'resolved' | 'void';
  positions: PlanPosition[];
  reserve_amount: string;
  allocations: (Allocation | StatementAllocation)[];
  report: StoredReport;
  resolved_on: string | null;
  note: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}
const COLUMNS = sql`id, year, kind, version, status, positions, reserve_amount,
  allocations, report, resolved_on::text, note, created_by, created_at, updated_at`;
const KIND_LABEL = {
  budget: 'Wirtschaftsplan',
  statement: 'Jahresabrechnung',
} as const;
/** § 28 Abs. 1 WEG: both cover the calendar year. */
const yearRange = (year: number) => ({
  from: `${year}-01-01`,
  to: `${year}-12-31`,
});
const RESERVE_ACCOUNT = '4094';
/** Number of a fee run item: with VAT its income stands on 4400 or 4300. */
const FEE_ITEM = /^BL-[0-9A-F]{8}-[0-9A-F]+$/;

/** Wirtschaftsplan, Jahresabrechnung and Vermögensbericht (§ 28 WEG). */
@Injectable()
export class CommunityService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly legalForms: LegalFormsService,
    private readonly spheres: SpheresService,
  ) {}

  private get db(): DbExecutor {
    return this.databaseService.db;
  }

  private async assertCommunity(exec: DbExecutor) {
    const state = await this.legalForms.profileOn(today(), exec);
    if (state?.form.capital !== 'community')
      throw new ConflictException({
        error: 'community_required',
        message: 'Das gibt es nur für Wohnungseigentümergemeinschaften.',
      });
  }

  /** The community waived the exemption (§ 9 Abs. 1 UStG) on that day. */
  private async withVat(day: string, exec: DbExecutor): Promise<boolean> {
    const state = await this.legalForms.profileOn(day, exec);
    return !!state?.form.vat_option && state.profile.vat_status === 'regular';
  }

  /** One entry per unit; the owner is the one of the given day. */
  async units(day: string, exec: DbExecutor = this.db): Promise<PlanUnit[]> {
    const owners = (await this.legalForms.partners(exec)).filter(
      (p) =>
        p.role === 'unit_owner' &&
        (!p.joined_on || p.joined_on <= day) &&
        (!p.left_on || p.left_on >= day),
    );
    const vat = await this.withVat(day, exec);
    return owners
      .map((p) => ({
        key: unitKey(p),
        partner_id: p.id,
        name: p.name,
        unit_label: p.unit_label,
        shares: p.share_parts ?? 0,
        units: p.unit_count ?? 1,
        ...(vat && p.extras.vat_option === true
          ? { vat_option: true as const }
          : {}),
      }))
      .sort((a, b) =>
        (a.unit_label || a.name).localeCompare(b.unit_label || b.name, 'de', {
          numeric: true,
        }),
      );
  }

  private ownersDay(kind: PlanKind, year: number): string {
    const { from, to } = yearRange(year);
    if (kind === 'statement') return to;
    const now = today();
    return now < from ? from : now > to ? to : now;
  }

  private async rows(exec: DbExecutor): Promise<PlanRow[]> {
    const res = await exec.execute(
      sql`select ${COLUMNS} from community_plans where tenant_id = ${tenantId()}
        order by year desc, kind, version desc`,
    );
    return res.rows as PlanRow[];
  }

  async row(id: string, exec: DbExecutor, lock = false): Promise<PlanRow> {
    const res = await exec.execute(
      sql`select ${COLUMNS} from community_plans
        where tenant_id = ${tenantId()} and id = ${id} ${lock ? sql`for update` : sql``}`,
    );
    const row = res.rows[0] as PlanRow | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return row;
  }

  /** The newest resolved version counts. */
  private async valid(
    exec: DbExecutor,
    kind: PlanKind,
    year: number,
  ): Promise<PlanRow | undefined> {
    return (await this.rows(exec)).find(
      (r) => r.kind === kind && r.year === year && r.status === 'resolved',
    );
  }

  /** Costs, other income and reserve contributions of the year as booked.
   * The statement holds income as well (§ 28 Abs. 2 Satz 2 WEG): interest or
   * rent lower the costs. What the owners pay in is no such income. */
  private async ledger(exec: DbExecutor, year: number) {
    const { from, to } = yearRange(year);
    const { facts } = await ledgerFacts(exec, from, to, true);
    const vat = await this.withVat(to, exec);
    const cents = (amount: number) => Math.round(amount / 100) * 100;
    const costs = new Map<string, { amount: number; tax: number }>();
    for (const f of facts)
      if (
        (f.direction === 'expense' || f.direction === 'investment') &&
        // VAT settled with the tax office is no cost of the owners.
        !(vat && VAT_ACCOUNT.test(f.account))
      ) {
        const sum = costs.get(f.account_name) ?? { amount: 0, tax: 0 };
        sum.amount += f.gross;
        sum.tax += f.tax;
        costs.set(f.account_name, sum);
      }
    const income = new Map<string, number>();
    for (const f of facts)
      if (
        f.direction === 'income' &&
        !VAT_ACCOUNT.test(f.account) &&
        !(MEMBER_CONTRIBUTION_SKR04 as readonly string[]).includes(f.account) &&
        !FEE_ITEM.test(f.document_number ?? '')
      )
        // VAT on it goes to the tax office.
        income.set(
          f.account_name,
          (income.get(f.account_name) ?? 0) + f.gross - f.tax,
        );
    return {
      costs: [
        ...[...costs].map(([cost_type, sum]) => ({
          cost_type,
          amount: cents(sum.amount),
          ...(vat && sum.tax ? { input_tax: cents(sum.tax) } : {}),
        })),
        ...[...income]
          .filter(([, amount]) => amount !== 0)
          .map(([cost_type, amount]) => ({
            cost_type,
            amount: -cents(amount),
          })),
      ],
      reserve_added: facts
        .filter(
          (f) => f.direction === 'income' && f.account === RESERVE_ACCOUNT,
        )
        .reduce((sum, f) => sum + f.gross, 0),
    };
  }

  /** Paid advances per unit for the plan year, up to its last day. */
  private async paidAdvances(exec: DbExecutor, year: number) {
    const res = await exec.execute(sql`
      select p.id, p.unit_label, sum(i.amount) as paid
      from fee_run_items i
      join fee_runs r on r.tenant_id = i.tenant_id and r.id = i.run_id
      join community_plans c on c.tenant_id = r.tenant_id and c.id = r.plan_id
      join company_partners p on p.tenant_id = i.tenant_id and p.id = i.partner_id
      where i.tenant_id = ${tenantId()} and r.status = 'posted'
        and c.kind = 'budget' and c.year = ${year}
        and i.payment_booking_id is not null and i.paid_on <= ${yearRange(year).to}
        and not exists (select 1 from bookings x where x.tenant_id = i.tenant_id
          and x.reversal_of = i.payment_booking_id)
      group by p.id, p.unit_label`);
    const paid = new Map<string, number>();
    for (const r of res.rows as {
      id: string;
      unit_label: string;
      paid: string;
    }[]) {
      const key = unitKey(r);
      paid.set(key, (paid.get(key) ?? 0) + Number(r.paid));
    }
    return paid;
  }

  /** What a draft would resolve; nothing is written. */
  private async compute(exec: DbExecutor, row: PlanRow) {
    const units = await this.units(this.ownersDay(row.kind, row.year), exec);
    const issues: { code: string; message: string }[] = [];
    let allocations: (Allocation | StatementAllocation)[] = [];
    const twice = units.find(
      (u, i) => units.findIndex((x) => x.key === u.key) !== i,
    );
    try {
      if (twice)
        throw new PlanError(
          'unit_twice',
          `Die Einheit „${twice.unit_label}“ hat mehrere Eigentümer. Trage sie als einen Eintrag ein.`,
        );
      if (!row.positions.length && !Number(row.reserve_amount))
        throw new PlanError('positions_missing', 'Trage die Kosten ein.');
      allocations = allocate(row.positions, Number(row.reserve_amount), units);
    } catch (error) {
      if (!(error instanceof PlanError)) throw error;
      issues.push({ code: error.code, message: error.message });
    }
    let assets: AssetReport | undefined;
    if (row.kind === 'statement') {
      const budget = await this.valid(exec, 'budget', row.year);
      const paid = await this.paidAdvances(exec, row.year);
      const changed = budget
        ? units.find((u) => {
            const due = budget.allocations.find((b) => b.key === u.key);
            return due && !!due.vat !== !!u.vat_option;
          })
        : undefined;
      if (changed)
        issues.push({
          code: 'vat_option_changed',
          message: `Bei „${changed.unit_label || changed.name}“ passt die Umsatzsteuer nicht zum Wirtschaftsplan ${row.year}. Beschließe den Plan neu oder ändere den Eigentümer.`,
        });
      const statement = settle(
        allocations,
        new Map(
          allocations.map((a) => {
            const due = budget?.allocations.find((b) => b.key === a.key);
            return [
              a.key,
              {
                costs: due?.cost_total ?? 0,
                reserve: due?.reserve ?? 0,
                paid: paid.get(a.key) ?? 0,
                vat: due?.vat,
              },
            ];
          }),
        ),
      );
      allocations = statement;
      assets = await this.assetReport(exec, row, statement);
    }
    return { units, allocations, issues, assets };
  }

  private async assetReport(
    exec: DbExecutor,
    row: PlanRow,
    allocations: StatementAllocation[],
  ): Promise<AssetReport> {
    const { to } = yearRange(row.year);
    const books = await this.spheres.assets(to);
    const lines = (key: string): AssetLine[] =>
      books.groups
        .filter((g) => g.key === key)
        .flatMap((g) =>
          g.rows.map((r) => ({
            label: `${r.account} ${r.name}`,
            amount: toMinor(r.amount),
          })),
        );
    const { reserve_added } = await this.ledger(exec, row.year);
    const opening = row.report.reserve_opening ?? 0;
    const used = row.positions
      .filter((p) => p.from_reserve)
      .reduce((sum, p) => sum + p.amount, 0);
    return {
      as_of: to,
      reserve_opening: opening,
      reserve_added,
      reserve_used: used,
      reserve_closing: opening + reserve_added - used,
      money: lines('money'),
      receivables: [
        ...allocations
          .filter((a) => a.arrears > 0)
          .map((a) => ({
            label: `Offenes Hausgeld ${a.unit_label || a.name}`,
            amount: a.arrears,
          })),
        ...lines('receivables'),
      ],
      liabilities: lines('liabilities'),
    };
  }

  private async view(exec: DbExecutor, row: PlanRow) {
    const frozen = row.status !== 'draft';
    const live = frozen ? null : await this.compute(exec, row);
    return {
      id: row.id,
      year: row.year,
      kind: row.kind,
      version: row.version,
      status: row.status,
      positions: row.positions.map((p) => ({
        ...p,
        amount: fromMinor(p.amount),
        ...(p.input_tax === undefined
          ? {}
          : { input_tax: fromMinor(p.input_tax) }),
      })),
      vat: vatSummary(row.positions, live?.allocations ?? row.allocations),
      reserve_amount: fromMinor(Number(row.reserve_amount)),
      cost_total: fromMinor(
        row.positions
          .filter((p) => !p.from_reserve)
          .reduce((sum, p) => sum + p.amount, 0),
      ),
      units: live?.units ?? null,
      allocations: (live?.allocations ?? row.allocations).map(euroAllocation),
      issues: live?.issues ?? [],
      assets: euroAssets(live?.assets ?? row.report.assets),
      reserve_opening: fromMinor(row.report.reserve_opening ?? 0),
      other_assets: (row.report.other_assets ?? []).map((a) => ({
        ...a,
        amount: a.amount === null ? null : fromMinor(a.amount),
      })),
      void_reason: row.report.void_reason ?? '',
      resolved_on: row.resolved_on,
      note: row.note,
      created_by: row.created_by,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
    };
  }

  async list(query: PlanQueryDto) {
    await this.assertCommunity(this.db);
    const rows = (await this.rows(this.db)).filter(
      (r) =>
        (!query.year || r.year === query.year) &&
        (!query.kind || r.kind === query.kind),
    );
    return {
      distribution_keys: DISTRIBUTION_KEYS,
      data: rows.map((r) => ({
        id: r.id,
        year: r.year,
        kind: r.kind,
        version: r.version,
        status: r.status,
        resolved_on: r.resolved_on,
        reserve_amount: fromMinor(Number(r.reserve_amount)),
        cost_total: fromMinor(
          r.positions
            .filter((p) => !p.from_reserve)
            .reduce((sum, p) => sum + p.amount, 0),
        ),
      })),
      total: rows.length,
    };
  }

  async get(id: string) {
    await this.assertCommunity(this.db);
    return this.view(this.db, await this.row(id, this.db));
  }

  /** Starting values for a new plan or statement; nothing is written. */
  async proposal(kind: PlanKind, year?: number) {
    await this.assertCommunity(this.db);
    const thisYear = Number(today().slice(0, 4));
    const y = year ?? (kind === 'budget' ? thisYear + 1 : thisYear - 1);
    const budget = await this.valid(this.db, 'budget', y);
    const before = await this.valid(this.db, 'budget', y - 1);
    const lastStatement = await this.valid(this.db, 'statement', y - 1);
    const keys = new Map(
      [
        ...(before?.positions ?? []),
        ...(lastStatement?.positions ?? []),
        ...(budget?.positions ?? []),
      ].map((p) => [p.cost_type, p] as const),
    );
    let source: 'books' | 'budget' | 'statement' | 'previous_books';
    let positions: Pick<PlanPosition, 'cost_type' | 'amount' | 'input_tax'>[];
    if (kind === 'statement') {
      source = 'books';
      positions = (await this.ledger(this.db, y)).costs;
    } else if (before) {
      source = 'budget';
      positions = before.positions;
    } else if (lastStatement) {
      source = 'statement';
      positions = lastStatement.positions.filter((p) => !p.from_reserve);
    } else {
      source = 'previous_books';
      positions = (await this.ledger(this.db, y - 1)).costs;
    }
    return {
      kind,
      year: y,
      source,
      distribution_keys: DISTRIBUTION_KEYS,
      units: await this.units(this.ownersDay(kind, y)),
      positions: positions.map((p) => {
        const known = keys.get(p.cost_type);
        return {
          cost_type: p.cost_type,
          amount: fromMinor(p.amount),
          distribution_key: known?.distribution_key ?? 'shares',
          // Usage is measured every year, so only the plan reuses it.
          values: kind === 'budget' && known?.values ? known.values : undefined,
          from_reserve: false,
          ...(p.input_tax ? { input_tax: fromMinor(p.input_tax) } : {}),
          ...(known?.tax_rate ? { tax_rate: known.tax_rate } : {}),
        };
      }),
      reserve_amount: fromMinor(
        Number((kind === 'statement' ? budget : before)?.reserve_amount ?? 0),
      ),
      reserve_opening: fromMinor(
        lastStatement?.report.assets?.reserve_closing ?? 0,
      ),
      other_assets: (lastStatement?.report.other_assets ?? []).map((a) => ({
        ...a,
        amount: a.amount === null ? null : fromMinor(a.amount),
      })),
      budget_resolved: !!budget,
    };
  }

  async save(dto: SavePlanDto | CreatePlanDto, id?: string) {
    const positions: PlanPosition[] = dto.positions.map((p) => {
      const values = p.distribution_key === 'usage' ? (p.values ?? {}) : null;
      if (
        values &&
        Object.values(values).some(
          (v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0,
        )
      )
        throw new BadRequestException({
          error: 'values_invalid',
          message: `„${p.cost_type}“: Die Werte müssen Zahlen ab 0 sein.`,
        });
      const amount = toMinor(p.amount);
      const inputTax = toMinor(p.input_tax ?? 0);
      if (inputTax * amount < 0 || Math.abs(inputTax) > Math.abs(amount))
        throw new BadRequestException({
          error: 'input_tax_invalid',
          message: `„${p.cost_type}“: Die enthaltene Umsatzsteuer passt nicht zum Betrag.`,
        });
      return {
        cost_type: p.cost_type,
        amount,
        distribution_key: p.distribution_key,
        ...(values ? { values } : {}),
        ...(p.from_reserve ? { from_reserve: true } : {}),
        ...(inputTax ? { input_tax: inputTax } : {}),
        ...(p.tax_rate === 7 ? { tax_rate: 7 as const } : {}),
      };
    });
    const report: StoredReport = {
      reserve_opening: toMinor(dto.reserve_opening ?? 0),
      other_assets: (dto.other_assets ?? []).map((a) => ({
        label: a.label,
        amount:
          a.amount === null || a.amount === undefined
            ? null
            : toMinor(a.amount),
      })),
    };
    return masterdataWrite(this.databaseService, async (tx) => {
      await this.assertCommunity(tx);
      const before = id ? await this.row(id, tx, true) : null;
      if (before && before.status !== 'draft') throw notDraft();
      const actor = currentTenant().email;
      const planId = id ?? randomUUID();
      if (before)
        await tx.execute(sql`update community_plans set positions = ${JSON.stringify(positions)}::jsonb,
          reserve_amount = ${toMinor(dto.reserve_amount)}, report = ${JSON.stringify(report)}::jsonb,
          note = ${dto.note ?? before.note}, updated_at = clock_timestamp()
          where tenant_id = ${tenantId()} and id = ${planId}`);
      else {
        const { kind, year } = dto as CreatePlanDto;
        const draft = (await this.rows(tx)).find(
          (r) => r.kind === kind && r.year === year && r.status === 'draft',
        );
        if (draft)
          throw new ConflictException({
            error: 'plan_draft_exists',
            message: `Für ${year} gibt es schon einen Entwurf. Bearbeite ihn weiter.`,
            id: draft.id,
          });
        await tx.execute(sql`insert into community_plans
          (id, tenant_id, year, kind, version, positions, reserve_amount, report, note, created_by)
          values (${planId}, ${tenantId()}, ${year}, ${kind},
            (select coalesce(max(version), 0) + 1 from community_plans
              where tenant_id = ${tenantId()} and year = ${year} and kind = ${kind}),
            ${JSON.stringify(positions)}::jsonb, ${toMinor(dto.reserve_amount)},
            ${JSON.stringify(report)}::jsonb, ${dto.note ?? ''}, ${actor})`);
      }
      return this.audited(tx, planId, before, before ? 'update' : 'create');
    });
  }

  private async audited(
    tx: DbExecutor,
    id: string,
    before: PlanRow | null,
    action: string,
    reason?: string,
  ) {
    const after = await this.row(id, tx);
    await writeAudit(tx, {
      actor: currentTenant().email,
      action: `community_plan.${action}`,
      entity: 'community_plan',
      entityId: id,
      ...(reason ? { reason } : {}),
      before,
      after,
    });
    return this.view(tx, after);
  }

  /** Freezes the result per owner with the date of the owners' decision. */
  async resolve(id: string, resolvedOn: string) {
    if (resolvedOn > today())
      throw new BadRequestException({
        error: 'resolution_in_future',
        message: 'Der Beschluss liegt in der Zukunft.',
      });
    return masterdataWrite(this.databaseService, async (tx) => {
      await this.assertCommunity(tx);
      const before = await this.row(id, tx, true);
      if (before.status !== 'draft') throw notDraft();
      if (
        before.kind === 'statement' &&
        resolvedOn <= yearRange(before.year).to
      )
        throw new BadRequestException({
          error: 'year_not_over',
          message:
            'Die Jahresabrechnung wird erst nach Ablauf des Jahres beschlossen (§ 28 Abs. 2 WEG).',
        });
      const result = await this.compute(tx, before);
      if (result.issues.length)
        throw new ConflictException({
          error: result.issues[0].code,
          message: result.issues[0].message,
          issues: result.issues,
        });
      await tx.execute(sql`update community_plans set status = 'resolved', resolved_on = ${resolvedOn},
        allocations = ${JSON.stringify(result.allocations)}::jsonb,
        report = ${JSON.stringify({ ...before.report, ...(result.assets ? { assets: result.assets } : {}) })}::jsonb,
        updated_at = clock_timestamp() where tenant_id = ${tenantId()} and id = ${id}`);
      return this.audited(tx, id, before, 'resolve');
    });
  }

  async void(id: string, reason: string) {
    return masterdataWrite(this.databaseService, async (tx) => {
      const before = await this.row(id, tx, true);
      if (before.status !== 'resolved')
        throw new ConflictException({
          error: 'plan_not_resolved',
          message: 'Nur ein beschlossener Stand kann aufgehoben werden.',
        });
      await this.assertUnused(tx, id);
      await tx.execute(sql`update community_plans set status = 'void',
        report = ${JSON.stringify({ ...before.report, void_reason: reason })}::jsonb,
        updated_at = clock_timestamp() where tenant_id = ${tenantId()} and id = ${id}`);
      return this.audited(tx, id, before, 'void', reason);
    });
  }

  private async assertUnused(tx: DbExecutor, id: string) {
    const used = await tx.execute(
      sql`select 1 from fee_runs where tenant_id = ${tenantId()} and plan_id = ${id} and status <> 'reversed' limit 1`,
    );
    if (used.rows.length)
      throw new ConflictException({
        error: 'plan_in_use',
        message: 'Dazu läuft schon Hausgeld. Nimm es zuerst zurück.',
      });
  }

  async remove(id: string) {
    return masterdataWrite(this.databaseService, async (tx) => {
      const before = await this.row(id, tx, true);
      if (before.status !== 'draft') throw notDraft();
      await tx.execute(
        sql`delete from community_plans where tenant_id = ${tenantId()} and id = ${id}`,
      );
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'community_plan.delete',
        entity: 'community_plan',
        entityId: id,
        before,
      });
      return { ok: true };
    });
  }

  // -- print -------------------------------------------------------------

  async document(id: string, unit?: string): Promise<ReportDocument> {
    const plan = await this.get(id);
    const own = await readOwnCompany(this.db);
    if (!plan.allocations.length)
      throw new ConflictException({
        error: plan.issues[0]?.code ?? 'positions_missing',
        message: plan.issues[0]?.message ?? 'Trage die Kosten ein.',
      });
    const selected = unit
      ? plan.allocations.filter((a) => a.key === unit)
      : plan.allocations;
    if (!selected.length) throw new NotFoundException({ error: 'not_found' });
    const keyLabel = (key: DistributionKey) =>
      DISTRIBUTION_KEYS.find((k) => k.key === key)!.label;
    const minor = (v: number) => toMinor(v);
    const isStatement = plan.kind === 'statement';
    const costs: ReportSection = {
      heading: isStatement ? 'Ausgaben' : 'Geplante Ausgaben',
      columns: ['Kostenart', 'Verteilung nach', 'Betrag'],
      rows: [
        ...plan.positions.map((p) => ({
          cells: [
            p.cost_type,
            p.from_reserve
              ? 'aus der Erhaltungsrücklage'
              : keyLabel(p.distribution_key),
            minor(p.amount),
          ],
        })),
        {
          cells: ['Umgelegte Kosten', '', minor(plan.cost_total)],
          strong: true,
        },
        {
          cells: [
            'Beitrag zur Erhaltungsrücklage',
            keyLabel('shares'),
            minor(plan.reserve_amount),
          ],
        },
      ],
    };
    const owners: ReportSection = {
      heading: 'Je Eigentümer',
      columns: isStatement
        ? [
            'Einheit',
            'Kosten',
            'Vorschüsse',
            'Nachschuss / Guthaben (−)',
            'Offen',
          ]
        : ['Einheit', 'Kosten', 'Rücklage', 'Im Jahr', 'Im Monat'],
      rows: selected.map((a) => ({
        cells: [
          [a.unit_label, a.name].filter(Boolean).join(', '),
          minor(a.cost_total),
          ...(isStatement
            ? [
                minor(a.advance_due ?? 0),
                minor(a.adjustment ?? 0),
                minor(a.arrears ?? 0),
              ]
            : [
                minor(a.reserve),
                minor(a.total),
                roundMinor(minor(a.total) / 12 / 100) * 100,
              ]),
        ],
      })),
    };
    const sheets: ReportSection[] = selected.map((a) => ({
      heading: `Einzelblatt ${[a.unit_label, a.name].filter(Boolean).join(', ')}`,
      ...(a.vat
        ? {
            note: 'Mit Umsatzsteuer: Anteile ohne die Umsatzsteuer der Lieferanten.',
          }
        : {}),
      columns: ['Kostenart', 'Gesamt', 'Anteil'],
      rows: [
        ...a.costs.map((c) => ({
          cells: [
            c.cost_type,
            minor(
              plan.positions
                .filter((p) => !p.from_reserve && p.cost_type === c.cost_type)
                .reduce((sum, p) => sum + p.amount, 0),
            ),
            minor(c.amount),
          ],
        })),
        ...(a.vat ?? []).map((v) => ({
          cells: [
            `Umsatzsteuer ${v.rate} % auf ${formatDe(minor(v.net))} EUR`,
            '',
            minor(v.tax),
          ],
        })),
        {
          cells: ['Kosten', minor(plan.cost_total), minor(a.cost_total)],
          strong: true,
        },
        {
          cells: [
            'Beitrag zur Erhaltungsrücklage',
            minor(plan.reserve_amount),
            minor(a.reserve),
          ],
        },
        ...(isStatement
          ? [
              {
                cells: [
                  'Beschlossene Vorschüsse auf die Kosten',
                  '',
                  minor(a.advance_due ?? 0),
                ],
              },
              {
                cells: [
                  (a.adjustment ?? 0) < 0 ? 'Guthaben' : 'Nachschuss',
                  '',
                  minor(Math.abs(a.adjustment ?? 0)),
                ],
                strong: true,
              },
              {
                cells: [
                  'Noch nicht gezahltes Hausgeld',
                  '',
                  minor(a.arrears ?? 0),
                ],
              },
            ]
          : []),
      ],
    }));
    const assets = plan.assets;
    const report: ReportSection[] = assets
      ? [
          {
            heading: `Vermögensbericht zum ${deDate(assets.as_of)}`,
            columns: ['Posten', 'Betrag'],
            rows: [
              {
                cells: [
                  'Erhaltungsrücklage am Jahresanfang',
                  minor(assets.reserve_opening),
                ],
              },
              { cells: ['Eingezahlt', minor(assets.reserve_added)] },
              { cells: ['Entnommen', -minor(assets.reserve_used)] },
              {
                cells: [
                  'Erhaltungsrücklage am Jahresende',
                  minor(assets.reserve_closing),
                ],
                strong: true,
              },
              ...[...assets.money, ...assets.receivables].map((l) => ({
                cells: [l.label, minor(l.amount)],
              })),
              ...assets.liabilities.map((l) => ({
                cells: [`Schulden: ${l.label}`, -minor(l.amount)],
              })),
              ...plan.other_assets.map((l) => ({
                cells: [l.label, l.amount === null ? '' : minor(l.amount)],
              })),
            ],
          },
        ]
      : [];
    return {
      title: `${KIND_LABEL[plan.kind]} ${plan.year}`,
      issuer: own.name,
      subtitle: [
        '01.01. bis 31.12.',
        plan.status === 'resolved'
          ? `beschlossen am ${deDate(plan.resolved_on ?? '')}`
          : plan.status === 'void'
            ? 'aufgehoben'
            : 'Entwurf',
        `Fassung ${plan.version}`,
      ].join(', '),
      sections: unit
        ? [...sheets, ...report]
        : [costs, owners, ...report, ...sheets],
    };
  }
}

export const unitKey = (p: Pick<CompanyPartner, 'id' | 'unit_label'>) =>
  p.unit_label || p.id;

const notDraft = () =>
  new ConflictException({
    error: 'plan_not_draft',
    message:
      'Dieser Stand ist schon beschlossen. Lege für Änderungen eine neue Fassung an.',
  });

const euroVat = (v: VatShare) => ({
  rate: v.rate,
  net: fromMinor(v.net),
  tax: fromMinor(v.tax),
});

function euroAllocation(a: Allocation | StatementAllocation) {
  const statement = 'advance_due' in a ? a : null;
  return {
    key: a.key,
    partner_id: a.partner_id,
    name: a.name,
    unit_label: a.unit_label,
    costs: a.costs.map((c) => ({
      cost_type: c.cost_type,
      amount: fromMinor(c.amount),
    })),
    vat: a.vat ? a.vat.map(euroVat) : null,
    adjustment_vat: statement?.adjustment_vat?.map(euroVat) ?? null,
    cost_total: fromMinor(a.cost_total),
    reserve: fromMinor(a.reserve),
    total: fromMinor(a.total),
    advance_due: statement ? fromMinor(statement.advance_due) : null,
    adjustment: statement ? fromMinor(statement.adjustment) : null,
    reserve_due: statement ? fromMinor(statement.reserve_due) : null,
    paid: statement ? fromMinor(statement.paid) : null,
    arrears: statement ? fromMinor(statement.arrears) : null,
  };
}

/** Input tax of the year and the part that belongs to owners with VAT. */
function vatSummary(
  positions: readonly PlanPosition[],
  allocations: readonly Allocation[],
) {
  const taxed = allocations.filter((a) => a.vat);
  if (!taxed.length) return null;
  const charged = positions.filter((p) => !p.from_reserve);
  const rows = charged.map((p, i) => {
    const total = p.input_tax ?? 0;
    const deductible = taxed.reduce(
      (sum, a) => sum + (a.costs[i].input_tax ?? 0),
      0,
    );
    return {
      cost_type: p.cost_type,
      input_tax: fromMinor(total),
      deductible: fromMinor(deductible),
      deductible_percent: total
        ? Math.round((deductible / total) * 1_000_000) / 10_000
        : null,
    };
  });
  const sum = (key: 'input_tax' | 'deductible') =>
    fromMinor(rows.reduce((n, r) => n + toMinor(r[key]), 0));
  return {
    owners: taxed.length,
    tax: fromMinor(
      taxed.reduce((n, a) => n + a.vat!.reduce((m, v) => m + v.tax, 0), 0),
    ),
    input_tax: sum('input_tax'),
    deductible: sum('deductible'),
    positions: rows,
  };
}

function euroAssets(a: AssetReport | undefined) {
  if (!a) return null;
  const lines = (list: AssetLine[]) =>
    list.map((l) => ({ ...l, amount: fromMinor(l.amount) }));
  return {
    as_of: a.as_of,
    reserve_opening: fromMinor(a.reserve_opening),
    reserve_added: fromMinor(a.reserve_added),
    reserve_used: fromMinor(a.reserve_used),
    reserve_closing: fromMinor(a.reserve_closing),
    money: lines(a.money),
    receivables: lines(a.receivables),
    liabilities: lines(a.liabilities),
  };
}
