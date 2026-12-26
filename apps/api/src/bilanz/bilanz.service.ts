import { Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { resolveNoVatComponentValidity } from '../bookings/no-vat-purchase';
import { inspectActiveTaxComponents } from '../bookings/tax-components';
import { DatabaseService } from '../database/database.service';
import { NEUTRAL_ACCOUNT_NUMBERS } from '../common/neutral-accounts';
import { tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { classifyAccount, type AccountKind } from '../common/account-class';
import { toEur } from '../money';
import type { DbExecutor } from '../common/audit';
import {
  isPartnerAccount,
  partnerShares,
  type PartnerEntry,
} from '../annual-accounts/partner-balances';
import {
  acquisitionCost,
  acquisitionEntries,
  extraAcquisitions,
} from '../assets/asset-relations';
import { currentPlan, rowEnd, yearKey } from '../assets/depreciation';
import { validatedFrozenPlan } from '../assets/frozen-plan';
import {
  type FiscalYear,
  fiscalYearAt,
  fiscalYears,
} from '../legal-forms/profile';
import { readYearFacts } from '../legal-forms/year-facts';
import {
  assetSourceColumns,
  readTaxFields,
  readTaxSource,
  taxSourceColumns,
} from '../ustva/tax-source';
import { taxCaseIssues, type TaxFields } from '../common/tax-cases';

/** Journal-based accounting preparation, not an approved HGB or tax filing.
 * Official reports use only persisted debit/credit pairs. The opt-in dashboard
 * preview adds planned draft tax pairs in memory. Imported legacy signs
 * retain the original import direction throughout reversal generations.
 */
interface LegRow extends Record<string, unknown> {
  id?: unknown;
  booking_date?: unknown;
  coa_id?: unknown;
  counter_coa_id?: unknown;
  amount?: unknown;
  tax_amount?: unknown;
  tax_category?: unknown;
  posting_kind?: unknown;
  reversal_of?: unknown;
  import_direction?: unknown;
  status?: unknown;
  currency?: unknown;
  document_number?: unknown;
  notes?: unknown;
}

type CoaRow = {
  id: unknown;
  number: unknown;
  name: unknown;
};

interface DraftIssue {
  booking_id: string;
  reason: string;
  message: string;
  booking_date: string;
  amount: number;
  currency: string;
  notes: string;
}

const uuidList = (ids: readonly string[]) =>
  sql`${`{${ids.join(',')}}`}::uuid[]`;

/** Drafts a balance leaves out, so that nothing is missing silently. */
export interface ExcludedDrafts {
  count: number;
  /** Sum of the EUR drafts; other currencies only count. */
  amount: number;
  amount_eur: string;
  reasons: Array<{
    code: string;
    message: string;
    count: number;
    amount: number;
    amount_eur: string;
  }>;
  items: Array<{
    booking_id: string;
    booking_date: string;
    amount: number;
    currency: string;
    notes: string;
    reasons: string[];
  }>;
}

const DRAFT_REASONS: Record<string, string> = {
  foreign_currency_without_eur_basis:
    'Fremdwährung ohne Betrag in Euro. Buche den Betrag in Euro.',
  unsafe_money_amount: 'Der Betrag ist zu groß.',
  draft_accounts_required: 'Soll- oder Habenkonto fehlt.',
  draft_amount_required: 'Der Betrag ist null.',
  draft_tax_components_mismatch:
    'Die Steuerzeilen passen nicht zur Buchung. Lege den Entwurf neu an.',
  draft_tax_source_unavailable: 'Die Buchung zu dieser Steuerzeile fehlt.',
  not_posted:
    'Entwurf, noch nicht festgeschrieben. Zählt erst nach dem Sperren des Monats.',
};

const excludedDrafts = (issues: DraftIssue[]): ExcludedDrafts => {
  const items = new Map<string, ExcludedDrafts['items'][number]>();
  const reasons = new Map<string, ExcludedDrafts['reasons'][number]>();
  const eur = (issue: DraftIssue) =>
    issue.currency === 'EUR' && Number.isSafeInteger(issue.amount)
      ? Math.abs(issue.amount)
      : 0;
  let amount = 0;
  for (const issue of issues) {
    const item = items.get(issue.booking_id);
    if (item) item.reasons.push(issue.reason);
    else {
      items.set(issue.booking_id, {
        booking_id: issue.booking_id,
        booking_date: issue.booking_date,
        amount: issue.amount,
        currency: issue.currency,
        notes: issue.notes,
        reasons: [issue.reason],
      });
      amount += eur(issue);
    }
    const reason = reasons.get(issue.reason) ?? {
      code: issue.reason,
      message: issue.message,
      count: 0,
      amount: 0,
      amount_eur: '',
    };
    reason.count += 1;
    reason.amount += eur(issue);
    reasons.set(issue.reason, reason);
  }
  return {
    count: items.size,
    amount,
    amount_eur: toEur(amount),
    reasons: [...reasons.values()].map((reason) => ({
      ...reason,
      amount_eur: toEur(reason.amount),
    })),
    items: [...items.values()],
  };
};

const POSTED = new Set(['posted', 'reversed']);

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  if (!Number.isSafeInteger(n)) throw new RangeError('unsafe_money_amount');
  return n;
};
const isoDay = (v: unknown): string => {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return str(v);
};
const str = (v: unknown, fallback = ''): string => {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') return v;
  if (
    typeof v === 'number' ||
    typeof v === 'boolean' ||
    typeof v === 'bigint'
  ) {
    return String(v);
  }
  return fallback;
};

export interface SusaAccount {
  number: string;
  name: string;
  kind: AccountKind;
  gruppe: string;
  saldo_soll: number;
  saldo_haben: number;
  balance: number;
}

interface SideSums {
  soll: number;
  haben: number;
}

/** Import polarity is resolved outside the report period, including reversal
 * chains. Every generation inherits the root's direction. Tenant scope on both
 * branches prevents a foreign legacy reference affecting signs. */
const importDirectionsSql = (tenant: string) =>
  sql`recursive import_directions as (
      select id, case when amount < 0 then -1 else 1 end as direction
      from bookings
      where tenant_id = ${tenant} and posting_kind = 'import' and reversal_of is null
      union all
      select b.id, d.direction
      from bookings b join import_directions d on b.reversal_of = d.id
      where b.tenant_id = ${tenant} and b.posting_kind = 'import'
    )`;

@Injectable()
export class BilanzService {
  /** Answers that stay the same, kept only inside one transaction. */
  private kept?: { coa?: CoaRow[]; profile?: boolean };

  constructor(private readonly databaseService: DatabaseService) {}

  /** For several balances of one transaction that does not change accounts. */
  static onSnapshot(database: DatabaseService): BilanzService {
    const service = new BilanzService(database);
    service.kept = {};
    return service;
  }

  private get db() {
    return this.databaseService.db;
  }

  /** The same reports inside a transaction that is already open. */
  within(exec: DbExecutor): BilanzService {
    return new BilanzService(
      new Proxy(this.databaseService, {
        get(_target, key) {
          if (key === 'db') return exec;
          throw new Error('report_requires_transaction_adapter');
        },
      }),
    );
  }

  // -- Ladestrategie -------------------------------------------------------

  private async legs(
    from?: string,
    to?: string,
    includeDrafts = false,
    coaIds?: string[],
  ): Promise<LegRow[]> {
    const tid = tenantId();
    const conds = [
      ...(coaIds
        ? [
            sql`(b.coa_id = any(${uuidList(coaIds)}) or b.counter_coa_id = any(${uuidList(coaIds)}))`,
          ]
        : []),
      sql`b.tenant_id = ${tid}`,
      sql`b.type = 'entry'`,
      includeDrafts
        ? sql`(b.status in ('posted', 'reversed') or
            (b.status='draft' and ${workflowRecordFilter('booking', sql`b.id`)}))`
        : sql`b.status in ('posted', 'reversed')`,
    ];
    if (from) conds.push(sql`b.booking_date >= ${from}`);
    if (to) conds.push(sql`b.booking_date <= ${to}`);
    const res = await this.db.execute(
      sql`with ${importDirectionsSql(tid)}
        select b.id, b.booking_date, b.coa_id, b.counter_coa_id, b.amount, b.tax_amount,
          ${taxSourceColumns}, b.posting_kind, b.status, b.currency, b.document_number,
          b.notes, b.reversal_of, coalesce(d.direction, 1) as import_direction
          ${
            includeDrafts
              ? sql`, b.type, b.tax_date, b.parent_booking_id,
            b.invoice_id, b.invoice_payment_id, b.invoice_correction_id,
            b.invoice_refund_id, b.monthly_service_event_id, ${assetSourceColumns},
            debit.number as coa_number, debit.framework as coa_framework,
            credit.number as counter_coa_number, credit.framework as counter_coa_framework`
              : sql``
          }
        from bookings b left join import_directions d on d.id = b.id
        ${
          includeDrafts
            ? sql`left join chart_of_accounts debit on debit.tenant_id=b.tenant_id and debit.id=b.coa_id
          left join chart_of_accounts credit on credit.tenant_id=b.tenant_id and credit.id=b.counter_coa_id`
            : sql``
        }
        where ${sql.join(conds, sql` and `)}
        order by b.booking_date asc, b.created_at asc, b.id asc`,
    );
    await resolveNoVatComponentValidity(this.db, tid, res.rows);
    const rows = res.rows as LegRow[];
    return rows.filter(
      (r) =>
        POSTED.has(str(r.status)) || (includeDrafts && r.status === 'draft'),
    );
  }

  /** Preview only. A valid net source plus its exact tax plan is counted once.
   * Existing draft components are checked against the plan, never added twice.
   * This does not certify evidence or eligibility to lock a period.
   */
  private async withDraftTaxLegs(rows: LegRow[]): Promise<{
    rows: LegRow[];
    issues: DraftIssue[];
  }> {
    const projected = rows.filter((row) => POSTED.has(str(row.status)));
    const issues: DraftIssue[] = [];
    const includedComponents = new Set<string>();
    const activeIds = new Set(rows.map((row) => str(row.id)));
    const draftSources = rows.filter(
      (row) =>
        row.status === 'draft' &&
        row.tax_source_booking_id == null &&
        row.posting_kind !== 'manual-tax',
    );
    const storedComponents = draftSources.length
      ? (
          await this.db.execute<LegRow>(sql`select c.* from bookings c
          where c.tenant_id=${tenantId()} and c.tax_source_booking_id in
          (${sql.join(
            draftSources.map((row) => sql`${row.id}::uuid`),
            sql`, `,
          )})`)
        ).rows
      : [];
    const addIssues = (row: LegRow, reasons: string[]) => {
      for (const reason of new Set(reasons))
        issues.push({
          booking_id: str(row.id),
          reason,
          message: DRAFT_REASONS[reason] ?? messages.get(reason) ?? reason,
          booking_date: isoDay(row.booking_date),
          amount: Number(row.amount),
          currency: str(row.currency),
          notes: str(row.notes),
        });
    };
    const messages = new Map<string, string>();
    const code = (issue: { code: string; message: string }) => {
      messages.set(issue.code, issue.message);
      return issue.code;
    };
    const plans = await inspectActiveTaxComponents(
      this.db,
      tenantId(),
      draftSources
        .filter(
          (row) =>
            row.currency === 'EUR' &&
            ['manual', 'import'].includes(str(row.posting_kind)),
        )
        .map((row) => str(row.id)),
    );
    for (const row of rows) {
      if (row.status !== 'draft') continue;
      if (
        row.posting_kind === 'manual-tax' ||
        row.tax_source_booking_id != null
      )
        continue;
      // Keep foreign rows only for the shared exclusion counter, not EUR sums.
      if (row.currency !== 'EUR') {
        projected.push(row);
        addIssues(row, ['foreign_currency_without_eur_basis']);
        continue;
      }
      if (
        !Number.isSafeInteger(Number(row.amount)) ||
        !Number.isSafeInteger(Number(row.tax_amount))
      ) {
        addIssues(row, ['unsafe_money_amount']);
        continue;
      }
      const reasons = taxCaseIssues(readTaxSource(row), 'posting').map(code);
      if (
        !row.coa_number ||
        !row.counter_coa_number ||
        row.coa_id === row.counter_coa_id
      )
        reasons.push('draft_accounts_required');
      if (num(row.amount) === 0) reasons.push('draft_amount_required');
      const plan = plans.get(str(row.id)) ?? {
        components: [],
        blocking_issues: [],
      };
      reasons.push(...plan.blocking_issues.map(code));
      const components = storedComponents.filter(
        (component) => component.tax_source_booking_id === row.id,
      );
      if (
        components.length &&
        (components.length !== plan.components.length ||
          components.some(
            (component) =>
              component.status !== 'draft' ||
              component.type !== 'entry' ||
              component.posting_kind !== 'manual-tax' ||
              !activeIds.has(str(component.id)) ||
              isoDay(component.booking_date) !== isoDay(row.booking_date) ||
              component.currency !== row.currency ||
              !Number.isSafeInteger(Number(component.amount)) ||
              !Number.isSafeInteger(Number(component.tax_amount)) ||
              taxCaseIssues(
                { ...readTaxSource(component), tax_components_valid: true },
                'posting',
              ).length > 0 ||
              plan.components.filter(
                (leg) =>
                  leg.coa_id === component.coa_id &&
                  leg.counter_coa_id === component.counter_coa_id &&
                  leg.amount === Number(component.amount) &&
                  leg.parent_booking_id === component.parent_booking_id,
              ).length !== 1,
          ) ||
          plan.components.some(
            (leg) =>
              components.filter(
                (component) =>
                  leg.coa_id === component.coa_id &&
                  leg.counter_coa_id === component.counter_coa_id,
              ).length !== 1,
          ))
      )
        reasons.push('draft_tax_components_mismatch');
      if (reasons.length) {
        addIssues(row, reasons);
        continue;
      }
      projected.push(row);
      if (components.length) {
        projected.push(...components);
        for (const component of components)
          includedComponents.add(str(component.id));
      } else {
        for (const component of plan.components)
          projected.push({
            ...row,
            ...component,
            // The virtual leg belongs to this source, not a new transaction.
            posting_kind: 'manual-tax',
            tax_source_booking_id: row.id,
            tax_amount: 0,
          });
      }
    }
    for (const row of rows) {
      if (
        row.status === 'draft' &&
        (row.posting_kind === 'manual-tax' ||
          row.tax_source_booking_id != null) &&
        !includedComponents.has(str(row.id))
      ) {
        addIssues(row, ['draft_tax_source_unavailable']);
        if (row.currency !== 'EUR') projected.push(row);
      }
    }
    return { rows: projected, issues };
  }

  /** Accounts and signed amounts only, all a trial balance needs. */
  private async movements(from?: string, to?: string) {
    const tid = tenantId();
    const res = await this.db.execute<{
      coa_id: string | null;
      counter_coa_id: string | null;
      amount: string;
      currency: string | null;
      posting_kind: string;
      import_direction: number;
    }>(sql`with ${importDirectionsSql(tid)}
      select b.coa_id, b.counter_coa_id, b.amount, b.currency, b.posting_kind,
        coalesce(d.direction, 1) as import_direction
      from bookings b left join import_directions d on d.id = b.id
      where b.tenant_id = ${tid} and b.type = 'entry' and b.status in ('posted', 'reversed')
        ${from ? sql`and b.booking_date >= ${from}` : sql``}
        ${to ? sql`and b.booking_date <= ${to}` : sql``}`);
    return res.rows;
  }

  private async coa(): Promise<CoaRow[]> {
    if (this.kept?.coa) return this.kept.coa;
    const res = await this.db.execute<CoaRow>(
      sql`select id, number, name from chart_of_accounts where tenant_id = ${tenantId()} order by number asc`,
    );
    if (this.kept) this.kept.coa = res.rows;
    return res.rows;
  }

  // -- Kern: Zeilen → Seiten-Summen je Kontonummer --------------------------

  private async sideSums(
    from?: string,
    to?: string,
  ): Promise<{
    sums: Map<string, SideSums>;
    names: Map<string, string>;
    coaRows: CoaRow[];
    skippedForeign: number;
  }> {
    const [rows, coaRows] = await Promise.all([
      this.movements(from, to),
      this.coa(),
    ]);
    const idToNumber = new Map<string, string>();
    const names = new Map<string, string>();
    for (const c of coaRows) {
      const number = str(c.number);
      if (!number) continue;
      idToNumber.set(String(c.id), number);
      names.set(number, str(c.name, `Konto ${number}`));
    }
    const sums = new Map<string, SideSums>();
    let skippedForeign = 0;
    const add = (
      number: string | null,
      side: 'soll' | 'haben',
      value: number,
    ): void => {
      if (!number || value === 0) return;
      const cur = sums.get(number) ?? { soll: 0, haben: 0 };
      cur[side] = num(cur[side] + value);
      sums.set(number, cur);
    };
    for (const r of rows) {
      // P1-11: Fremdwährung wird NICHT still als EUR gezählt (kein Kurs-
      // Provider). Solche Zeilen bleiben heraus und werden offengelegt
      // (skipped_foreign) statt falsch zu bilanzieren.
      const currency = str(r.currency, 'EUR').toUpperCase();
      if (currency !== '' && currency !== 'EUR') {
        skippedForeign += 1;
        continue;
      }
      const coaNum = idToNumber.get(str(r.coa_id)) ?? null;
      const counterNum = idToNumber.get(str(r.counter_coa_id)) ?? null;
      const amount = importDirection(r) * num(r.amount);
      add(coaNum, 'soll', amount);
      add(counterNum, 'haben', amount);
    }
    return { sums, names, coaRows, skippedForeign };
  }

  private async hasProfile(): Promise<boolean> {
    if (this.kept?.profile !== undefined) return this.kept.profile;
    const res = await this.db.execute(
      sql`select 1 from company_profiles where tenant_id = ${tenantId()} limit 1`,
    );
    if (this.kept) this.kept.profile = res.rows.length > 0;
    return res.rows.length > 0;
  }

  private async susaWithMeta(
    from?: string,
    to?: string,
  ): Promise<{ accounts: SusaAccount[]; skippedForeign: number }> {
    const { sums, names, coaRows, skippedForeign } = await this.sideSums(
      from,
      to,
    );
    const numbers = new Set<string>([...names.keys()]);
    for (const c of coaRows) {
      const n = str(c.number);
      if (n) {
        numbers.add(n);
        if (!names.has(n)) names.set(n, str(c.name, `Konto ${n}`));
      }
    }
    const withPartners = await this.hasProfile();
    const accounts = [...numbers]
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((number) => {
        const cls = classifyAccount(number, withPartners);
        const s = sums.get(number) ?? { soll: 0, haben: 0 };
        return {
          number,
          name: names.get(number) ?? `Konto ${number}`,
          kind: cls.kind,
          gruppe: cls.gruppe,
          saldo_soll: s.soll,
          saldo_haben: s.haben,
          balance: num(s.soll - s.haben),
        };
      });
    return { accounts, skippedForeign };
  }

  // -- SuSa -----------------------------------------------------------------

  async trialBalance(
    asOf: string,
    includeDrafts = false,
  ): Promise<{
    as_of: string;
    accounts: SusaAccount[];
    totals: { soll: number; haben: number };
    skipped_foreign: number;
    includes_drafts?: true;
    draft_count?: number;
    draft_issues?: DraftIssue[];
  }> {
    if (includeDrafts) {
      // Same opt-in preview as the dashboard: one consistent read of drafts
      // and their planned tax legs. The official default below is unchanged.
      return this.db.transaction(
        async (tx) => {
          const adapter = new Proxy(this.databaseService, {
            get(_target, key) {
              if (key === 'db') return tx;
              throw new Error('susa_preview_requires_transaction_adapter');
            },
          });
          return new BilanzService(adapter).trialBalancePreview(asOf);
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    }
    const { accounts, skippedForeign } = await this.susaWithMeta(
      undefined,
      asOf,
    );
    const totals = accounts.reduce(
      (t, a) => ({
        soll: num(t.soll + a.saldo_soll),
        haben: num(t.haben + a.saldo_haben),
      }),
      { soll: 0, haben: 0 },
    );
    return { as_of: asOf, accounts, totals, skipped_foreign: skippedForeign };
  }

  /** The balance somebody reads, with every draft it leaves out. */
  async trialBalanceReport(asOf: string, includeDrafts: boolean) {
    const preview = await this.trialBalance(asOf, true);
    const issues = preview.draft_issues ?? [];
    if (includeDrafts)
      return { ...preview, excluded_drafts: excludedDrafts(issues) };
    const known = new Set(issues.map((issue) => issue.booking_id));
    const drafts = await this.db.execute<{
      id: string;
      booking_date: unknown;
      amount: string;
      currency: string;
      notes: string;
    }>(sql`select b.id, b.booking_date, b.amount, b.currency, b.notes
      from bookings b where b.tenant_id=${tenantId()} and b.type='entry'
        and b.status='draft' and b.tax_source_booking_id is null
        and b.posting_kind <> 'manual-tax' and b.booking_date <= ${asOf}
        and ${workflowRecordFilter('booking', sql`b.id`)}
      order by b.booking_date, b.created_at, b.id`);
    return {
      ...(await this.trialBalance(asOf)),
      excluded_drafts: excludedDrafts([
        ...issues,
        ...drafts.rows
          .filter((row) => !known.has(row.id))
          .map((row) => ({
            booking_id: row.id,
            reason: 'not_posted',
            message: DRAFT_REASONS.not_posted,
            booking_date: isoDay(row.booking_date),
            amount: Number(row.amount),
            currency: row.currency,
            notes: row.notes,
          })),
      ]),
    };
  }

  /** SuSa including active drafts (preview, not an official report). */
  private async trialBalancePreview(asOf: string) {
    const { sums, names, skippedForeign, draftIds, draftIssues } =
      await this.sideSumsWithPostings(undefined, asOf, true);
    const withPartners = await this.hasProfile();
    const draftSources = new Set<string>();
    const accounts: SusaAccount[] = [...names.keys()]
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((number) => {
        const cls = classifyAccount(number, withPartners);
        let soll = 0;
        let haben = 0;
        for (const p of sums.get(number) ?? []) {
          soll = num(soll + p.soll);
          haben = num(haben + p.haben);
          if (draftIds.has(p.booking_id))
            draftSources.add(p.tax_source_booking_id ?? p.booking_id);
        }
        return {
          number,
          name: names.get(number) ?? `Konto ${number}`,
          kind: cls.kind,
          gruppe: cls.gruppe,
          saldo_soll: soll,
          saldo_haben: haben,
          balance: num(soll - haben),
        };
      });
    const totals = accounts.reduce(
      (t, a) => ({
        soll: num(t.soll + a.saldo_soll),
        haben: num(t.haben + a.saldo_haben),
      }),
      { soll: 0, haben: 0 },
    );
    return {
      as_of: asOf,
      accounts,
      totals,
      skipped_foreign: skippedForeign,
      includes_drafts: true as const,
      draft_count: draftSources.size,
      draft_issues: draftIssues,
    };
  }

  // -- Bilanz ---------------------------------------------------------------

  async balanceSheet(asOf: string): Promise<{
    as_of: string;
    aktiva: { groups: GroupTotal[]; total: number };
    passiva: { groups: GroupTotal[]; total: number };
    skipped_foreign: number;
  }> {
    const { accounts, skippedForeign } = await this.susaWithMeta(
      undefined,
      asOf,
    );
    const aktiva = new Map<string, GroupTotal>();
    const passiva = new Map<string, GroupTotal>();
    let ergebnis = 0;
    // § 246 Abs. 2 HGB: customers who paid too much are a debt of their own.
    const { opposite } = partnerShares(await this.partnerEntries(asOf), asOf);
    for (const account of accounts) {
      const share = opposite.get(account.number) ?? 0;
      const split = share !== 0 && share !== account.balance;
      const a = split
        ? { ...account, balance: num(account.balance - share) }
        : account;
      if (split && a.kind === 'aktiva')
        pushGroup(
          passiva,
          'fremdkapital',
          labelGruppe('fremdkapital'),
          a.number,
          -share,
        );
      if (split && a.kind === 'passiva')
        pushGroup(
          aktiva,
          'forderungen-steuern',
          labelGruppe('forderungen-steuern'),
          a.number,
          share,
        );
      if (a.kind === 'aktiva') {
        pushGroup(aktiva, a.gruppe, labelGruppe(a.gruppe), a.number, a.balance);
      } else if (a.kind === 'passiva') {
        pushGroup(
          passiva,
          a.gruppe,
          labelGruppe(a.gruppe),
          a.number,
          -a.balance,
        );
      } else if (a.kind === 'ertrag' || a.kind === 'aufwand') {
        if (NEUTRAL_ACCOUNT_NUMBERS.has(a.number)) {
          // Transit nach Vorzeichen (USt-Wartekonten u. Ä.).
          if (a.balance >= 0)
            pushGroup(aktiva, 'transit', 'Transitkonten', a.number, a.balance);
          else
            pushGroup(
              passiva,
              'transit',
              'Transitkonten',
              a.number,
              -a.balance,
            );
        } else if (a.kind === 'ertrag') {
          ergebnis = num(ergebnis - a.balance);
        } else {
          // Aufwand (Soll-Saldo) mindert das Ergebnis.
          ergebnis = num(ergebnis - a.balance);
        }
      } else {
        // neutral (Abschluss-/Statistikklassen, unbekannt): nach Vorzeichen.
        if (a.balance === 0) continue;
        if (a.balance > 0)
          pushGroup(aktiva, 'transit', 'Transitkonten', a.number, a.balance);
        else
          pushGroup(passiva, 'transit', 'Transitkonten', a.number, -a.balance);
      }
    }
    const sumGroups = (m: Map<string, GroupTotal>): number =>
      [...m.values()].reduce((s, g) => num(s + g.total), 0);
    // Gewinne erhöhen, Verluste mindern das Eigenkapital. Ein Verlust ist
    // keine zusätzliche Vermögensminderung auf der Aktivseite.
    pushGroup(passiva, 'jahresergebnis', 'Jahresergebnis', '', ergebnis);
    const aktivaGroups = [...aktiva.values()];
    const passivaGroups = [...passiva.values()];
    return {
      as_of: asOf,
      aktiva: { groups: aktivaGroups, total: sumGroups(aktiva) },
      passiva: { groups: passivaGroups, total: sumGroups(passiva) },
      skipped_foreign: skippedForeign,
    };
  }

  // -- GuV -------------------------------------------------------------------

  async incomeStatement(
    from: string,
    to: string,
  ): Promise<{
    from: string;
    to: string;
    erloese: { lines: GuvLine[]; total: number };
    aufwendungen: { lines: GuvLine[]; total: number };
    ergebnis: number;
    skipped_foreign: number;
  }> {
    const { accounts, skippedForeign } = await this.susaWithMeta(from, to);
    const erloese: GuvLine[] = [];
    const aufwendungen: GuvLine[] = [];
    for (const a of accounts) {
      if (NEUTRAL_ACCOUNT_NUMBERS.has(a.number)) continue;
      if (a.kind === 'ertrag') {
        const amount = -a.balance;
        if (amount !== 0)
          erloese.push({ account: a.number, name: a.name, amount });
      } else if (a.kind === 'aufwand') {
        const amount = a.balance;
        if (amount !== 0)
          aufwendungen.push({ account: a.number, name: a.name, amount });
      }
    }
    const sum = (ls: GuvLine[]): number =>
      ls.reduce((s, l) => num(s + l.amount), 0);
    const erloeseTotal = sum(erloese);
    const aufwendungenTotal = sum(aufwendungen);
    return {
      from,
      to,
      erloese: { lines: erloese, total: erloeseTotal },
      aufwendungen: { lines: aufwendungen, total: aufwendungenTotal },
      // Aufwände (positive Soll-Salden) mindern das Ergebnis.
      ergebnis: num(erloeseTotal - aufwendungenTotal),
      skipped_foreign: skippedForeign,
    };
  }

  // -- Kontenblatt ------------------------------------------------------------

  async ledger(
    account: string,
    from: string,
    to: string,
  ): Promise<{
    account: { number: string; name: string };
    from: string;
    to: string;
    entries: LedgerEntry[];
    saldo: number;
  }> {
    const coaRows = await this.coa();
    const found = coaRows.find((c) => str(c.number) === account);
    if (!found) {
      throw new NotFoundException({ error: 'not_found' });
    }
    const { sums, names } = await this.sideSumsWithPostings(from, to);
    const postings = sums.get(account) ?? [];
    let running = 0;
    const entries: LedgerEntry[] = postings.map((p) => {
      running = num(running + num(p.soll - p.haben));
      return { ...p, saldo: running };
    });
    return {
      account: {
        number: account,
        name: names.get(account) ?? `Konto ${account}`,
      },
      from,
      to,
      entries,
      saldo: running,
    };
  }

  /**
   * Wie sideSums, aber zusätzlich mit Einzelpostings je Konto (für das
   * Kontenblatt). Steuer-Split-Postings tragen das Steuerkonto mit dem
   * Erfolgskonto als Gegenpartei.
   */
  private async sideSumsWithPostings(
    from?: string,
    to?: string,
    includeDrafts = false,
    only?: (number: string) => boolean,
  ): Promise<{
    sums: Map<string, Posting[]>;
    names: Map<string, string>;
    skippedForeign: number;
    draftIds: Set<string>;
    draftIssues: DraftIssue[];
  }> {
    const coaRows = await this.coa();
    const coaIds =
      only &&
      coaRows.filter((c) => only(str(c.number))).map((c) => String(c.id));
    const loadedRows = await this.legs(from, to, includeDrafts, coaIds);
    const { rows, issues: draftIssues } = includeDrafts
      ? await this.withDraftTaxLegs(loadedRows)
      : { rows: loadedRows, issues: [] };
    const draftIds = new Set(
      rows.filter((row) => row.status === 'draft').map((row) => str(row.id)),
    );
    const idToNumber = new Map<string, string>();
    const names = new Map<string, string>();
    for (const c of coaRows) {
      const number = str(c.number);
      if (!number) continue;
      idToNumber.set(String(c.id), number);
      names.set(number, str(c.name, `Konto ${number}`));
    }
    const sums = new Map<string, Posting[]>();
    let skippedForeign = 0;
    const add = (p: Posting): void => {
      if (!p.account || (p.soll === 0 && p.haben === 0)) return;
      const list = sums.get(p.account) ?? [];
      list.push(p);
      sums.set(p.account, list);
    };
    for (const r of rows) {
      const currency = str(r.currency, 'EUR').toUpperCase();
      if (
        (r.status === 'draft' && r.currency !== 'EUR') ||
        (currency !== '' && currency !== 'EUR')
      ) {
        skippedForeign++;
        continue;
      }
      const coaNum = idToNumber.get(str(r.coa_id)) ?? null;
      const counterNum = idToNumber.get(str(r.counter_coa_id)) ?? null;
      const amount = importDirection(r) * num(r.amount);
      const date = isoDay(r.booking_date);
      const notes = str(r.notes, str(r.document_number));
      const tax = {
        ...readTaxFields(r),
        booking_id: str(r.id),
        posting_kind: str(r.posting_kind),
        tax_source_booking_id:
          r.tax_source_booking_id == null ? null : str(r.tax_source_booking_id),
        tax_amount: num(r.tax_amount),
      };
      add({
        ...tax,
        id: `${str(r.id)}-soll`,
        date,
        account: coaNum ?? '',
        soll: amount,
        haben: 0,
        counterparty: counterNum,
        notes,
      });
      add({
        ...tax,
        id: `${str(r.id)}-haben`,
        date,
        account: counterNum ?? '',
        soll: 0,
        haben: amount,
        counterparty: coaNum,
        notes,
      });
    }
    for (const list of sums.values()) {
      list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    }
    return { sums, names, skippedForeign, draftIds, draftIssues };
  }

  /** Every posting per account from the beginning until `to`. One read for
   * opening and closing balances, results and partner accounts. */
  async accountPostings(
    to: string,
    options: { includeDrafts?: boolean; exec?: DbExecutor } = {},
  ): Promise<{
    postings: Map<string, Posting[]>;
    names: Map<string, string>;
    skipped_foreign: number;
    draft_issues: DraftIssue[];
  }> {
    const { exec, includeDrafts = false } = options;
    // Same snapshot as the caller, e.g. before writing its bookings.
    if (exec) return this.within(exec).accountPostings(to, { includeDrafts });
    const { sums, names, skippedForeign, draftIssues } =
      await this.sideSumsWithPostings(undefined, to, includeDrafts);
    return {
      postings: sums,
      names,
      skipped_foreign: skippedForeign,
      draft_issues: draftIssues,
    };
  }

  /** Every entry on trade receivables and payables with the partner it belongs
   * to: its own contact, the one of its bank line or the one of its invoice. */
  async partnerEntries(
    to: string,
    read?: ReadonlyMap<string, Posting[]>,
  ): Promise<PartnerEntry[]> {
    const { sums } = read
      ? { sums: read }
      : await this.sideSumsWithPostings(undefined, to, false, isPartnerAccount);
    const postings = [...sums].flatMap(([account, list]) =>
      isPartnerAccount(account) ? list : [],
    );
    const ids = [...new Set(postings.map((p) => p.booking_id))];
    if (!ids.length) return [];
    const tid = tenantId();
    const { rows } = await this.db.execute<{
      id: string;
      source: string;
      contact: string | null;
      documents: string[] | null;
    }>(sql`select b.id, s.id as source,
        coalesce(b.contact_id, s.contact_id, parent.contact_id, i.contact_id) as contact,
        (select array_agg(distinct bd.document_id::text) from booking_documents bd
          join documents d on d.tenant_id=bd.tenant_id and d.id=bd.document_id and d.kind='document'
          where bd.tenant_id=${tid} and bd.booking_id in (b.id, s.id)) as documents
      from bookings b
      left join bookings o on o.tenant_id=b.tenant_id and o.id=b.reversal_of
      join bookings s on s.tenant_id=b.tenant_id
        and s.id=coalesce(o.tax_source_booking_id, o.id, b.tax_source_booking_id, b.id)
      left join bookings parent on parent.tenant_id=s.tenant_id and parent.id=s.parent_booking_id
      left join invoice_payments p on p.tenant_id=s.tenant_id and p.id=s.invoice_payment_id
      left join invoice_corrections c on c.tenant_id=s.tenant_id and c.id=s.invoice_correction_id
      left join invoice_refunds r on r.tenant_id=s.tenant_id and r.id=s.invoice_refund_id
      left join invoices i on i.tenant_id=s.tenant_id
        and i.id=coalesce(s.invoice_id, p.invoice_id, c.original_invoice_id, r.invoice_id)
      where b.tenant_id=${tid} and b.id = any(${uuidList(ids)})`);
    const owners = new Map(rows.map((r) => [String(r.id), r]));
    return postings.map((p) => {
      const owner = owners.get(p.booking_id);
      return {
        account: p.account,
        date: p.date,
        amount: p.soll - p.haben,
        contact: owner?.contact ?? null,
        documents: owner?.documents ?? [],
        source: owner?.source ?? p.booking_id,
      };
    });
  }

  async pnlMovements(
    from: string,
    to: string,
    bankAccountId?: string,
    includeDrafts = false,
  ): Promise<{
    movements: Array<{ date: string; income: number; expense: number }>;
    skipped_foreign: number;
    draft_count: number;
    draft_issues: DraftIssue[];
    transaction_count: number;
  }> {
    if (includeDrafts) {
      // Source rows and their component plans must describe the same state,
      // even when another request edits or posts a draft during this read.
      return this.db.transaction(
        async (tx) => {
          const adapter = new Proxy(this.databaseService, {
            get(_target, key) {
              if (key === 'db') return tx;
              throw new Error('pnl_preview_requires_transaction_adapter');
            },
          });
          return new BilanzService(adapter).calculatePnlMovements(
            from,
            to,
            bankAccountId,
            true,
          );
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    }
    return this.calculatePnlMovements(from, to, bankAccountId, false);
  }

  private async calculatePnlMovements(
    from: string,
    to: string,
    bankAccountId: string | undefined,
    includeDrafts: boolean,
  ) {
    let selectedNumber: string | undefined;
    if (bankAccountId) {
      const result = await this.db.execute<{ skr_account: string }>(
        sql`select skr_account from bank_accounts where tenant_id = ${tenantId()} and id = ${bankAccountId}`,
      );
      selectedNumber = result.rows[0]?.skr_account;
      if (!selectedNumber)
        throw new NotFoundException({
          error: 'bank_account_not_found_or_unmapped',
        });
    }
    const { sums, skippedForeign, draftIds, draftIssues } =
      await this.sideSumsWithPostings(from, to, includeDrafts);
    const out: Array<{ date: string; income: number; expense: number }> = [];
    const includedIds = new Set<string>();
    for (const [number, postings] of sums) {
      const kind = classifyAccount(number).kind;
      for (const p of postings) {
        if (selectedNumber && p.counterparty !== selectedNumber) continue;
        includedIds.add(p.booking_id);
        if (
          NEUTRAL_ACCOUNT_NUMBERS.has(number) ||
          (kind !== 'ertrag' && kind !== 'aufwand')
        )
          continue;
        const value = p.haben - p.soll;
        out.push({
          date: p.date,
          income: kind === 'ertrag' ? value : 0,
          expense: kind === 'aufwand' ? value : 0,
        });
      }
    }
    return {
      movements: out,
      skipped_foreign: skippedForeign,
      draft_count: [...includedIds].filter((id) => draftIds.has(id)).length,
      draft_issues: draftIssues,
      transaction_count: includedIds.size,
    };
  }

  // -- Gesetzliche Rücklage (§ 5a Abs. 3 GmbHG) ---------------------------------

  /**
   * § 5a Abs. 3 GmbHG: 1/4 des um Verlustvortrag geminderten
   * Jahresüberschusses (abgerundet, nie negativ). Kein Gewinnvortrag-Abzug.
   */
  static statutoryReserveAmount(
    jahresueberschuss: number,
    verlustvortrag = 0,
  ): number {
    num(jahresueberschuss);
    num(verlustvortrag);
    if (verlustvortrag < 0) throw new RangeError('invalid_loss_carryforward');
    if (jahresueberschuss <= verlustvortrag) return 0;
    return Math.floor((jahresueberschuss - verlustvortrag) / 4);
  }

  async statutoryReserve(
    wanted: number | Pick<FiscalYear, 'year' | 'from' | 'to'>,
  ): Promise<{
    year: number;
    jahresueberschuss: number;
    verlustvortrag: number;
    ruecklage_bestand: number;
    zufuehrung: number;
    formula: string;
    status: 'preview';
    approval_required: true;
    skipped_foreign: number;
    warn: string[];
  }> {
    const { year, from, to } =
      typeof wanted === 'number'
        ? { year: wanted, from: `${wanted}-01-01`, to: `${wanted}-12-31` }
        : wanted;
    const guv = await this.incomeStatement(from, to);
    const jahresueberschuss = guv.ergebnis;
    // Use the same as-of balances as SuSa: carryforward and reserve stock
    // must not include future counterentries or foreign-currency amounts.
    const { accounts, skippedForeign } = await this.susaWithMeta(undefined, to);
    const balance = (number: string): number =>
      accounts.find((account) => account.number === number)?.balance ?? 0;
    const verlustvortrag = Math.max(0, balance('2978'));
    const ruecklageBestand = 0 - balance('2930');
    const zufuehrung = BilanzService.statutoryReserveAmount(
      jahresueberschuss,
      verlustvortrag,
    );
    return {
      year,
      jahresueberschuss,
      verlustvortrag,
      ruecklage_bestand: ruecklageBestand,
      zufuehrung,
      status: 'preview',
      approval_required: true,
      skipped_foreign: skippedForeign,
      warn: [
        'Ungebuchter Vorschlag. Freigegebener Abschluss, Verlustvortrag und Gesellschafterbeschluss sind erforderlich. Keine Freigabe einer Ausschüttung oder Rücklagenentnahme.',
      ],
      formula:
        'Zuführung = 1/4 × max(0, Jahresüberschuss − Verlustvortrag), abgerundet (§ 5a Abs. 3 GmbHG)',
    };
  }

  // -- Kontennachweis (E-Bilanz-Vorstufe) ---------------------------------------

  async accountStatement(asOf: string): Promise<{
    as_of: string;
    artifact_type: 'account-balances-preparation';
    submission_ready: false;
    taxonomy: null;
    skipped_foreign: number;
    missing_requirements: string[];
    accounts: Array<{
      number: string;
      name: string;
      kind: AccountKind;
      gruppe: string;
      saldo: number;
      saldo_eur: string;
    }>;
  }> {
    const { accounts, skippedForeign } = await this.susaWithMeta(
      undefined,
      asOf,
    );
    return {
      as_of: asOf,
      artifact_type: 'account-balances-preparation',
      submission_ready: false,
      taxonomy: null,
      skipped_foreign: skippedForeign,
      missing_requirements: [
        'versioned_taxonomy_mapping',
        'approved_closing_version',
        'tax_reconciliation',
        'complete_asset_schedule',
        'filing_snapshot_and_acceptance_evidence',
      ],
      accounts: accounts.map((a) => ({
        number: a.number,
        name: a.name,
        kind: a.kind,
        gruppe: a.gruppe,
        saldo: a.balance,
        saldo_eur: toEur(a.balance),
      })),
    };
  }

  async accountStatementCsv(asOf: string): Promise<string> {
    const stmt = await this.accountStatement(asOf);
    const lines = ['kontonummer;kontenname;kind;gruppe;saldo_minor;saldo_eur'];
    for (const a of stmt.accounts) {
      lines.push(
        [
          a.number,
          csvCell(a.name),
          a.kind,
          a.gruppe,
          String(a.saldo),
          a.saldo_eur,
        ].join(';'),
      );
    }
    return lines.join('\n') + '\n';
  }

  // -- Anlagenverzeichnis (read-only) --------------------------------------------

  async assetRegister(year: number | FiscalYear, exec?: DbExecutor) {
    if (exec) {
      // Include the GL reconciliation in the caller's snapshot.
      const adapter = new Proxy(this.databaseService, {
        get(_target, key) {
          if (key === 'db') return exec;
          throw new Error('asset_register_requires_transaction_adapter');
        },
      });
      return new BilanzService(adapter).calculateAssetRegister(year);
    }
    return this.calculateAssetRegister(year);
  }

  /** A number means the last fiscal year ending in it. */
  private async calculateAssetRegister(wanted: number | FiscalYear) {
    const tid = tenantId();
    const facts = await readYearFacts(this.db);
    const yearsOf = (y: number) => fiscalYears(facts, y);
    const range = typeof wanted === 'number' ? yearsOf(wanted).at(-1) : wanted;
    const year = range?.year ?? (wanted as number);
    const asOf = range?.to ?? `${year}-12-31`;
    // The first year of a company counts from January, as before.
    const firstDay =
      range && (range.part || !asOf.endsWith('-12-31'))
        ? range.from
        : `${year}-01-01`;
    const key = yearKey({ year, part: range?.part });
    const assetsRes = await this.db.execute(
      sql`select a.*, c.name as category_name, f.number as fixed_account,
        to_jsonb(b) as acquisition_tax_source,
        booking_tax_components_valid(b) as acquisition_tax_components_valid
        from assets a
        left join asset_categories c on c.id=a.category_id
        left join chart_of_accounts f on f.tenant_id=a.tenant_id and f.id=a.fixed_asset_coa_id
        left join bookings b on b.tenant_id=a.tenant_id and b.id=a.booking_id
        where a.tenant_id=${tid} and a.acquired_at<=${asOf}
        order by a.inventory_number, a.id`,
    );
    const depsRes = await this.db
      .execute(sql`select d.asset_id,d.year,d.part,b.booking_date::text as booked_on,d.amount,d.booking_id,d.book_value_start,d.book_value_end,
        b.status as journal_status,
        (b.id is not null and (b.status='posted' or
          (b.status='reversed' and exists(select 1 from bookings r where r.tenant_id=b.tenant_id
            and r.id=b.reversed_by and r.reversal_of=b.id and r.status in ('posted','reversed') and r.booking_date>${asOf}))) and b.type='entry' and b.currency='EUR'
          and b.posting_kind='asset-depreciation' and b.amount=d.amount
          and b.coa_id=a.depreciation_coa_id and b.counter_coa_id=a.fixed_asset_coa_id
          and b.booking_date<=${asOf}
          and b.tax_amount=0 and b.tax_rate is null and b.tax_rate_status='not-applicable'
          and b.tax_category is null and b.input_tax_deduction='not-applicable' and b.reversal_of is null) as verified
      from asset_depreciations d
      join assets a on a.tenant_id=d.tenant_id and a.id=d.asset_id
      left join bookings b on b.tenant_id=d.tenant_id and b.id=d.booking_id
      where d.tenant_id=${tid} and d.year<=${year} and a.acquired_at<=${asOf}
      order by d.asset_id,d.year,d.part`);
    const disposalResult = await this.db.execute(sql`select d.*,
      ((d.depreciation_booking_id is null or p.status in ('posted','reversed'))
        and (d.residual_booking_id is null or r.status in ('posted','reversed'))) as journal_posted,
      ((d.depreciation_amount=0 or (p.id is not null and p.type='entry' and p.status='posted' and p.currency='EUR'
        and p.posting_kind='asset-disposal-depreciation' and p.amount=d.depreciation_amount and p.coa_id=a.depreciation_coa_id
        and p.counter_coa_id=a.fixed_asset_coa_id and p.booking_date=d.disposed_at and p.reversal_of is null))
       and (d.residual_book_value=0 or (r.id is not null and r.type='entry' and r.status='posted' and r.currency='EUR'
        and r.posting_kind='asset-disposal-residual' and r.amount=d.residual_book_value and r.coa_id=d.residual_coa_id
        and r.counter_coa_id=a.fixed_asset_coa_id and r.booking_date=d.disposed_at and r.reversal_of is null))) as verified
      from asset_disposals d join assets a on a.tenant_id=d.tenant_id and a.id=d.asset_id
      left join bookings p on p.tenant_id=d.tenant_id and p.id=d.depreciation_booking_id
      left join bookings r on r.tenant_id=d.tenant_id and r.id=d.residual_booking_id
      where d.tenant_id=${tid} and d.disposed_at<=${asOf}`);
    const disposals = (
      Array.isArray(disposalResult) ? disposalResult : disposalResult.rows
    ) as Array<Record<string, unknown>>;
    const raw = (
      Array.isArray(assetsRes) ? assetsRes : assetsRes.rows
    ) as Array<Record<string, unknown>>;
    const deps = (Array.isArray(depsRes) ? depsRes : depsRes.rows) as Array<
      Record<string, unknown>
    >;
    const blocking: Array<{ code: string; action: string; ids?: string[] }> =
      [];
    const sources = new Map(
      (
        await acquisitionEntries(
          this.db,
          raw.flatMap((a) =>
            typeof a.booking_id === 'string'
              ? [a.booking_id, ...extraAcquisitions(a.plan_snapshot)]
              : [],
          ),
        )
      ).map((entry) => [entry.id, entry]),
    );
    const later = new Set(
      (
        await this.db.execute<{ id: string }>(sql`select r.reversal_of as id
          from bookings r where r.tenant_id=${tid} and r.status in ('posted','reversed')
            and r.booking_date>${asOf} and r.reversal_of=any(${uuidList([...sources.keys()])})`)
      ).rows.map((r) => r.id),
    );
    for (const asset of raw) {
      asset.acquisition_verified = false;
      if (!asset.acquisition_tax_source) continue;
      const ids = [
        String(asset.booking_id),
        ...extraAcquisitions(asset.plan_snapshot),
      ];
      const entries = ids.map((id) => sources.get(id));
      const costs = entries.map(acquisitionCost);
      if (costs.some((c) => c === null)) {
        blocking.push({
          code: 'asset_tax_cost_allocation_unsupported',
          action:
            'Anlagenkosten benötigen einen geprüften Eingangsfall mit bestätigtem Vorsteueranteil und vollständigen Steuerkomponenten.',
          ids: [String(asset.id), ...ids],
        });
        continue;
      }
      // Source amounts are net. Only non-deductible VAT increases acquisition
      // cost; the corresponding fixed-asset component must actually be posted.
      const cost = costs.reduce<number>((sum, c) => num(sum + c!), 0);
      asset.acquisition_verified =
        cost === num(asset.cost) &&
        entries.every(
          (e, i) =>
            !!e &&
            e.type === 'entry' &&
            // Reversed only after the balance sheet date still counts here.
            (e.status === 'posted' ||
              (e.status === 'reversed' && later.has(e.id))) &&
            e.currency === 'EUR' &&
            e.coa_id === asset.fixed_asset_coa_id &&
            !!e.counter_coa_id &&
            e.counter_coa_id !== e.coa_id &&
            !e.reversal_of &&
            (i > 0 || e.booking_date === isoDay(asset.acquired_at)),
        );
      asset.verified_tax_cost = cost;
      if (cost !== num(asset.cost))
        blocking.push({
          code: 'asset_tax_cost_mismatch',
          action:
            'Anschaffungskosten anhand Netto zuzüglich nicht abziehbarer Vorsteuer berichtigen.',
          ids: [String(asset.id), ...ids],
        });
    }
    const assets = raw
      .filter((a) => isoDay(a.acquired_at) <= asOf)
      .map((a) => {
        const rows = deps.filter(
          (d) => String(d.asset_id) === String(a.id) && keyOf(d) <= key,
        );
        const sum = (values: typeof rows) =>
          values.reduce((s, d) => num(s + num(d.amount)), 0);
        const actualRows = rows.filter((d) =>
          ['posted', 'reversed'].includes(String(d.journal_status)),
        );
        const acquisitionSource = a.acquisition_tax_source as Record<
          string,
          unknown
        > | null;
        const acquisitionPending = acquisitionSource?.status === 'draft';
        const actualCost = acquisitionPending ? 0 : num(a.cost);
        const disposal = disposals.find(
          (d) => String(d.asset_id) === String(a.id),
        );
        const disposedOn = disposal ? isoDay(disposal.disposed_at) : null;
        const disposalKey = disposedOn
          ? yearKey(
              fiscalYearAt(facts, disposedOn) ?? {
                year: Number(disposedOn.slice(0, 4)),
              },
            )
          : null;
        const disposalAfa =
          disposal?.journal_posted === true
            ? num(disposal.depreciation_amount)
            : 0;
        const disposalResidual =
          disposal?.journal_posted === true
            ? num(disposal.residual_book_value)
            : 0;
        const cumulative = num(sum(actualRows) + disposalAfa),
          annual = num(
            sum(actualRows.filter((d) => keyOf(d) === key)) +
              (disposalKey === key ? disposalAfa : 0),
          );
        const stored = validatedFrozenPlan({
          cost: a.cost,
          basisAmount: a.basis_amount,
          basisYear: a.basis_year,
          planSnapshot: a.plan_snapshot,
          disposalYear: a.disposal_year,
        });
        const plan =
          stored &&
          currentPlan(
            stored,
            {
              costMinor: num(a.cost),
              acquiredAt: isoDay(a.acquired_at),
              usefulLifeYears: a.useful_life_years as number | null,
              method: String(a.method),
              decliningRatePct: a.declining_rate_pct as number | null,
            },
            yearsOf,
          );
        const planned = (d: Record<string, unknown>) =>
          plan?.find((p) => yearKey(p) === keyOf(d));
        const verified = rows.filter(
          (d) =>
            d.verified === true &&
            d.booked_on === rowEnd(planned(d) ?? { year: num(d.year) }),
        );
        const matchesPlan =
          !!plan &&
          rows.every((d) => {
            const p = planned(d);
            return (
              !!p &&
              p.amount === num(d.amount) &&
              p.bookValueStart === num(d.book_value_start) &&
              p.bookValueEnd === num(d.book_value_end)
            );
          });
        const pending =
          plan?.filter(
            (p) =>
              yearKey(p) <= key &&
              (disposalKey === null || yearKey(p) < disposalKey) &&
              p.amount > 0 &&
              !verified.some((d) => keyOf(d) === yearKey(p)),
          ) ?? [];
        const reconciled =
          matchesPlan &&
          a.acquisition_verified === true &&
          verified.length === rows.length &&
          pending.length === 0 &&
          (!disposal || disposal.verified === true);
        if (!reconciled)
          blocking.push({
            code: 'asset_review_required',
            action:
              'Kauf oder Abschreibungen einer Anlage passen noch nicht zu ihrem Plan. Buche fehlende Abschreibungen und sperre den Monat.',
            ids: [String(a.id)],
          });
        const bookValue = num(num(actualCost - cumulative) - disposalResidual);
        if (bookValue < 0)
          blocking.push({
            code: 'asset_negative_book_value',
            action: 'Anlagenwerte und Ursprungsbuchungen berichtigen.',
            ids: [String(a.id)],
          });
        if (a.disposal_year && num(a.disposal_year) <= year)
          blocking.push({
            code: 'asset_disposal_review_required',
            action:
              'Belegten Anlagenabgang und Restbuchwertausbuchung abstimmen.',
            ids: [String(a.id)],
          });
        const bookValueStart =
          isoDay(a.acquired_at) >= firstDay
            ? 0
            : num(
                actualCost -
                  num(cumulative - annual) -
                  (disposalKey !== null && disposalKey < key
                    ? disposalResidual
                    : 0),
              );
        // Missing annual AfA is a review issue, not a reason to invent a
        // lower book value. Unverified records/bases never become confirmed.
        const valuesVerified =
          !!plan &&
          a.acquisition_verified === true &&
          verified.length === rows.length &&
          (!disposal || disposal.verified === true) &&
          bookValue >= 0;
        const plannedAnnual = plan
          ? disposalKey !== null && disposalKey <= key
            ? disposalKey === key
              ? num(disposal?.depreciation_amount)
              : 0
            : (plan.find((p) => yearKey(p) === key)?.amount ?? 0)
          : null;
        return {
          ...a,
          acquisition_pending: acquisitionPending,
          disposal_pending: !!disposal && disposal.journal_posted !== true,
          pending_journal_depreciation_years: rows
            .filter((d) => d.journal_status === 'draft')
            .map((d) => num(d.year)),
          cost: num(a.cost),
          acquired_at: isoDay(a.acquired_at),
          book_value_start: bookValueStart,
          verified_book_value_start: valuesVerified ? bookValueStart : null,
          verified_book_value: valuesVerified ? bookValue : null,
          planned_depreciation: plannedAnnual,
          posted_depreciation: num(
            sum(verified.filter((d) => keyOf(d) === key)) +
              (disposalKey === key && disposal?.verified === true
                ? disposalAfa
                : 0),
          ),
          asset_status:
            disposal && disposal.verified === true
              ? ('disposed' as const)
              : valuesVerified && bookValue === 0
                ? ('depreciated' as const)
                : ('active' as const),
          [`depreciation_${year}`]: annual,
          depreciation_cumulative: cumulative,
          posted_depreciation_cumulative: num(
            sum(verified) + (disposal?.verified === true ? disposalAfa : 0),
          ),
          disposal_id: disposal?.id ?? null,
          disposed_at: disposal ? isoDay(disposal.disposed_at) : null,
          disposal_residual: disposalResidual,
          book_value: bookValue,
          acquisitions: isoDay(a.acquired_at) >= firstDay ? actualCost : 0,
          reconciliation_status:
            reconciled && bookValue >= 0
              ? ('reconciled' as const)
              : ('review_required' as const),
          pending_depreciation_years: pending.map((p) => p.year),
        };
      });
    // Compare every fixed-asset GL account, including balances with no register
    // entry. Comparing only linked acquisition rows would hide missing assets.
    const trial = await this.trialBalance(asOf);
    const accounts = trial.accounts
      .filter((a) => a.gruppe === 'anlagevermoegen')
      .map((a) => {
        const register = assets
          .filter((x) => str(x.fixed_account) === a.number)
          .reduce((s, x) => num(s + x.book_value), 0);
        return {
          number: a.number,
          gl_book_value: a.balance,
          register_book_value: register,
          difference: num(a.balance - register),
        };
      });
    const registerTotal = assets.reduce((s, a) => num(s + a.book_value), 0);
    const glTotal = accounts.reduce((s, a) => num(s + a.gl_book_value), 0);
    if (accounts.some((a) => a.difference !== 0) || glTotal !== registerTotal)
      blocking.push({
        code: 'asset_gl_difference',
        action: accountGaps(accounts),
      });
    return {
      year,
      assets,
      reconciliation: {
        accounts,
        register_book_value: registerTotal,
        gl_book_value: glTotal,
        difference: num(glTotal - registerTotal),
        blocking_issues: blocking,
      },
    };
  }
}

/** § 247 Abs. 2 HGB: what stands on a fixed-asset account needs an asset. */
function accountGaps(
  accounts: Array<{
    number: string;
    gl_book_value: number;
    register_book_value: number;
    difference: number;
  }>,
): string {
  const euro = (minor: number) =>
    `${Number(toEur(minor)).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
  const lines = accounts
    .filter((a) => a.difference !== 0)
    .map(
      (a) =>
        `Auf ${a.number} stehen ${euro(a.gl_book_value)}, im Anlagenverzeichnis ${euro(a.register_book_value)}.`,
    );
  return [
    ...lines,
    'Lege fehlende Anlagen an. Ist etwas falsch gebucht, storniere die Buchung und buche sie richtig.',
  ].join(' ');
}

const keyOf = (d: Record<string, unknown>) =>
  yearKey({ year: num(d.year), part: num(d.part) });

// -- Helfer ---------------------------------------------------------------------

interface GroupTotal {
  key: string;
  label: string;
  accounts: Array<{ number: string; amount: number }>;
  total: number;
}

interface GuvLine {
  account: string;
  name: string;
  amount: number;
}

interface Posting extends TaxFields {
  id: string;
  booking_id: string;
  posting_kind: string;
  tax_source_booking_id: string | null;
  tax_amount: number;
  date: string;
  account: string;
  soll: number;
  haben: number;
  counterparty: string | null;
  notes: string;
}

export interface LedgerEntry extends Posting {
  saldo: number;
}

function importDirection(row: LegRow): number {
  if (str(row.posting_kind, 'manual') !== 'import') return 1;
  return num(row.import_direction);
}

function labelGruppe(gruppe: string): string {
  const labels: Record<string, string> = {
    anlagevermoegen: 'Anlagevermögen',
    vorraete: 'Vorräte',
    'forderungen-steuern': 'Forderungen und sonstige Vermögensgegenstände',
    geldmittel: 'Kassenbestand und Bankguthaben',
    eigenkapital: 'Eigenkapital',
    fremdkapital: 'Verbindlichkeiten und Rückstellungen',
    erloese: 'Umsatzerlöse',
    materialaufwand: 'Materialaufwand',
    betriebsaufwand: 'Sonstige betriebliche Aufwendungen',
    'finanz-ertraege': 'Finanzerträge',
    'finanz-aufwand': 'Zinsen und ähnliche Aufwendungen',
    steuern: 'Steuern',
    transit: 'Transitkonten',
    jahresergebnis: 'Jahresergebnis',
  };
  return labels[gruppe] ?? gruppe;
}

function pushGroup(
  map: Map<string, GroupTotal>,
  key: string,
  label: string,
  number: string,
  amount: number,
): void {
  if (amount === 0 && number !== '') return;
  const g = map.get(key) ?? { key, label, accounts: [], total: 0 };
  if (number !== '') g.accounts.push({ number, amount });
  g.total = num(g.total + amount);
  map.set(key, g);
}

function csvCell(v: string): string {
  return /[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}
