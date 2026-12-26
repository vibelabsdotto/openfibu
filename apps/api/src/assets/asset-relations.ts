import { sql } from 'drizzle-orm';
import { resolveNoVatComponentValidity } from '../bookings/no-vat-purchase';
import type { DbExecutor } from '../common/audit';
import { monthName } from '../common/periods';
import { textArray } from '../common/sql-arrays';
import { tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { journalRows } from '../bookings/journal-read';
import { deductibleTaxAmount, taxCaseIssues } from '../common/tax-cases';
import { formatDe, toEur } from '../money';
import { readTaxSource } from '../ustva/tax-source';
import type { ScheduleRow } from './depreciation';

export interface AccountRef {
  id: string;
  number: string;
  name: string;
}
export interface DocumentRef {
  id: string;
  number: string | null;
  filename: string;
  date: string | null;
}
export interface AssetDocument extends DocumentRef {
  content_sha256: string | null;
  bytes: number | string;
  has_original: boolean;
}
export function documentRef(document: AssetDocument): DocumentRef {
  return {
    id: document.id,
    number: document.number,
    filename: document.filename,
    date: document.date,
  };
}

/** Reuse the journal's complete, tenant-scoped upstream evidence graph. */
export async function acquisitionDocuments(
  exec: DbExecutor,
  bookingIds: string[],
  activeOnly = false,
): Promise<Map<string, AssetDocument[]>> {
  const result = new Map<string, AssetDocument[]>();
  const tid = tenantId();
  for (let offset = 0; offset < bookingIds.length; offset += 100) {
    const entries = await journalRows(
      exec,
      tid,
      bookingIds.slice(offset, offset + 100),
    );
    const ids = [
      ...new Set(
        entries.flatMap((entry) =>
          entry.documents.map((document) => document.id),
        ),
      ),
    ];
    if (!ids.length) continue;
    const rows =
      await exec.execute(sql`select d.id,d.number,d.filename,d.date::text,d.content_sha256,d.bytes,
      (d.path<>'' and d.content_sha256 ~ '^[a-f0-9]{64}$' and d.bytes>0) as has_original
      from documents d where d.tenant_id=${tid}
        ${activeOnly ? sql`and ${workflowRecordFilter('document', sql`d.id`)}` : sql``}
        and d.id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`,`,
        )}) order by d.id`);
    for (const entry of entries) {
      const related = new Set(entry.documents.map((document) => document.id));
      result.set(
        entry.id,
        (rows.rows as AssetDocument[]).filter((document) =>
          related.has(document.id),
        ),
      );
    }
  }
  return result;
}

export async function assetAccounts(
  exec: DbExecutor,
  ids?: string[],
  activeOnly = false,
): Promise<Map<string, AccountRef & { framework: string }>> {
  const result =
    await exec.execute(sql`select id,number,name,framework from chart_of_accounts
    where tenant_id=${tenantId()}
    ${activeOnly ? sql`and ${workflowRecordFilter('skr', sql`chart_of_accounts.id`)}` : sql``}
    ${
      ids
        ? ids.length
          ? sql`and id in (${sql.join(
              ids.map((id) => sql`${id}::uuid`),
              sql`,`,
            )})`
          : sql`and false`
        : sql``
    }
    order by id`);
  return new Map(
    (result.rows as Array<AccountRef & { framework: string }>).map((row) => [
      row.id,
      row,
    ]),
  );
}

export function accountRef(account: AccountRef | undefined): AccountRef | null {
  return account
    ? { id: account.id, number: account.number, name: account.name }
    : null;
}

/** Reviewed SKR04 pairs used by discovery and all existing asset writers. */
export function accountMappingMatches(
  asset: (AccountRef & { framework: string }) | undefined,
  depreciation: (AccountRef & { framework: string }) | undefined,
  method: string,
): boolean {
  return (
    !!asset &&
    !!depreciation &&
    asset.id !== depreciation.id &&
    asset.framework === '04' &&
    depreciation.framework === '04' &&
    (method === 'gwg'
      ? asset.number === '670'
      : ['470', '500'].includes(asset.number)) &&
    depreciation.number === (method === 'gwg' ? '6260' : '6220')
  );
}

/** The supplier taxed the margin, so there is no tax entry to compare. */
const MARGIN_PURCHASE = 'eu-purchase-margin-scheme';
const PURCHASES = new Set([
  'domestic-purchase',
  'rc-incoming-eu-service',
  'rc-incoming-foreign-service',
  MARGIN_PURCHASE,
]);

/** Basis is the same signed, persisted net plus non-deductible tax used in the
 * actual asset ledger. Unknown entitlement or incomplete components never become zero. */
export function acquisitionCost(
  entry: Record<string, unknown> | undefined,
): number | null {
  if (
    !entry ||
    entry.posting_kind !== 'manual' ||
    entry.tax_source_booking_id != null ||
    !PURCHASES.has(String(entry.tax_category)) ||
    (entry.tax_components_valid !== true &&
      entry.tax_category !== MARGIN_PURCHASE)
  )
    return null;
  const source = readTaxSource(entry);
  if (taxCaseIssues(source, 'posting').length) return null;
  const cost =
    source.amount +
    source.tax_amount -
    deductibleTaxAmount(source.tax_amount, source);
  return Number.isSafeInteger(cost) && cost > 0 ? cost : null;
}

export type AcquisitionEntry = Record<string, unknown> & { id: string };

/** Entries of an acquisition with their accounts, in the order of `ids`. */
export async function acquisitionEntries(
  exec: DbExecutor,
  ids: readonly string[],
  lock = false,
): Promise<AcquisitionEntry[]> {
  if (!ids.length) return [];
  const result = await exec.execute(
    sql`select b.*,b.booking_date::text as booking_date,booking_tax_components_valid(b) as tax_components_valid,
        d.number as coa_number,d.framework as coa_framework,c.number as counter_coa_number,c.framework as counter_coa_framework
      from bookings b
      left join chart_of_accounts d on d.tenant_id=b.tenant_id and d.id=b.coa_id
      left join chart_of_accounts c on c.tenant_id=b.tenant_id and c.id=b.counter_coa_id
      where b.tenant_id=${tenantId()} and b.id=any(${textArray(ids)}::uuid[])
        and ${workflowRecordFilter('booking', sql`b.id`)}
      order by b.id ${lock ? sql`for update of b` : sql``}`,
  );
  const rows = result.rows as AcquisitionEntry[];
  await resolveNoVatComponentValidity(exec, tenantId(), rows);
  return ids.flatMap((id) => rows.find((r) => r.id === id) ?? []);
}

/** Bookings beside the first one, e.g. shipping. They are part of the frozen
 * basis and stand on the first row of the plan. */
export const extraAcquisitions = (planSnapshot: unknown): string[] => {
  const first = Array.isArray(planSnapshot)
    ? (planSnapshot[0] as { extra_booking_ids?: unknown } | undefined)
    : undefined;
  return Array.isArray(first?.extra_booking_ids)
    ? first.extra_booking_ids.map(String)
    : [];
};
/** The plan with its additional bookings, also after it was calculated anew. */
export const withExtraAcquisitions = (
  plan: ScheduleRow[],
  ids: readonly string[],
): ScheduleRow[] =>
  ids.length
    ? plan.map((row, i) => (i ? row : { ...row, extra_booking_ids: [...ids] }))
    : plan;
export interface AcquisitionProblem {
  reason:
    | 'not_found'
    | 'draft'
    | 'reversed'
    | 'account'
    | 'date'
    | 'year'
    | 'tax_case'
    | 'amount';
  message: string;
  expected_eur?: string;
  booked_eur?: string;
  difference_eur?: string;
}

const germanDay = (iso: string) => iso.split('-').reverse().join('.');

/** Why these bookings are not the acquisition of the asset, or null. The cost
 * is the price without deductible input tax and with everything that belongs
 * to it, § 255 Abs. 1 HGB. */
export function acquisitionProblem(
  entries: readonly AcquisitionEntry[],
  wanted: {
    ids: readonly string[];
    fixed: { id: string; number: string; name: string } | null;
    cost: number;
    acquired_at: string;
    /** Additional costs of a later fiscal year change the plan. */
    same_year: (day: string) => boolean;
  },
): AcquisitionProblem | null {
  if (entries.length !== wanted.ids.length)
    return {
      reason: 'not_found',
      message:
        'Eine der Buchungen gibt es nicht mehr. Prüfe die Kennungen mit openfibu bookings.',
    };
  let booked = 0;
  for (const [index, entry] of entries.entries()) {
    const day = String(entry.booking_date);
    const label = `Die Buchung vom ${germanDay(day)}`;
    if (entry.reversal_of || entry.reversed_by || entry.status === 'reversed')
      return { reason: 'reversed', message: `${label} ist storniert.` };
    if (entry.status !== 'posted' && !protectedJournalDraft(entry))
      return {
        reason: 'draft',
        message: `${label} ist noch ein Entwurf. Sperre ${monthName(day)}, dann ist sie festgeschrieben, und lege danach die Anlage an. Ist das der letzte Monat des Geschäftsjahres, öffne ihn dafür noch einmal: Dort steht auch die Abschreibung.`,
      };
    if (wanted.fixed && entry.coa_id !== wanted.fixed.id)
      return {
        reason: 'account',
        message: `${label} steht auf ${String(entry.coa_number)}, die Anlage auf ${wanted.fixed.number} ${wanted.fixed.name}. Beide brauchen dasselbe Anlagenkonto. Storniere die Buchung und buche sie auf ${wanted.fixed.number}.`,
      };
    if (index === 0 && day !== wanted.acquired_at)
      return {
        reason: 'date',
        message: `${label} passt nicht zum Tag der Anschaffung ${germanDay(wanted.acquired_at)}. Nimm den Tag der Buchung.`,
      };
    if (!wanted.same_year(day))
      return {
        reason: 'year',
        message: `${label} liegt in einem anderen Geschäftsjahr als die Anschaffung. Nachträgliche Kosten aus einem anderen Jahr werden noch nicht unterstützt.`,
      };
    const cost =
      entry.type === 'entry' &&
      entry.currency === 'EUR' &&
      entry.counter_coa_id &&
      entry.counter_coa_id !== entry.coa_id
        ? acquisitionCost(entry)
        : null;
    if (cost === null)
      return {
        reason: 'tax_case',
        message: `${label} ist kein Einkauf in Euro mit vollständigem Steuerfall. Prüfe Steuerfall und Vorsteuer der Buchung.`,
      };
    booked += cost;
  }
  if (booked === wanted.cost) return null;
  const money = (minor: number) => `${formatDe(minor)} €`;
  return {
    reason: 'amount',
    message: `Angegeben sind ${money(wanted.cost)}, gebucht sind ${money(booked)}. Der Unterschied ist ${money(Math.abs(booked - wanted.cost))}. Zu den Anschaffungskosten gehört der Preis ohne abziehbare Vorsteuer, dazu Versand und andere Nebenkosten (§ 255 Abs. 1 HGB). Gehört noch eine Buchung dazu, gib sie als weitere Buchung an.`,
    expected_eur: toEur(wanted.cost),
    booked_eur: toEur(booked),
    difference_eur: toEur(booked - wanted.cost),
  };
}

/** Only this explicit immutable draft contract may stand in for a posted source. */
export function protectedJournalDraft(entry: Record<string, unknown>): boolean {
  return (
    entry.status === 'draft' &&
    entry.journal_draft_version === 'period-lock-v1' &&
    typeof entry.journal_group_id === 'string' &&
    entry.posted_at == null
  );
}
