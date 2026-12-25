import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import type { caseIssue } from '../common/capital-cases';
import { isWholeCents } from '../common/cents';
import { formatPlain, roundMinor, toEur } from '../money';
import { readBankAllocation } from './bank-allocation';
import type { BulkKontierungPreviewDto } from './dto';
import {
  kontierungDigest,
  kontierungPreview,
  type KontierungAccount,
  type KontierungIssue,
  type KontierungPreview,
  type KontierungPreviewInput,
} from './kontierung-preview';

export interface BulkIssue extends KontierungIssue {
  bank_ids: string[];
}

export interface BulkKontierungItem {
  bank_id: string;
  booking_date: string;
  counterparty: string;
  notes: string;
  /** Signed amount of the bank transaction. */
  bank_amount: number;
  bank_amount_eur: string;
  /** What this call books: the open remainder, split into net and tax. */
  gross: number;
  gross_eur: string;
  net: number;
  net_eur: string;
  tax: number;
  tax_eur: string;
  currency: string;
  can_save: boolean;
}

export interface BulkKontierungPreview {
  fingerprint: string;
  can_save: boolean;
  count: number;
  account: KontierungAccount | null;
  document_id: string | null;
  first_date: string;
  last_date: string;
  currency: string;
  /** Signed: money that left the bank is negative. */
  total: number;
  total_eur: string;
  net: number;
  net_eur: string;
  tax: number;
  tax_eur: string;
  items: BulkKontierungItem[];
  blocking_issues: BulkIssue[];
  warning_issues: BulkIssue[];
}

type CaseProfile = (date: string) => Promise<Parameters<typeof caseIssue>[1]>;

/** One booking per bank transaction, each through the ordinary preview. */
export async function bulkKontierungPreview(
  tx: DbExecutor,
  tenant: string,
  input: BulkKontierungPreviewDto,
  caseProfile: CaseProfile,
): Promise<{
  preview: BulkKontierungPreview;
  rows: Array<{ input: KontierungPreviewInput; preview: KontierungPreview }>;
}> {
  const { bank_ids, account_id, tax_date, rationale, ...common } = input;
  void rationale;
  const names = await tx.execute(sql`select b.id, b.notes,
      coalesce((select bt.counterparty_name from bank_transactions bt
        where bt.tenant_id=b.tenant_id and bt.booking_id=b.id limit 1), '') as counterparty
    from bookings b
    where b.tenant_id=${tenant} and b.id in (${sql.join(
      bank_ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
  const shown = new Map(
    (
      names.rows as Array<{ id: string; notes: string; counterparty: string }>
    ).map((row) => [row.id, row]),
  );
  const rows: Array<{
    input: KontierungPreviewInput;
    preview: KontierungPreview;
  }> = [];
  const items: BulkKontierungItem[] = [];
  const blocking = new Map<string, BulkIssue>();
  const warning = new Map<string, BulkIssue>();
  const collect = (
    into: Map<string, BulkIssue>,
    issue: KontierungIssue,
    bankId: string,
  ) => {
    const key = `${issue.code}|${issue.message}`;
    const known = into.get(key);
    if (known) known.bank_ids.push(bankId);
    else into.set(key, { ...issue, bank_ids: [bankId] });
  };
  let account: KontierungAccount | null = null;
  for (const bankId of bank_ids) {
    const bank = await readBankAllocation(tx, tenant, bankId);
    const outgoing = bank.remainder < 0;
    const gross = roundMinor(Math.abs(bank.remainder));
    const row: KontierungPreviewInput = {
      ...common,
      bank_id: bankId,
      coa_id: outgoing ? account_id : bank.bank_coa_id,
      counter_coa_id: outgoing ? bank.bank_coa_id : account_id,
      gross_amount_eur: formatPlain(gross, 4),
      tax_date: tax_date === 'booking_date' ? bank.booking_date : tax_date,
    };
    const preview = await kontierungPreview(tx, tenant, row, caseProfile);
    rows.push({ input: row, preview });
    account ??= outgoing ? preview.accounts.debit : preview.accounts.credit;
    if (bank.remainder === 0)
      collect(
        blocking,
        {
          code: 'bank_already_assigned',
          message: 'Der Umsatz ist schon vollständig gebucht.',
        },
        bankId,
      );
    else if (!isWholeCents(bank.remainder))
      collect(
        blocking,
        {
          code: 'fraction_of_cent',
          message:
            'Der Rest des Umsatzes hat Bruchteile eines Cents. Stelle zuerst die Entwürfe auf ganze Cent.',
        },
        bankId,
      );
    else
      for (const issue of preview.blocking_issues)
        collect(blocking, issue, bankId);
    for (const issue of preview.warning_issues) collect(warning, issue, bankId);
    items.push({
      bank_id: bankId,
      booking_date: bank.booking_date,
      counterparty: shown.get(bank.id)?.counterparty ?? '',
      notes: shown.get(bank.id)?.notes ?? '',
      bank_amount: bank.amount,
      bank_amount_eur: toEur(bank.amount),
      gross,
      gross_eur: toEur(gross),
      net: preview.effect.amount,
      net_eur: preview.effect.amount_eur,
      tax: preview.effect.tax_amount,
      tax_eur: preview.effect.tax_amount_eur,
      currency: bank.currency,
      can_save: preview.can_save && bank.remainder !== 0,
    });
  }
  const currencies = new Set(items.map((item) => item.currency));
  if (currencies.size > 1)
    collect(
      blocking,
      {
        code: 'mixed_currencies',
        message: 'Wähle nur Umsätze in derselben Währung.',
      },
      items[0].bank_id,
    );
  const sum = (pick: (item: BulkKontierungItem, index: number) => number) =>
    items.reduce((total, item, index) => total + pick(item, index), 0);
  const total = sum((item) => Math.sign(item.bank_amount) * item.gross);
  const net = sum((item) => item.net);
  const tax = sum((item) => item.tax);
  const dates = items.map((item) => item.booking_date).sort();
  const blocking_issues = [...blocking.values()];
  return {
    rows,
    preview: {
      fingerprint: kontierungDigest({
        version: 'kontierung-bulk-v1',
        tenant,
        rows: rows.map((row) => row.preview.fingerprint),
      }),
      can_save: blocking_issues.length === 0,
      count: items.length,
      account,
      document_id: input.document_id ?? null,
      first_date: dates[0],
      last_date: dates[dates.length - 1],
      currency: items[0].currency,
      total,
      total_eur: toEur(total),
      net,
      net_eur: toEur(net),
      tax,
      tax_eur: toEur(tax),
      items,
      blocking_issues,
      warning_issues: [...warning.values()],
    },
  };
}
