import { createHash } from 'node:crypto';
import { readDocumentOriginal } from '../documents/document-storage';
import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { toEur } from '../money';
import { DatabaseService } from '../database/database.service';
import { currentTenant, tenantId } from '../common/tenant';
import {
  readMonthlyTaxReport,
  type MonthlyReport,
} from '../invoices/monthly-services/reporting';
import { classifyAccount, isLiquidAccount } from '../common/account-class';
import { attachInvoiceAdjustmentSources } from '../ustva/invoice-adjustment-source';
import type { UstvaInput } from '../common/tax';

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
interface EntryRow {
  id: string;
  amount: string | number;
  tax_amount: string | number;
  coa_id: string | null;
  counter_coa_id: string | null;
  posting_kind: string;
  currency: string;
  import_direction: number | null;
  invoice_revenue_coa_id: string | null;
  tax_category: string;
  tax_rate: string | number;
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
  '3801',
  '3806',
  '3830',
  '3840',
]);

/** EUR cash working paper. Never an HGB annual account or a tax filing.
 * Direct cash movements use the actual journal account and debit/credit sign.
 * Invoice payments carry persisted gross/tax allocation; their revenue account
 * comes from the original invoice-revenue pair, including earlier years.
 */
@Injectable()
export class EuerService {
  constructor(private readonly database: DatabaseService) {}

  async getEuer(year: number): Promise<{
    year: number;
    annual_accounts: false;
    report_scope: 'cash-with-evidenced-disposal-deductions';
    status: 'preview';
    skipped_foreign: number;
    blocking_issues: Array<{ id: string; reason: string }>;
    einnahmen: EuerLine[];
    ausgaben: EuerLine[];
    sonstige: EuerLine[];
    totals: EuerTotals;
    monthly_services: MonthlyReport;
  }> {
    const tenant = tenantId();
    const entriesRes = await this.database.db.execute(sql`
      WITH RECURSIVE import_directions AS (
        SELECT id, CASE WHEN amount < 0 THEN -1 ELSE 1 END AS direction
        FROM bookings WHERE tenant_id = ${tenant} AND posting_kind = 'import' AND reversal_of IS NULL
        UNION ALL
        SELECT b.id, d.direction FROM bookings b JOIN import_directions d ON b.reversal_of = d.id
        WHERE b.tenant_id = ${tenant} AND b.posting_kind = 'import'
      )
      SELECT b.id, b.amount, b.coa_id, b.counter_coa_id, b.tax_amount, b.posting_kind,
        b.currency, b.tax_rate, b.tax_category, d.direction AS import_direction,
        jsonb_build_object('path',adoc.path,'bytes',adoc.bytes,'content_sha256',adoc.content_sha256) AS asset_document,
        (ad.id IS NOT NULL AND b.booking_date=ad.disposed_at AND b.status='posted'
          AND b.reversal_of IS NULL AND b.tax_amount=0 AND b.tax_rate=0
          AND b.counter_coa_id=(ad.snapshot->>'fixed_asset_coa_id')::uuid
          AND ((b.posting_kind='asset-disposal-depreciation' AND b.id=ad.depreciation_booking_id AND b.amount=ad.depreciation_amount AND b.coa_id=(ad.snapshot->>'depreciation_coa_id')::uuid)
            OR (b.posting_kind='asset-disposal-residual' AND b.id=ad.residual_booking_id AND b.amount=ad.residual_book_value AND b.coa_id=ad.residual_coa_id))
          AND adoc.content_sha256=ad.document_sha256 AND adoc.bytes=ad.document_bytes AND NOT adoc.quarantined
          AND EXISTS(SELECT 1 FROM booking_documents bd WHERE bd.tenant_id=b.tenant_id AND bd.booking_id=b.id AND bd.document_id=ad.document_id)) AS asset_disposal_valid,
        (SELECT r.counter_coa_id FROM bookings r
          WHERE r.tenant_id = b.tenant_id AND r.invoice_id = b.invoice_id
            AND b.posting_kind IN ('invoice-payment','invoice-refund') AND r.posting_kind = 'invoice-revenue'
            AND r.tax_rate = b.tax_rate AND r.reversal_of IS NULL
            AND r.status IN ('posted', 'reversed')) AS invoice_revenue_coa_id
      FROM bookings b LEFT JOIN import_directions d ON d.id = b.id
      LEFT JOIN asset_disposals ad ON ad.tenant_id=b.tenant_id AND b.id IN (ad.depreciation_booking_id,ad.residual_booking_id)
      LEFT JOIN documents adoc ON adoc.tenant_id=ad.tenant_id AND adoc.id=ad.document_id
      WHERE b.tenant_id = ${tenant} AND b.type = 'entry'
        AND b.status IN ('posted', 'reversed', 'legacy')
        AND b.booking_date >= ${`${year}-01-01`} AND b.booking_date <= ${`${year}-12-31`}`);
    const coaRes = await this.database.db.execute<CoaRow>(
      sql`SELECT id, number, name FROM chart_of_accounts WHERE tenant_id = ${tenant}`,
    );
    const bankRes = await this.database.db.execute<{ skr_account: string }>(
      sql`SELECT skr_account FROM bank_accounts WHERE tenant_id = ${tenant}`,
    );
    const entries = entriesRes.rows as unknown as EntryRow[];
    const sourceRows: UstvaInput[] = entries.map((e) => ({
      id: e.id,
      posting_kind: e.posting_kind,
      amount: minor(e.amount),
      tax_amount: minor(e.tax_amount),
      tax_category: e.tax_category,
      tax_rate_pct: Number(e.tax_rate),
    }));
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
    for (const e of entries) {
      // Every monthly cash leg is classified once from its verified event below.
      if (e.posting_kind?.startsWith('monthly-service-')) continue;
      if ((e.currency ?? 'EUR') !== 'EUR') {
        skipped++;
        blocking.push({
          id: e.id,
          reason: 'foreign_currency_without_eur_basis',
        });
        continue;
      }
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
      if (isCash(debit) === isCash(credit)) continue;
      const purpose = isCash(debit) ? credit : debit;
      if (!purpose) {
        blocking.push({ id: e.id, reason: 'cash_counteraccount_missing' });
        continue;
      }
      const cls = classifyAccount(purpose.number);
      if (NEUTRAL_ACCOUNT_NUMBERS.includes(purpose.number)) continue;
      if (
        cls.kind !== 'ertrag' &&
        cls.kind !== 'aufwand' &&
        !TAX_CASH_ACCOUNTS.has(purpose.number)
      )
        continue;
      add(purpose.number, purpose.name, isCash(debit) ? amount : -amount);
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
    for (const allocation of monthly.cash_allocations) {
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
      if (l.account === 'vat-received' || TAX_CASH_ACCOUNTS.has(l.account))
        sonstige.push(l);
      else if (classifyAccount(l.account).kind === 'ertrag') einnahmen.push(l);
      else ausgaben.push(l);
    }
    const sum = (lines: EuerLine[]) =>
      lines.reduce((n, l) => minor(n + l.amount), 0);
    const income = sum(einnahmen),
      expense = sum(ausgaben),
      result = minor(income + expense + sum(sonstige));
    return {
      year,
      annual_accounts: false,
      report_scope: 'cash-with-evidenced-disposal-deductions',
      status: 'preview',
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
}
