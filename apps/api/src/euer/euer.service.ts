import { createHash } from 'node:crypto';
import { readDocumentOriginal } from '../documents/document-storage';
import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { resolveNoVatComponentValidity } from '../bookings/no-vat-purchase';
import { toEur } from '../money';
import { DatabaseService } from '../database/database.service';
import { currentTenant, tenantId } from '../common/tenant';
import { ordinaryInvoiceService } from '../common/tax';
import {
  readMonthlyTaxReport,
  type MonthlyReport,
} from '../invoices/monthly-services/reporting';
import {
  partnerShares,
  partnersOn,
  type PartnerShare,
} from '../company-tax/forecast';
import { partnerAccounts } from '../legal-forms/accounts';
import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { profileAt } from '../legal-forms/profile';
import {
  DEPRECIATION_ACCOUNTS,
  VAT_OFFICE_ACCOUNTS,
  euerForm,
  tenDayNotes,
  type EuerForm,
  type TenDayNote,
  type VatOfficeMovement,
} from './form';
import {
  classifyAccount,
  isLiquidAccount,
  TRANSIT_ACCOUNTS,
} from '../common/account-class';
import { attachInvoiceAdjustmentSources } from '../ustva/invoice-adjustment-source';
import {
  deductibleTaxAmount,
  isPairedReverseCharge,
  isWithheldInterest,
  taxCaseIssues,
  taxRuleVersionForRows,
} from '../common/tax-cases';
import {
  assetSourceColumns,
  readTaxSource,
  taxSourceColumns,
} from '../ustva/tax-source';

export const NEUTRAL_ACCOUNT_NUMBERS = ['10000', '4340', '4345', '4405'];
export interface EuerLine {
  account: string;
  name: string;
  amount: number;
  amount_eur: string;
}
export interface EuerTotals {
  einnahmen: number;
  einnahmen_eur: string;
  ausgaben: number;
  ausgaben_eur: string;
  ergebnis: number;
  ergebnis_eur: string;
}
interface EntryRow extends Record<string, unknown> {
  id: string;
  amount: string | number;
  tax_amount: string | number;
  coa_id: string | null;
  counter_coa_id: string | null;
  posting_kind: string;
  reversal_of: string | null;
  currency: string;
  import_direction: number | null;
  invoice_revenue_coa_id: string | null;
  tax_category: string | null;
  tax_rate: string | number | null;
  asset_disposal_valid?: boolean;
  asset_document?: {
    path: string;
    bytes: number;
    content_sha256: string;
  } | null;
}
interface CoaRow extends Record<string, unknown> {
  id: string;
  number: string;
  name: string;
}
const minor = (v: unknown): number => {
  const n = Number(v ?? 0);
  if (!Number.isSafeInteger(n)) throw new RangeError('unsafe_money_amount');
  return n;
};
const TAX_CASH_ACCOUNTS = new Set([
  '1400',
  '1401',
  '1406',
  '1407',
  '3801',
  '3806',
  '3830',
  '3837',
  '3840',
]);

/** SKR04 capital and private accounts of full partners and sole owners (2000
 * to 2019, 2100 to 2349) and of limited partners (2050 to 2059, 2500 to 2599).
 * An expense paid from private money is paid by the business (§ 4 Abs. 3
 * Satz 1, Abs. 4 EStG), and a customer who pays the owner has paid; deposit and
 * withdrawal themselves are neither income nor expense. */
const OWNER_ACCOUNTS = '2(0[015]|1[0-9]|2[0-9]|3[0-4]|5[0-9])[0-9]';
/** Private use: no money moves, and the closing has an entry of its own. */
const PRIVATE_USE = /^46\d\d$/;

/** EUR cash working paper. Never an HGB annual account or a tax filing.
 * Direct cash movements use the actual journal account and debit/credit sign.
 * Invoice payments carry persisted gross/tax allocation; their revenue account
 * comes from the original invoice-revenue pair, including earlier years.
 */
/** Receivables and the account of the shareholders: they can hold a loan or a
 * deposit as well, so only those with income or an expense on them count. */
const OPEN_ITEM_ACCOUNT = /^(?:1[23]\d\d|35[01]\d|[1-6]\d{4})$/;
/** Suppliers, wages and social security; paying them is no expense itself. */
const PAYABLE_ACCOUNT = /^(?:33[0-4]\d|37[2-5]\d|3790|[7-9]\d{4})$/;

@Injectable()
export class EuerService {
  constructor(
    private readonly database: DatabaseService,
    private readonly legalForms: LegalFormsService,
  ) {}

  /** `only`: the bookings of one sphere of a charitable body. Monthly services
   * have no sphere and are left out then. `drafts`: count drafts as well, for
   * a forecast. */
  async getEuer(
    year: number,
    only?: ReadonlySet<string>,
    drafts = false,
  ): Promise<{
    year: number;
    annual_accounts: false;
    report_scope: 'cash-with-evidenced-disposal-deductions';
    status: 'preview';
    calculator_version: string;
    skipped_foreign: number;
    blocking_issues: Array<{ id: string; reason: string }>;
    einnahmen: EuerLine[];
    ausgaben: EuerLine[];
    sonstige: EuerLine[];
    totals: EuerTotals;
    monthly_services: MonthlyReport;
    /** Official lines; null without a profile or a published form. */
    form: EuerForm | null;
    partners: PartnerShare[];
    ten_day_rule: TenDayNote[];
  }> {
    const tenant = tenantId();
    const profile = await this.cashProfile(year);
    const taxAccounts = profile
      ? new Set([...TAX_CASH_ACCOUNTS, ...VAT_OFFICE_ACCOUNTS])
      : TAX_CASH_ACCOUNTS;
    const vatOffice = { refunded: 0, paid: 0 };
    const entriesRes = await this.database.db.execute(sql`
      WITH RECURSIVE import_directions AS (
        SELECT id, CASE WHEN amount < 0 THEN -1 ELSE 1 END AS direction
        FROM bookings WHERE tenant_id = ${tenant} AND posting_kind = 'import' AND reversal_of IS NULL
        UNION ALL
        SELECT b.id, d.direction FROM bookings b JOIN import_directions d ON b.reversal_of = d.id
        WHERE b.tenant_id = ${tenant} AND b.posting_kind = 'import'
      )
      SELECT b.*, ${taxSourceColumns}, ${assetSourceColumns},
        debit.number AS coa_number, debit.framework AS coa_framework,
        credit.number AS counter_coa_number, credit.framework AS counter_coa_framework,
        d.direction AS import_direction,
        jsonb_build_object('path',adoc.path,'bytes',adoc.bytes,'content_sha256',adoc.content_sha256) AS asset_document,
        (ad.id IS NOT NULL AND b.booking_date=ad.disposed_at AND b.status='posted'
          AND b.reversal_of IS NULL AND b.tax_amount=0 AND b.tax_rate IS NULL
          AND b.tax_rate_status='not-applicable' AND b.tax_category IS NULL AND b.tax_subcase IS NULL
          AND b.input_tax_deduction='not-applicable'
          AND b.counter_coa_id=(ad.snapshot->>'fixed_asset_coa_id')::uuid
          AND ((b.posting_kind='asset-disposal-depreciation' AND b.id=ad.depreciation_booking_id AND b.amount=ad.depreciation_amount AND b.coa_id=(ad.snapshot->>'depreciation_coa_id')::uuid)
            OR (b.posting_kind='asset-disposal-residual' AND b.id=ad.residual_booking_id AND b.amount=ad.residual_book_value AND b.coa_id=ad.residual_coa_id))
          AND adoc.content_sha256=ad.document_sha256 AND adoc.bytes=ad.document_bytes
          AND EXISTS(SELECT 1 FROM booking_documents bd WHERE bd.tenant_id=b.tenant_id AND bd.booking_id=b.id AND bd.document_id=ad.document_id)) AS asset_disposal_valid,
        (SELECT r.counter_coa_id FROM bookings r
          WHERE r.tenant_id = b.tenant_id AND r.invoice_id = b.invoice_id
            AND b.posting_kind IN ('invoice-payment','invoice-refund') AND r.posting_kind = 'invoice-revenue'
            AND (r.tax_rate = b.tax_rate OR (r.tax_rate IS NULL AND b.tax_rate IS NULL
              AND r.tax_category = b.tax_category))
            AND r.reversal_of IS NULL
            AND (CASE WHEN b.tax_context->'invoice_service'->>'version'='ordinary-service-v1'
              THEN r.tax_context->'invoice_service'->>'version'='ordinary-service-v1'
                AND r.tax_context->'invoice_service'->>'item_id'=b.tax_context->'invoice_service'->>'item_id'
                AND r.tax_context->'invoice_service'->>'service_date'=b.tax_context->'invoice_service'->>'service_date'
                AND r.status IN ('draft','posted','reversed','cancelled')
              ELSE r.status IN ('posted', 'reversed') END)) AS invoice_revenue_coa_id
      FROM bookings b LEFT JOIN import_directions d ON d.id = b.id
      LEFT JOIN chart_of_accounts debit ON debit.tenant_id=b.tenant_id AND debit.id=b.coa_id
      LEFT JOIN chart_of_accounts credit ON credit.tenant_id=b.tenant_id AND credit.id=b.counter_coa_id
      LEFT JOIN asset_disposals ad ON ad.tenant_id=b.tenant_id AND b.id IN (ad.depreciation_booking_id,ad.residual_booking_id)
      LEFT JOIN documents adoc ON adoc.tenant_id=ad.tenant_id AND adoc.id=ad.document_id
      WHERE b.tenant_id = ${tenant} AND b.type = 'entry'
        AND b.status IN ('posted', 'reversed'${drafts ? sql`, 'draft'` : sql``})
        AND b.booking_date >= ${`${year}-01-01`} AND b.booking_date <= ${`${year}-12-31`}`);
    const coaRes = await this.database.db.execute<CoaRow>(
      sql`SELECT id, number, name FROM chart_of_accounts WHERE tenant_id = ${tenant}`,
    );
    const bankRes = await this.database.db.execute<{ skr_account: string }>(
      sql`SELECT skr_account FROM bank_accounts WHERE tenant_id = ${tenant}`,
    );
    const entries = (entriesRes.rows as unknown as EntryRow[]).filter(
      (e) =>
        !only ||
        only.has(e.id) ||
        (typeof e.tax_source_booking_id === 'string' &&
          only.has(e.tax_source_booking_id)),
    );
    await resolveNoVatComponentValidity(this.database.db, tenant, entries);
    const sourceRows = entries.map(readTaxSource);
    const taxSources = new Map(sourceRows.map((row) => [row.id, row]));
    const evidence = new Map(
      (
        await attachInvoiceAdjustmentSources(
          this.database.db,
          sourceRows,
          tenant,
        )
      ).map((r) => [r.id, r.invoice_adjustment_evidence]),
    );
    const accounts = new Map(coaRes.rows.map((c) => [c.id, c]));
    const liquid = new Set(bankRes.rows.map((b) => b.skr_account));
    const totals = new Map<string, EuerLine>();
    const blocking: Array<{ id: string; reason: string }> = [];
    let skipped = 0;
    const add = (account: string, name: string, amount: number) => {
      const n = minor((totals.get(account)?.amount ?? 0) + amount);
      totals.set(account, { account, name, amount: n, amount_eur: toEur(n) });
    };
    const isCash = (c: CoaRow | undefined) =>
      !!c && (liquid.has(c.number) || isLiquidAccount(c.number));
    // Money of the owner and money in transit count like cash here, so an
    // outlay counts once: paying it back moves money between two such accounts.
    const owners = profile && (await this.ownerAccounts());
    const isMoney = (c: CoaRow | undefined) =>
      isCash(c) ||
      (!!c &&
        !!owners &&
        (owners.test(c.number) || TRANSIT_ACCOUNTS.includes(c.number)));
    const isPrivateUse = (e: EntryRow) =>
      [e.coa_id, e.counter_coa_id].some((id) =>
        PRIVATE_USE.test(accounts.get(id ?? '')?.number ?? ''),
      );
    // Its VAT follows the booking it belongs to.
    const privateUse = new Set(entries.filter(isPrivateUse).map((e) => e.id));
    const openItems = profile ? await this.openItemAccounts() : new Set();
    for (const e of entries) {
      const source = taxSources.get(e.id)!;
      if ((e.currency ?? 'EUR') !== 'EUR') skipped++;
      // Check facts and provenance before excluding non-cash or technical rows.
      const issues = taxCaseIssues(source, 'posting');
      blocking.push(
        ...issues.map((issue) => ({ id: e.id, reason: issue.code })),
      );
      if (source.tax_components_valid === false)
        blocking.push({ id: e.id, reason: 'tax_component_provenance_invalid' });
      if (issues.length || source.tax_components_valid === false) continue;
      if (
        isPairedReverseCharge(source.tax_category) &&
        deductibleTaxAmount(source.tax_amount, source) !== source.tax_amount
      ) {
        blocking.push({
          id: e.id,
          reason:
            'euer_reverse_charge_non_deductible_cash_allocation_unsupported',
        });
        continue;
      }
      // Every monthly cash leg is classified once from its verified event below.
      if (e.posting_kind?.startsWith('monthly-service-')) continue;
      const debit = accounts.get(e.coa_id ?? '');
      const credit = accounts.get(e.counter_coa_id ?? '');
      const amount =
        minor(e.amount) *
        (e.posting_kind === 'import' ? minor(e.import_direction ?? 1) : 1);
      if (
        e.posting_kind === 'asset-disposal-depreciation' ||
        e.posting_kind === 'asset-disposal-residual'
      ) {
        let valid = e.asset_disposal_valid === true && !!debit;
        const doc = e.asset_document;
        const content =
          valid && doc?.path
            ? await readDocumentOriginal(doc.path, tenant, 26214400).catch(
                () => null,
              )
            : null;
        valid =
          !!content &&
          content.length > 0 &&
          content.length === Number(doc?.bytes) &&
          createHash('sha256').update(content).digest('hex') ===
            doc?.content_sha256;
        if (!valid || !debit)
          blocking.push({
            id: e.id,
            reason: 'asset_disposal_source_evidence_invalid',
          });
        else add(debit.number, debit.name, -amount);
        continue;
      }
      if (e.posting_kind === 'invoice-refund' && !evidence.get(e.id)?.valid) {
        blocking.push({
          id: e.id,
          reason: 'invoice_correction_refund_evidence_invalid',
        });
        continue;
      }
      if (
        e.posting_kind === 'invoice-payment' ||
        e.posting_kind === 'invoice-refund'
      ) {
        const revenue = accounts.get(e.invoice_revenue_coa_id ?? '');
        if (
          !revenue ||
          classifyAccount(revenue.number).kind !== 'ertrag' ||
          !isCash(debit)
        ) {
          blocking.push({
            id: e.id,
            reason: 'invoice_payment_source_allocation_missing',
          });
          continue;
        }
        const tax = minor(e.tax_amount);
        add(revenue.number, revenue.name, amount - tax);
        // This is receipt allocation, not a virtual posting to a VAT account.
        add(
          'vat-received',
          'Vereinnahmte Umsatzsteuer aus Rechnungszahlungen',
          tax,
        );
        continue;
      }
      if (
        e.posting_kind?.startsWith('invoice-') ||
        e.posting_kind === 'receivable' ||
        e.posting_kind === 'settlement'
      )
        continue;
      if (isMoney(debit) === isMoney(credit)) {
        // § 4 Abs. 3 Satz 3 EStG: depreciation counts without a payment.
        if (profile && !isMoney(debit))
          for (const [account, sign] of [
            [debit, -1],
            [credit, 1],
          ] as const)
            if (account && DEPRECIATION_ACCOUNTS.includes(account.number))
              add(account.number, account.name, sign * amount);
        // Tax the bank kept back is interest received and tax paid.
        if (isWithheldInterest(debit?.number, credit?.number)) {
          add(credit!.number, credit!.name, amount);
          add(debit!.number, debit!.name, -amount);
        }
        continue;
      }
      const purpose = isMoney(debit) ? credit : debit;
      if (!purpose) {
        blocking.push({ id: e.id, reason: 'cash_counteraccount_missing' });
        continue;
      }
      if (
        !isCash(debit) &&
        !isCash(credit) &&
        (privateUse.has(e.id) ||
          privateUse.has(e.tax_source_booking_id as string))
      )
        continue;
      const cls = classifyAccount(purpose.number);
      if (
        NEUTRAL_ACCOUNT_NUMBERS.includes(purpose.number) &&
        !openItems.has(purpose.id)
      )
        continue;
      if (
        cls.kind !== 'ertrag' &&
        cls.kind !== 'aufwand' &&
        !taxAccounts.has(purpose.number)
      ) {
        // Income or expense was booked without money, so nothing counts it.
        if (
          profile &&
          (PAYABLE_ACCOUNT.test(purpose.number) || openItems.has(purpose.id)) &&
          e.status !== 'reversed' &&
          !e.reversal_of
        )
          blocking.push({ id: e.id, reason: 'euer_payable_payment' });
        continue;
      }
      const effect = isMoney(debit) ? amount : -amount;
      add(purpose.number, purpose.name, effect);
      if (VAT_OFFICE_ACCOUNTS.includes(purpose.number)) {
        // A reversal takes back the side of its original.
        if (effect > 0 === !e.reversal_of) vatOffice.refunded += effect;
        else vatOffice.paid -= effect;
      }
    }
    const monthly = await readMonthlyTaxReport(
      this.database.db,
      { tenant_id: tenant, actor: currentTenant().email },
      `${year}-01-01`,
      `${year}-12-31`,
      'soll',
    );
    blocking.push(
      ...monthly.blocking_issues.map((issue) => ({
        ...issue,
        id: issue.item_id ?? issue.invoice_id,
      })),
    );
    for (const allocation of only ? [] : monthly.cash_allocations) {
      const revenue = accounts.get(allocation.revenue_coa_id);
      if (!revenue || classifyAccount(revenue.number).kind !== 'ertrag') {
        blocking.push({
          id: allocation.event_id,
          reason: 'monthly_cash_revenue_account_missing',
        });
        continue;
      }
      add(revenue.number, revenue.name, allocation.net);
      add(
        'vat-received',
        'Vereinnahmte Umsatzsteuer aus Rechnungszahlungen',
        allocation.tax,
      );
    }
    const einnahmen: EuerLine[] = [],
      ausgaben: EuerLine[] = [],
      sonstige: EuerLine[] = [];
    for (const l of [...totals.values()].sort((a, b) =>
      a.account.localeCompare(b.account),
    )) {
      if (l.amount === 0) continue;
      if (l.account === 'vat-received' || taxAccounts.has(l.account))
        sonstige.push(l);
      else if (classifyAccount(l.account).kind === 'ertrag') einnahmen.push(l);
      else ausgaben.push(l);
    }
    const sum = (lines: EuerLine[]) =>
      lines.reduce((n, l) => minor(n + l.amount), 0);
    const income = sum(einnahmen),
      expense = sum(ausgaben),
      result = minor(income + expense + sum(sonstige));
    const form = profile?.form
      ? euerForm({
          year,
          accounts: [...totals.values()],
          vat_office: vatOffice,
          small_business: profile.small_business,
        })
      : null;
    return {
      year,
      form,
      partners:
        profile?.shared && form
          ? partnerShares(
              form.result,
              partnersOn(await this.legalForms.partners(), `${year}-12-31`),
            )
          : [],
      ten_day_rule: profile
        ? tenDayNotes(year, await this.vatOfficeMovements(year))
        : [],
      annual_accounts: false,
      report_scope: 'cash-with-evidenced-disposal-deductions',
      status: 'preview',
      calculator_version: `cash-tax-components-v1${sourceRows.some(ordinaryInvoiceService) ? '+ordinary-service-v1' : ''}+${taxRuleVersionForRows(sourceRows)}`,
      skipped_foreign: skipped,
      monthly_services: monthly,
      blocking_issues: blocking,
      einnahmen,
      ausgaben,
      sonstige,
      totals: {
        einnahmen: income,
        einnahmen_eur: toEur(income),
        ausgaben: expense,
        ausgaben_eur: toEur(expense),
        ergebnis: result,
        ergebnis_eur: toEur(result),
      },
    };
  }

  /** The profile, if this company determines its profit by cash accounting. */
  private async cashProfile(year: number) {
    const end = await this.legalForms.profileOn(`${year}-12-31`);
    if (!end || end.profile.profit_method !== 'euer') return null;
    const start =
      profileAt(await this.legalForms.profiles(), `${year}-01-01`) ??
      end.profile;
    return {
      small_business:
        end.form.vat &&
        end.profile.vat_status === 'small_business' &&
        start.vat_status === 'small_business',
      // The form covers income tax years from January to December.
      form:
        end.form.income_tax !== 'none' &&
        end.profile.fiscal_year_start_month === 1,
      shared: end.form.income_tax === 'partners',
    };
  }

  /** Private deposits, with the accounts a partner chose instead. */
  /** The blocks of the SKR04 and accounts somebody chose instead. */
  private async ownerAccounts(): Promise<RegExp> {
    const own = (await this.legalForms.partners()).flatMap((p) => {
      const a = partnerAccounts(p);
      return [a.contribution, a.withdrawal, a.variable, a.fixed].flatMap(
        (account) => account?.number ?? [],
      );
    });
    return new RegExp(`^(${[OWNER_ACCOUNTS, ...own].join('|')})$`);
  }

  /** Accounts of open items with income or an expense, in any year. */
  private async openItemAccounts(): Promise<Set<unknown>> {
    const { rows } = await this.database.db.execute<{ id: string }>(sql`
      SELECT DISTINCT item.id FROM bookings b
      JOIN chart_of_accounts item ON item.tenant_id=b.tenant_id AND item.id IN (b.coa_id, b.counter_coa_id)
      JOIN chart_of_accounts other ON other.tenant_id=b.tenant_id AND other.id IN (b.coa_id, b.counter_coa_id)
      WHERE b.tenant_id = ${tenantId()} AND b.type='entry' AND b.posting_kind='manual'
        AND b.status='posted' AND b.reversal_of IS NULL
        AND item.number ~ ${OPEN_ITEM_ACCOUNT.source} AND other.number ~ '^[4-7][0-9]{3}$'`);
    return new Set(rows.map((r) => r.id));
  }

  private async vatOfficeMovements(year: number): Promise<VatOfficeMovement[]> {
    const { rows } = await this.database.db.execute<{
      id: string;
      date: string;
      amount: string;
    }>(sql`
      SELECT b.id, b.booking_date::text AS date,
        (CASE WHEN credit.number IN (${sql.join(
          VAT_OFFICE_ACCOUNTS.map((n) => sql`${n}`),
          sql`, `,
        )}) THEN abs(b.amount) ELSE -abs(b.amount) END)::text AS amount
      FROM bookings b
      JOIN chart_of_accounts debit ON debit.tenant_id=b.tenant_id AND debit.id=b.coa_id
      JOIN chart_of_accounts credit ON credit.tenant_id=b.tenant_id AND credit.id=b.counter_coa_id
      WHERE b.tenant_id = ${tenantId()} AND b.type='entry' AND b.status='posted'
        AND b.reversal_of IS NULL
        AND (debit.number IN (${sql.join(
          VAT_OFFICE_ACCOUNTS.map((n) => sql`${n}`),
          sql`, `,
        )})
          AND credit.number ~ '^1[678]'
          OR credit.number IN (${sql.join(
            VAT_OFFICE_ACCOUNTS.map((n) => sql`${n}`),
            sql`, `,
          )})
          AND debit.number ~ '^1[678]')
        AND (b.booking_date BETWEEN ${`${year}-01-01`} AND ${`${year}-01-10`}
          OR b.booking_date BETWEEN ${`${year + 1}-01-01`} AND ${`${year + 1}-01-10`})
      ORDER BY b.booking_date, b.id`);
    return rows.map((r) => ({ ...r, amount: minor(r.amount) }));
  }
}
