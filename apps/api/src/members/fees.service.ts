import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { readBankAllocation } from '../bookings/bank-allocation';
import { BookingsService } from '../bookings/bookings.service';
import { type DbExecutor, writeAudit } from '../common/audit';
import { addBookingEvidence } from '../common/booking-evidence';
import { masterdataWrite } from '../common/masterdata-history';
import { readOwnCompany } from '../common/own-company';
import {
  deDate,
  type ReportDocument,
  reportPdf,
} from '../common/report-output';
import { currentTenant, tenantId } from '../common/tenant';
import { deleteWorkflowRecord } from '../common/workflow-removal';
import { DatabaseService } from '../database/database.service';
import { DocumentsService } from '../documents/documents.service';
import { EuerService } from '../euer/euer.service';
import { BilanzService } from '../bilanz/bilanz.service';
import { DEBTOR_ACCOUNT_NUMBER } from '../invoices/invoice-math';
import {
  type CompanyPartner,
  LegalFormsService,
  today,
} from '../legal-forms/legal-forms.service';
import { fiscalYearAt, fiscalYears } from '../legal-forms/profile';
import { formatPlain, fromMinor, toMinor } from '../money';
import type { Sphere } from '../nonprofit/rules';
import { CommunityService, unitKey } from './community.service';
import type {
  CreateFeeRunDto,
  FeeItemDto,
  FeePaymentDto,
  FeeRunInputDto,
} from './dto';
import {
  type Allocation,
  feeFor,
  monthsPart,
  type StatementAllocation,
  vatMonths,
  type VatRate,
  type VatShare,
} from './plan';

type RunStatus = 'draft' | 'posted' | 'reversed';
interface RunRow {
  id: string;
  kind: 'membership' | 'housing' | 'share';
  label: string;
  period_from: string;
  period_to: string;
  due_on: string;
  status: RunStatus;
  plan_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}
interface ItemRow {
  id: string;
  run_id: string;
  partner_id: string;
  amount: string;
  booking_id: string | null;
  payment_booking_id: string | null;
  paid_on: string | null;
  note: string;
  name: string;
  contact_id: string | null;
  member_number: string;
  unit_label: string;
  /** Payment exists and was not reversed. */
  paid: boolean;
  payment_status: string | null;
}
const RUN = sql`id, kind, label, period_from::text, period_to::text, due_on::text,
  status, plan_id, created_by, created_at, updated_at`;
const TAX = {
  tax_category: 'non-taxable-outside-exchange',
  tax_subcase: 'member-contribution',
  tax_rate_status: 'not-applicable',
  input_tax_deduction: 'not-applicable',
  posting_kind: 'manual',
} as const;
/** 1600 to 1629 cash, 18xx bank; the only sides the tax case accepts. */
const MONEY_ACCOUNT = '^(16[0-2][0-9]|18[0-9]{2})$';
const FEE_ACCOUNT = { number: '4090', name: 'Mitgliedsbeiträge' };
const HOUSING_ACCOUNT = { number: '4093', name: 'Hausgeld' };
const RESERVE_ACCOUNT = {
  number: '4094',
  name: 'Beiträge zur Erhaltungsrücklage',
};
/** Costs charged with VAT are ordinary sales (§ 9 Abs. 1 UStG). */
const VAT_ACCOUNTS: Record<VatRate, { number: string; name: string }> = {
  19: { number: '4400', name: 'Erlöse 19 % USt' },
  7: { number: '4300', name: 'Erlöse 7 % USt' },
};
const DEBTOR = {
  number: DEBTOR_ACCOUNT_NUMBER,
  name: 'Forderungen aus Lieferungen und Leistungen',
};

const runNumber = (id: string) => `BL-${id.slice(0, 8).toUpperCase()}`;
const itemNumber = (item: ItemRow) =>
  `${runNumber(item.run_id)}-${item.id.replaceAll('-', '').slice(0, 12).toUpperCase()}`;

/** Members or co-owners, their fees and what is still open. */
@Injectable()
export class FeesService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly legalForms: LegalFormsService,
    private readonly community: CommunityService,
    private readonly bookings: BookingsService,
    private readonly documents: DocumentsService,
    private readonly euer: EuerService,
    private readonly bilanz: BilanzService,
  ) {}

  private get db(): DbExecutor {
    return this.databaseService.db;
  }

  /** The member role follows from the catalogue, never from a form key. */
  private async state(exec: DbExecutor = this.db) {
    const state = await this.legalForms.profileOn(today(), exec);
    const role = state?.form.partner_roles.find(
      (r) => r.role === 'member' || r.role === 'unit_owner',
    );
    if (!state || !role)
      throw new ConflictException({
        error: 'members_not_supported',
        message: 'Diese Rechtsform hat keine Mitglieder.',
      });
    return {
      ...state,
      role,
      kind:
        role.role === 'unit_owner'
          ? ('housing' as const)
          : ('membership' as const),
      balance: state.profile.profit_method === 'balance',
    };
  }

  private async members(exec: DbExecutor, role: string) {
    return (await this.legalForms.partners(exec)).filter(
      (p) => p.role === role,
    );
  }

  /** Members with open fees; for cooperatives also shares and credit. */
  async overview() {
    const { form, role, kind, profile } = await this.state();
    const members = await this.members(this.db, role.role);
    const res = await this.db.execute(sql`${itemQuery(sql`true`)}`);
    const open = new Map<string, number>();
    for (const i of res.rows as (ItemRow & { run_status: RunStatus })[])
      if (i.run_status === 'posted' && !i.paid)
        open.set(
          i.partner_id,
          (open.get(i.partner_id) ?? 0) + Number(i.amount),
        );
    const now = today();
    const cooperative = form.capital === 'cooperative';
    const active = (m: CompanyPartner) =>
      (!m.joined_on || m.joined_on <= now) && (!m.left_on || m.left_on >= now);
    const current = members.filter(active);
    const data = members.map((m) => ({
      ...m,
      active: active(m),
      open: fromMinor(open.get(m.id) ?? 0),
      // § 73 Abs. 2 GenG: six months after the membership ended.
      payout:
        cooperative && m.left_on && !active(m) && (m.contribution_paid ?? 0) > 0
          ? { amount: m.contribution_paid, due_by: addMonths(m.left_on, 6) }
          : null,
    }));
    const sum = (pick: (m: CompanyPartner) => number | null) =>
      fromMinor(members.reduce((n, m) => n + toMinor(pick(m) ?? 0), 0));
    return {
      role,
      kind,
      capital: form.capital,
      /** Owners can be charged with VAT (§ 9 Abs. 1 UStG). */
      vat_option: !!form.vat_option && profile.vat_status === 'regular',
      data: data.sort((a, b) =>
        (kind === 'housing' ? a.unit_label : a.member_number).localeCompare(
          kind === 'housing' ? b.unit_label : b.member_number,
          'de',
          { numeric: true },
        ),
      ),
      totals: {
        active: current.length,
        open: fromMinor([...open.values()].reduce((a, b) => a + b, 0)),
        share_parts: current.reduce((n, m) => n + (m.share_parts ?? 0), 0),
        shares: cooperative
          ? current.reduce((n, m) => n + (m.share_count ?? 0), 0)
          : null,
        contribution: cooperative ? sum((m) => m.contribution) : null,
        contribution_paid: cooperative ? sum((m) => m.contribution_paid) : null,
      },
    };
  }

  // -- runs --------------------------------------------------------------

  private async run(id: string, exec: DbExecutor, lock = false) {
    const res = await exec.execute(
      sql`select ${RUN} from fee_runs where tenant_id = ${tenantId()} and id = ${id} ${lock ? sql`for update` : sql``}`,
    );
    const row = res.rows[0] as RunRow | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return row;
  }

  private async items(runId: string, exec: DbExecutor): Promise<ItemRow[]> {
    const res = await exec.execute(itemQuery(sql`i.run_id = ${runId}`));
    return res.rows as ItemRow[];
  }

  async list() {
    const { kind } = await this.state();
    const runs = (
      await this.db.execute(
        sql`select ${RUN} from fee_runs where tenant_id = ${tenantId()}
          order by due_on desc, created_at desc`,
      )
    ).rows as RunRow[];
    const items = (await this.db.execute(itemQuery(sql`true`)))
      .rows as ItemRow[];
    return {
      kind,
      data: runs.map((r) =>
        summary(
          r,
          items.filter((i) => i.run_id === r.id),
        ),
      ),
      total: runs.length,
      money_accounts: await this.moneyAccounts(),
    };
  }

  private async moneyAccounts() {
    const res = await this.db.execute(sql`select a.id, a.number, a.name
      from chart_of_accounts a where a.tenant_id = ${tenantId()}
        and a.framework = '04' and a.number ~ ${MONEY_ACCOUNT}
      order by exists (select 1 from bank_accounts b where b.tenant_id = a.tenant_id
          and b.skr_account = a.number) desc, (a.number = '1800') desc, a.number`);
    return res.rows as { id: string; number: string; name: string }[];
  }

  async get(id: string, exec: DbExecutor = this.db) {
    const run = await this.run(id, exec);
    const items = await this.items(id, exec);
    const plan = run.plan_id
      ? await this.community.row(run.plan_id, exec)
      : null;
    return {
      ...summary(run, items),
      items: items.map((i) => ({
        /** Charged with VAT: the owner gets an invoice. */
        vat: !!(plan && shareOf(plan, i)?.vat),
        id: i.id,
        partner_id: i.partner_id,
        name: i.name,
        member_number: i.member_number,
        unit_label: i.unit_label,
        amount: fromMinor(Number(i.amount)),
        note: i.note,
        booking_id: i.booking_id,
        payment_booking_id: i.paid ? i.payment_booking_id : null,
        payment_status: i.paid ? i.payment_status : null,
        paid_on: i.paid ? i.paid_on : null,
        paid: i.paid,
      })),
    };
  }

  /** Amounts per member; nothing is written. */
  async preview(dto: FeeRunInputDto, exec: DbExecutor = this.db) {
    const { role, kind } = await this.state(exec);
    const fail = (error: string, message: string): never => {
      throw new BadRequestException({ error, message });
    };
    if (dto.kind !== kind)
      fail(
        'fee_kind_not_supported',
        kind === 'housing'
          ? 'Eine Eigentümergemeinschaft erhebt Hausgeld.'
          : 'Diese Rechtsform erhebt Mitgliedsbeiträge.',
      );
    if (dto.period_from > dto.period_to)
      fail('period_invalid', 'Das Ende liegt vor dem Anfang.');
    const members = await this.members(exec, role.role);
    const overlapping = (
      await exec.execute(sql`select id, label, plan_id from fee_runs
        where tenant_id = ${tenantId()} and kind = ${kind} and status <> 'reversed'
          and period_from <= ${dto.period_to} and period_to >= ${dto.period_from}`)
    ).rows as { id: string; label: string; plan_id: string | null }[];
    const warnings: string[] = [];
    let items: { partner: CompanyPartner; amount: number }[];
    if (kind === 'membership') {
      items = members
        .map((partner) => ({
          partner,
          amount: feeFor(
            {
              ...partner,
              fee_amount:
                partner.fee_amount === null
                  ? null
                  : toMinor(partner.fee_amount),
            },
            dto.period_from,
            dto.period_to,
          ),
        }))
        .filter((i) => i.amount > 0);
      const without = members.filter(
        (m) =>
          m.fee_amount === null && (!m.left_on || m.left_on >= dto.period_from),
      ).length;
      const later = members.filter(
        (m) =>
          m.fee_amount !== null &&
          (!m.joined_on || m.joined_on <= dto.period_to) &&
          (!m.left_on || m.left_on >= dto.period_from) &&
          !items.some((i) => i.partner.id === m.id),
      ).length;
      if (later)
        warnings.push(
          `${later} ${later === 1 ? role.label : role.label_plural} nicht enthalten, weil in diesem Zeitraum kein Beitrag beginnt. Ein Jahresbeitrag beginnt im Januar oder mit dem Beitritt.`,
        );
      if (without)
        warnings.push(
          `${without} ${without === 1 ? role.label : role.label_plural} ohne Beitrag.`,
        );
      if (overlapping.length)
        warnings.push(
          `Für diesen Zeitraum gibt es schon „${overlapping[0].label}“.`,
        );
    } else {
      if (!dto.plan_id)
        fail('plan_required', 'Wähle einen beschlossenen Wirtschaftsplan.');
      const plan = await this.community.row(dto.plan_id!, exec);
      if (plan.status !== 'resolved')
        fail('plan_not_resolved', 'Der Plan ist noch nicht beschlossen.');
      const statement = plan.kind === 'statement';
      const year = String(plan.year);
      if (
        !statement &&
        (!dto.period_from.startsWith(year) ||
          !dto.period_to.startsWith(year) ||
          !dto.period_from.endsWith('-01') ||
          dto.period_to !== monthEnd(dto.period_to))
      )
        fail('period_invalid', `Wähle ganze Monate im Jahr ${year}.`);
      const plans = new Map<string, string>();
      for (const id of new Set(overlapping.map((o) => o.plan_id)))
        if (id) plans.set(id, (await this.community.row(id, exec)).kind);
      // One year is settled once, whatever the version and the period.
      if (statement) {
        const settled = (
          await exec.execute(sql`select r.label from fee_runs r
            join community_plans p on p.tenant_id = r.tenant_id and p.id = r.plan_id
            where r.tenant_id = ${tenantId()} and r.status <> 'reversed'
              and p.kind = 'statement' and p.year = ${plan.year}`)
        ).rows[0] as { label: string } | undefined;
        if (settled)
          throw new ConflictException({
            error: 'fee_run_overlaps',
            message: `Für die Abrechnung ${year} gibt es schon „${settled.label}“. Nimm diesen Lauf zuerst zurück.`,
          });
      }
      const clash =
        !statement &&
        overlapping.find(
          (o) => !!o.plan_id && plans.get(o.plan_id) === 'budget',
        );
      if (clash)
        throw new ConflictException({
          error: 'fee_run_overlaps',
          message: `Für diesen Zeitraum gibt es schon „${clash.label}“.`,
        });
      // The owner of the unit when the money is called for.
      const day = statement ? today() : dto.period_from;
      items = plan.allocations.flatMap((a) => {
        const partner =
          members.find(
            (m) =>
              unitKey(m) === a.key &&
              (!m.joined_on || m.joined_on <= day) &&
              (!m.left_on || m.left_on >= day),
          ) ?? members.find((m) => m.id === a.partner_id);
        if (!partner) return [];
        const amount = statement
          ? (a as StatementAllocation).adjustment
          : planPart(a, dto).total;
        return amount > 0 ? [{ partner, amount }] : [];
      });
      const taxed = plan.allocations.filter((a) => a.vat);
      // A payment covers all rates; a rate that went down needs a correction.
      const mixed = (a: Allocation | StatementAllocation) =>
        statement &&
        !!(a as StatementAllocation).adjustment_vat?.some((v) => v.net < 0) &&
        (a as StatementAllocation).adjustment > 0;
      const byHand = plan.allocations.filter(mixed);
      if (byHand.length) {
        items = items.filter(
          (i) => !byHand.some((a) => a.key === unitKey(i.partner)),
        );
        warnings.push(
          `${byHand.map((a) => a.unit_label || a.name).join(', ')}: Bei einem Steuersatz ergibt sich ein Guthaben. Buche Nachschuss und Guthaben von Hand.`,
        );
      }
      if (taxed.length && !statement && taxed.some((a) => a.reserve > 0))
        warnings.push(
          'Auf Beiträge zur Erhaltungsrücklage wird keine Umsatzsteuer berechnet. Kläre das mit dem Finanzamt.',
        );
      if (statement) {
        const credits = plan.allocations.filter(
          (a) => (a as StatementAllocation).adjustment < 0,
        ).length;
        if (credits)
          warnings.push(
            `${credits} Eigentümer mit Guthaben sind nicht enthalten.`,
          );
      }
    }
    return {
      kind,
      period_from: dto.period_from,
      period_to: dto.period_to,
      plan_id: dto.plan_id ?? null,
      items: items.map(({ partner, amount }) => ({
        partner_id: partner.id,
        name: partner.name,
        member_number: partner.member_number,
        unit_label: partner.unit_label,
        amount: fromMinor(amount),
      })),
      total: fromMinor(items.reduce((sum, i) => sum + i.amount, 0)),
      warnings,
    };
  }

  async create(dto: CreateFeeRunDto) {
    return masterdataWrite(this.databaseService, async (tx) => {
      const preview = await this.preview(dto, tx);
      if (!preview.items.length)
        throw new ConflictException({
          error: 'fee_run_empty',
          message:
            preview.kind === 'housing'
              ? 'Für diesen Zeitraum ist nichts offen.'
              : (preview.warnings[0] ??
                'Trage zuerst bei den Mitgliedern einen Beitrag ein.'),
        });
      const id = randomUUID();
      const actor = currentTenant().email;
      const period = `${deDate(dto.period_from)} bis ${deDate(dto.period_to)}`;
      const label =
        dto.label ||
        `${preview.kind === 'housing' ? 'Hausgeld' : 'Beiträge'} ${period}`;
      await tx.execute(sql`insert into fee_runs (id, tenant_id, kind, label, period_from, period_to, due_on, plan_id, created_by)
        values (${id}, ${tenantId()}, ${preview.kind}, ${label}, ${dto.period_from}, ${dto.period_to},
          ${dto.due_on}, ${preview.plan_id}, ${actor})`);
      for (const item of preview.items)
        await tx.execute(sql`insert into fee_run_items (id, tenant_id, run_id, partner_id, amount)
          values (${randomUUID()}, ${tenantId()}, ${id}, ${item.partner_id}, ${toMinor(item.amount)})`);
      const after = await this.get(id, tx);
      await this.audit(tx, 'create', id, null, after);
      return after;
    });
  }

  private audit(
    tx: DbExecutor,
    action: string,
    id: string,
    before: unknown,
    after: unknown,
    reason?: string,
  ) {
    return writeAudit(tx, {
      actor: currentTenant().email,
      action: `fee_run.${action}`,
      entity: 'fee_run',
      entityId: id,
      ...(reason ? { reason } : {}),
      before,
      after,
    });
  }

  /** Hausgeld amounts follow from the plan, so only fees can be changed. */
  async updateItem(id: string, itemId: string, dto: FeeItemDto) {
    return masterdataWrite(this.databaseService, async (tx) => {
      const run = await this.run(id, tx, true);
      if (run.status !== 'draft') throw runNotDraft();
      const item = (await this.items(id, tx)).find((i) => i.id === itemId);
      if (!item) throw new NotFoundException({ error: 'not_found' });
      if (run.kind === 'housing' && toMinor(dto.amount) !== Number(item.amount))
        throw new ConflictException({
          error: 'amount_from_plan',
          message: 'Der Betrag kommt aus dem beschlossenen Plan.',
        });
      const before = await this.get(id, tx);
      await tx.execute(sql`update fee_run_items set amount = ${toMinor(dto.amount)}, note = ${dto.note ?? item.note}
        where tenant_id = ${tenantId()} and id = ${itemId}`);
      await touch(tx, id);
      const after = await this.get(id, tx);
      await this.audit(tx, 'item', id, before, after);
      return after;
    });
  }

  async remove(id: string) {
    return masterdataWrite(this.databaseService, async (tx) => {
      const run = await this.run(id, tx, true);
      if (run.status !== 'draft') throw runNotDraft();
      const before = await this.get(id, tx);
      await tx.execute(
        sql`delete from fee_runs where tenant_id = ${tenantId()} and id = ${id}`,
      );
      await this.audit(tx, 'delete', id, before, null);
      return { ok: true };
    });
  }

  /** The list of all amounts is the voucher of every booking of the run. */
  private async voucher(run: RunRow, items: ItemRow[]): Promise<string> {
    const number = runNumber(run.id);
    const known = await this.db.execute(
      sql`select id from documents where tenant_id = ${tenantId()} and number = ${number} limit 1`,
    );
    if (known.rows.length) return (known.rows[0] as { id: string }).id;
    const own = await readOwnCompany(this.db);
    const total = items.reduce((sum, i) => sum + Number(i.amount), 0);
    const buffer = await reportPdf({
      title: run.kind === 'housing' ? 'Hausgeldliste' : 'Beitragsliste',
      issuer: own.name,
      subtitle: `${run.label}, fällig am ${deDate(run.due_on)}, ${number}`,
      sections: [
        {
          heading: 'Beträge',
          columns: [
            'Name',
            run.kind === 'housing' ? 'Einheit' : 'Nummer',
            'Betrag',
          ],
          rows: [
            ...items.map((i) => ({
              cells: [
                i.name,
                run.kind === 'housing' ? i.unit_label : i.member_number,
                Number(i.amount),
              ],
            })),
            { cells: ['Summe', '', total], strong: true },
          ],
        },
      ],
    });
    const document = await this.documents.create(
      { date: today(), number, info: run.label },
      { filename: `${number}.pdf`, buffer },
    );
    return document.id;
  }

  /**
   * Makes the amounts due. With a balance sheet every item becomes a
   * receivable. On the cash principle nothing is booked before the money
   * arrives (§ 4 Abs. 3 EStG); the item itself is the open amount.
   */
  async post(id: string) {
    const { balance } = await this.state();
    const draft = await this.run(id, this.db);
    if (draft.status !== 'draft') throw runNotDraft();
    const items = await this.items(id, this.db);
    const documentId = await this.voucher(
      draft,
      items.filter((i) => Number(i.amount) > 0),
    );
    return masterdataWrite(this.databaseService, async (tx) => {
      const run = await this.run(id, tx, true);
      if (run.status !== 'draft') throw runNotDraft();
      if (+new Date(run.updated_at) !== +new Date(draft.updated_at))
        throw new ConflictException({ error: 'stale_record' });
      const before = await this.get(id, tx);
      if (balance)
        for (const item of items) {
          if (Number(item.amount) === 0) continue;
          const bookingId = await this.book(tx, {
            debit: await this.account(tx, DEBTOR),
            credit: await this.account(
              tx,
              run.kind === 'housing' ? HOUSING_ACCOUNT : FEE_ACCOUNT,
            ),
            amount: Number(item.amount),
            date: run.due_on,
            item,
            label: run.label,
            documentId,
          });
          await tx.execute(
            sql`update fee_run_items set booking_id = ${bookingId} where tenant_id = ${tenantId()} and id = ${item.id}`,
          );
        }
      await tx.execute(
        sql`update fee_runs set status = 'posted', updated_at = clock_timestamp() where tenant_id = ${tenantId()} and id = ${id}`,
      );
      const after = await this.get(id, tx);
      await this.audit(tx, 'post', id, before, after);
      return after;
    });
  }

  private async account(
    tx: DbExecutor,
    account: { number: string; name: string },
  ): Promise<string> {
    await this.legalForms.ensureAccounts(tx, [account]);
    const res = await tx.execute(
      sql`select id from chart_of_accounts where tenant_id = ${tenantId()} and framework = '04' and number = ${account.number}`,
    );
    return (res.rows[0] as { id: string }).id;
  }

  private async book(
    tx: DbExecutor,
    input: {
      debit: string;
      credit: string;
      amount: number;
      date: string;
      item: ItemRow;
      label: string;
      documentId: string;
      parentId?: string;
      payment?: boolean;
      /** Splits the amount into net and VAT. */
      vat?: VatShare;
    },
  ): Promise<string> {
    const actor = currentTenant().email;
    const sphere: Sphere | undefined =
      !input.payment && (await this.charitable(tx)) ? 'ideal' : undefined;
    const id = await this.bookings.createInTransaction(
      tx,
      {
        type: 'entry',
        parent_booking_id: input.parentId,
        booking_date: input.date,
        coa_id: input.debit,
        counter_coa_id: input.credit,
        amount_eur: formatPlain(input.vat?.net ?? input.amount, 4),
        contact_id: input.item.contact_id,
        document_number: itemNumber(input.item),
        document_id: input.documentId,
        notes: `${input.label}: ${input.item.name}`,
        sphere,
        ...(input.payment
          ? { posting_kind: 'payment' as const }
          : input.vat
            ? {
                tax_category: 'domestic-sale' as const,
                tax_rate_status: 'known' as const,
                tax_rate: input.vat.rate,
                tax_amount_eur: formatPlain(input.vat.tax, 4),
                input_tax_deduction: 'not-applicable' as const,
                posting_kind: 'manual' as const,
              }
            : TAX),
      },
      actor,
    );
    await addBookingEvidence(
      tx,
      id,
      tenantId(),
      { kind: 'original', document_id: input.documentId },
      actor,
    );
    return id;
  }

  private async charitable(tx: DbExecutor): Promise<boolean> {
    return (
      (await this.legalForms.profileOn(today(), tx))?.profile.charitable ===
      true
    );
  }

  async pay(id: string, dto: FeePaymentDto) {
    if (!dto.bank_booking_id === !dto.coa_id)
      throw new BadRequestException({
        error: 'payment_source_required',
        message: 'Wähle ein Bankkonto oder einen Bankumsatz.',
      });
    const draft = await this.run(id, this.db);
    if (draft.status !== 'posted') throw runNotPosted();
    const documentId = await this.voucher(draft, await this.items(id, this.db));
    return masterdataWrite(this.databaseService, async (tx) => {
      const run = await this.run(id, tx, true);
      if (run.status !== 'posted') throw runNotPosted();
      const before = await this.get(id, tx);
      const all = await this.items(id, tx);
      const items = dto.item_ids.map((itemId) => {
        const item = all.find((i) => i.id === itemId.toLowerCase());
        if (!item) throw new NotFoundException({ error: 'not_found' });
        if (item.paid)
          throw new ConflictException({
            error: 'already_paid',
            message: `${item.name} hat schon gezahlt.`,
          });
        return item;
      });
      let account = dto.coa_id ?? null;
      let date = dto.paid_on ?? today();
      if (dto.bank_booking_id) {
        const bank = await readBankAllocation(
          tx,
          tenantId(),
          dto.bank_booking_id,
        );
        account = bank.bank_coa_id;
        date = bank.booking_date;
      } else if (date > today())
        throw new BadRequestException({
          error: 'payment_in_future',
          message: 'Der Zahltag liegt in der Zukunft.',
        });
      const money = await tx.execute(
        sql`select 1 from chart_of_accounts where tenant_id = ${tenantId()} and id = ${account} and framework = '04' and number ~ ${MONEY_ACCOUNT}`,
      );
      if (!account || !money.rows.length)
        throw new ConflictException({
          error: 'money_account_required',
          message: 'Wähle ein Bank- oder Kassenkonto.',
        });
      const plan = run.plan_id
        ? await this.community.row(run.plan_id, tx)
        : null;
      for (const item of items) {
        const amount = Number(item.amount);
        if (amount === 0) continue;
        if ((await this.liveBookings(tx, item, true)).length)
          throw new ConflictException({
            error: 'payment_partly_reversed',
            message: `Von der alten Zahlung von ${item.name} ist noch ein Teil gebucht. Storniere zuerst alle Buchungen mit der Belegnummer ${itemNumber(item)}.`,
          });
        const common = {
          debit: account,
          date,
          item,
          label: run.label,
          documentId,
          parentId: dto.bank_booking_id,
        };
        let paymentId: string;
        if (item.booking_id)
          paymentId = await this.book(tx, {
            ...common,
            credit: await this.account(tx, DEBTOR),
            amount,
            payment: true,
          });
        else {
          const share = plan && shareOf(plan, item);
          const reserve =
            plan?.kind === 'budget' && share ? planPart(share, run).reserve : 0;
          const vat = plan && share ? vatParts(plan.kind, share, run) : [];
          const parts: {
            account: { number: string; name: string };
            amount: number;
            vat?: VatShare;
          }[] = [
            ...(vat.length
              ? vat.map((v) => ({
                  account: VAT_ACCOUNTS[v.rate],
                  amount: v.net + v.tax,
                  vat: v,
                }))
              : [
                  {
                    account:
                      run.kind === 'housing' ? HOUSING_ACCOUNT : FEE_ACCOUNT,
                    amount: amount - reserve,
                  },
                ]),
            { account: RESERVE_ACCOUNT, amount: reserve },
          ].filter((p) => p.amount > 0);
          if (parts.reduce((sum, p) => sum + p.amount, 0) !== amount)
            throw new ConflictException({
              error: 'amount_from_plan',
              message: 'Der Betrag kommt aus dem beschlossenen Plan.',
            });
          const ids: string[] = [];
          for (const part of parts)
            ids.push(
              await this.book(tx, {
                ...common,
                credit: await this.account(tx, part.account),
                amount: part.amount,
                vat: part.vat,
              }),
            );
          paymentId = ids[0];
        }
        await tx.execute(sql`update fee_run_items set payment_booking_id = ${paymentId}, paid_on = ${date}
          where tenant_id = ${tenantId()} and id = ${item.id}`);
      }
      await touch(tx, id);
      const after = await this.get(id, tx);
      await this.audit(tx, 'payment', id, before, after);
      return after;
    });
  }

  /** Invoice with VAT for one owner (§ 14 Abs. 4 UStG); without VAT the
   * community owes none (§ 14 Abs. 2 Satz 2 UStG). */
  async invoice(id: string, itemId: string): Promise<ReportDocument> {
    const run = await this.run(id, this.db);
    if (run.status !== 'posted') throw runNotPosted();
    const item = (await this.items(id, this.db)).find((i) => i.id === itemId);
    if (!item) throw new NotFoundException({ error: 'not_found' });
    const plan = run.plan_id
      ? await this.community.row(run.plan_id, this.db)
      : null;
    const share = plan && shareOf(plan, item);
    const vat = plan && share ? vatParts(plan.kind, share, run) : [];
    if (!plan || !share || !vat.length)
      throw new ConflictException({
        error: 'no_vat',
        message: 'Dieser Eigentümer zahlt ohne Umsatzsteuer.',
      });
    const own = await readOwnCompany(this.db);
    const address = await this.db.execute(sql`
      select street, zip, city from contact_addresses
      where tenant_id = ${tenantId()} and contact_id = ${item.contact_id}::uuid
      order by (street <> '') desc, id limit 1`);
    const to = address.rows[0] as
      { street: string; zip: string; city: string } | undefined;
    const missing = [
      own.street && own.zip && own.city ? '' : 'Anschrift der Gemeinschaft',
      own.tax_number ? '' : 'Steuernummer der Gemeinschaft',
      to?.street && to.zip && to.city
        ? ''
        : `Kontakt mit Anschrift für ${item.name}`,
    ].filter(Boolean);
    if (missing.length)
      throw new ConflictException({
        error: 'invoice_data_missing',
        message: `Für die Rechnung fehlt: ${missing.join(', ')}.`,
        missing,
      });
    const reserve = plan.kind === 'budget' ? planPart(share, run).reserve : 0;
    const issued = await this.postedOn(id);
    return {
      title: `Rechnung ${itemNumber(item)}`,
      issuer: own.name,
      subtitle: `${deDate(issued)}, fällig am ${deDate(run.due_on)}`,
      sections: [
        {
          heading: 'Angaben',
          columns: [''],
          rows: [
            `Von: ${own.name}, ${own.street}, ${own.zip} ${own.city}`,
            `Steuernummer: ${own.tax_number}`,
            `An: ${item.name}, ${to!.street}, ${to!.zip} ${to!.city}`,
            ...(item.unit_label ? [`Einheit: ${item.unit_label}`] : []),
          ].map((text) => ({ cells: [text] })),
        },
        {
          heading: 'Leistung',
          note: `${plan.kind === 'budget' ? 'Vorschuss auf die Verwaltung und Instandhaltung des gemeinschaftlichen Eigentums' : `Abrechnung ${plan.year} über die Verwaltung und Instandhaltung des gemeinschaftlichen Eigentums`}, ${plan.kind === 'budget' ? `${deDate(run.period_from)} bis ${deDate(run.period_to)}` : `01.01. bis 31.12.${plan.year}`}`,
          columns: ['Steuersatz', 'Netto', 'Umsatzsteuer', 'Brutto'],
          rows: [
            ...vat.map((v) => ({
              cells: [`${v.rate} %`, v.net, v.tax, v.net + v.tax],
            })),
            ...(reserve
              ? [
                  {
                    cells: [
                      'Erhaltungsrücklage, ohne Umsatzsteuer',
                      reserve,
                      '',
                      reserve,
                    ],
                  },
                ]
              : []),
            {
              cells: ['Zu zahlen', '', '', Number(item.amount)],
              strong: true,
            },
          ],
        },
      ],
    };
  }

  /** Day the amounts were made due; the date of the invoices. */
  private async postedOn(id: string): Promise<string> {
    const res = await this.db.execute(sql`
      select to_char(min(occurred_at) at time zone 'Europe/Berlin', 'YYYY-MM-DD') as day
      from audit_events where tenant_id = ${tenantId()} and entity_id = ${id}
        and action = 'fee_run.post'`);
    return (res.rows[0] as { day: string | null }).day ?? today();
  }

  /** Bookings of an item that were not reversed, by their voucher number. */
  private async liveBookings(
    exec: DbExecutor,
    item: ItemRow,
    payments: boolean,
  ): Promise<{ id: string; status: string }[]> {
    const res = await exec.execute(sql`select b.id, b.status from bookings b
      where b.tenant_id = ${tenantId()} and b.type = 'entry'
        and b.document_number = ${itemNumber(item)} and b.reversal_of is null
        and b.id ${payments ? sql`is distinct from` : sql`=`} ${item.booking_id}::uuid
        and not exists (select 1 from bookings x where x.tenant_id = b.tenant_id and x.reversal_of = b.id)
      order by b.created_at, b.id`);
    return res.rows as { id: string; status: string }[];
  }

  /** Drafts are deleted, posted bookings are reversed. */
  private async takeBack(
    items: ItemRow[],
    payments: boolean,
    reason: string,
    finish: (tx: DbExecutor) => Promise<void>,
  ) {
    const actor = currentTenant().email;
    for (const item of items)
      for (const b of await this.liveBookings(this.db, item, payments))
        if (b.status !== 'draft')
          await this.bookings.reverse(b.id, actor, reason);
    await masterdataWrite(this.databaseService, async (tx) => {
      for (const item of items) {
        const drafts = await this.liveBookings(tx, item, payments);
        if (payments)
          await tx.execute(sql`update fee_run_items set payment_booking_id = null, paid_on = null
            where tenant_id = ${tenantId()} and id = ${item.id}`);
        else if (drafts.length)
          await tx.execute(
            sql`update fee_run_items set booking_id = null where tenant_id = ${tenantId()} and id = ${item.id}`,
          );
        for (const b of drafts)
          await deleteWorkflowRecord(tx, 'booking', b.id, actor);
      }
      await finish(tx);
    });
  }

  async undoPayment(id: string, itemId: string, reason: string) {
    const run = await this.run(id, this.db);
    const item = (await this.items(id, this.db)).find((i) => i.id === itemId);
    if (!item) throw new NotFoundException({ error: 'not_found' });
    if (run.status !== 'posted' || !item.paid)
      throw new ConflictException({
        error: 'not_paid',
        message: 'Diese Zahlung gibt es nicht mehr.',
      });
    const before = await this.get(id);
    await this.takeBack([item], true, reason, async (tx) => {
      await touch(tx, id);
      await this.audit(
        tx,
        'payment_undo',
        id,
        before,
        await this.get(id, tx),
        reason,
      );
    });
    return this.get(id);
  }

  async reverse(id: string, reason: string) {
    const run = await this.run(id, this.db);
    if (run.status !== 'posted') throw runNotPosted();
    const items = await this.items(id, this.db);
    if (items.some((i) => i.paid))
      throw new ConflictException({
        error: 'fee_run_paid',
        message: 'Es wurde schon gezahlt. Nimm zuerst die Zahlungen zurück.',
      });
    const before = await this.get(id);
    await this.takeBack(
      items.filter((i) => i.booking_id),
      false,
      reason,
      async (tx) => {
        const paid = (await this.items(id, tx)).some((i) => i.paid);
        const current = await this.run(id, tx, true);
        if (paid || current.status !== 'posted')
          throw new ConflictException({ error: 'stale_record' });
        await tx.execute(
          sql`update fee_runs set status = 'reversed', updated_at = clock_timestamp() where tenant_id = ${tenantId()} and id = ${id}`,
        );
        await this.audit(
          tx,
          'reverse',
          id,
          before,
          await this.get(id, tx),
          reason,
        );
      },
    );
    return this.get(id);
  }

  // -- public bodies -----------------------------------------------------

  /** One tenant is one Betrieb gewerblicher Art: result and allowance. */
  async publicBusiness(year?: number) {
    const state = await this.legalForms.profileOn();
    if (state?.form.capital !== 'public')
      throw new ConflictException({
        error: 'public_body_required',
        message: 'Das gibt es nur für öffentliche Einrichtungen.',
      });
    const profiles = await this.legalForms.profiles();
    const y =
      year ??
      fiscalYearAt(profiles, today())?.year ??
      Number(today().slice(0, 4));
    const span = fiscalYears(profiles, y);
    const from = span[0]?.from ?? `${y}-01-01`;
    const to = span.at(-1)?.to ?? `${y}-12-31`;
    const balance = state.profile.profit_method === 'balance';
    let income: number;
    let expenses: number;
    if (balance) {
      const s = await this.bilanz.incomeStatement(from, to);
      income = s.erloese.total;
      expenses = s.aufwendungen.total;
    } else {
      // Expenses carry a minus here; VAT and the like are in `sonstige`.
      const { totals, sonstige } = await this.euer.getEuer(y);
      const other = (sign: 1 | -1) =>
        sonstige.reduce((n, l) => n + Math.max(0, sign * l.amount), 0);
      income = totals.einnahmen + other(1);
      expenses = -totals.ausgaben + other(-1);
    }
    const result = income - expenses;
    const allowance = toMinor(state.form.corporate_tax_allowance);
    const used = Math.min(Math.max(result, 0), allowance);
    return {
      year: y,
      from,
      to,
      profit_method: state.profile.profit_method,
      income: fromMinor(income),
      expenses: fromMinor(expenses),
      result: fromMinor(result),
      // § 24 KStG
      allowance: fromMinor(allowance),
      allowance_used: fromMinor(used),
      remaining: fromMinor(Math.max(result, 0) - used),
      vat_note:
        'Umsatzsteuer fällt an, wenn der Betrieb wie ein privater Anbieter auftritt oder ohne sie der Wettbewerb größer verzerrt würde (§ 2b UStG).',
    };
  }
}

const itemQuery = (where: ReturnType<typeof sql>) => sql`
  select i.id, i.run_id, i.partner_id, i.amount, i.booking_id, i.payment_booking_id,
    i.paid_on::text, i.note, p.name, p.contact_id, p.member_number, p.unit_label,
    r.status as run_status, b.status as payment_status,
    (i.payment_booking_id is not null and not exists (select 1 from bookings x
      where x.tenant_id = i.tenant_id and x.reversal_of = i.payment_booking_id)) as paid
  from fee_run_items i
  join fee_runs r on r.tenant_id = i.tenant_id and r.id = i.run_id
  join company_partners p on p.tenant_id = i.tenant_id and p.id = i.partner_id
  left join bookings b on b.tenant_id = i.tenant_id and b.id = i.payment_booking_id
  where i.tenant_id = ${tenantId()} and ${where}
  order by p.unit_label, p.member_number, p.name, i.id`;

const touch = (tx: DbExecutor, id: string) =>
  tx.execute(
    sql`update fee_runs set updated_at = clock_timestamp() where tenant_id = ${tenantId()} and id = ${id}`,
  );

function summary(run: RunRow, items: ItemRow[]) {
  const sum = (list: ItemRow[]) =>
    fromMinor(list.reduce((n, i) => n + Number(i.amount), 0));
  return {
    ...run,
    number: runNumber(run.id),
    created_at: new Date(run.created_at).toISOString(),
    updated_at: new Date(run.updated_at).toISOString(),
    count: items.length,
    total: sum(items),
    paid_total: sum(items.filter((i) => i.paid)),
    open_total: run.status === 'posted' ? sum(items.filter((i) => !i.paid)) : 0,
  };
}

const shareOf = <T extends { key: string; partner_id: string }>(
  plan: { allocations: T[] },
  item: ItemRow,
): T | undefined =>
  plan.allocations.find(
    (a) =>
      a.key === (item.unit_label || item.partner_id) ||
      a.partner_id === item.partner_id,
  );

/** The taxed part of an amount called for; empty without VAT. */
function vatParts(
  kind: 'budget' | 'statement',
  a: Allocation | StatementAllocation,
  period: { period_from: string; period_to: string },
): VatShare[] {
  if (!a.vat) return [];
  return kind === 'statement'
    ? ((a as StatementAllocation).adjustment_vat ?? [])
    : vatMonths(
        a.vat,
        Number(period.period_from.slice(5, 7)),
        Number(period.period_to.slice(5, 7)),
      );
}

/** Costs and reserve of one owner for whole months; both add up over a year. */
function planPart(
  a: { cost_total: number; reserve: number; vat?: VatShare[] },
  period: { period_from: string; period_to: string },
) {
  const from = Number(period.period_from.slice(5, 7));
  const to = Number(period.period_to.slice(5, 7));
  const costs = a.vat
    ? vatMonths(a.vat, from, to).reduce((sum, v) => sum + v.net + v.tax, 0)
    : monthsPart(a.cost_total, from, to);
  const reserve = monthsPart(a.reserve, from, to);
  return { costs, reserve, total: costs + reserve };
}

const monthEnd = (day: string) => {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
/** Same day some months later, or the last day of a shorter month. */
function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + months, 0));
  last.setUTCDate(Math.min(d, last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}

const runNotDraft = () =>
  new ConflictException({
    error: 'fee_run_not_draft',
    message: 'Das ist schon gebucht. Nimm es zurück und lege es neu an.',
  });
const runNotPosted = () =>
  new ConflictException({
    error: 'fee_run_not_posted',
    message: 'Mach die Beträge zuerst fällig.',
  });
