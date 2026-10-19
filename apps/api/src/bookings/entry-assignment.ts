import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { type DbExecutor, writeAudit } from '../common/audit';
import {
  assertWorkflowRecordActive,
  workflowRecordFilter,
} from '../common/workflow-removal';
import { toEur } from '../money';
import {
  readNoVatPurchasePlans,
  type NoVatPurchasePlans,
} from './no-vat-purchase';
import { readTaxFields } from '../ustva/tax-source';
import type { BankTransactionEntry } from './bank-read';
import {
  liabilitySettlements,
  type LiabilitySettlement,
} from './kontierung-preview';
import {
  bankAccountSql,
  projectedBankEffectSql,
  readBankAllocation,
} from './bank-allocation';

/**
 * Expliziter, atomarer Zuordnungsbefehl für geeignete Entwürfe (CONTRACT §2).
 *
 * Der generische `PUT /v1/bookings/:id` setzt `parent_booking_id` nicht, und
 * `autoLink` läuft nur bei der Erstellung mit implizitem Matching. Für die
 * Umsatzansicht braucht es deshalb einen ausdrücklichen Befehl, der genau
 * einen vollständig passenden, bislang ungebundenen Entwurf an genau eine
 * Bankquelle bindet — mit erneuter serverseitiger Prüfung innerhalb der
 * Transaktion, nicht auf Basis der vorher angezeigten Vorschau.
 *
 * Bewusst nicht enthalten: das Binden bereits festgeschriebener Buchungen.
 * Das braucht eine additive, auditierte Zuordnungsrelation und ist ein
 * eigener Auftrag.
 */

export interface EntryCandidate {
  id: string;
  booking_date: string;
  amount: number;
  amount_eur: string;
  currency: string;
  document_number: string;
  notes: string;
  lifecycle: string;
  posting_kind: string;
  coa_id: string | null;
  counter_coa_id: string | null;
  debit_account: { id: string; number: string; name: string } | null;
  credit_account: { id: string; number: string; name: string } | null;
  document_count: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Ein Entwurf ist nur zuordenbar, wenn er vollständig passt: gleiche
 * signierte Bankwirkung einschließlich geplanter Steuer, gleiche Währung,
 * zwei vorhandene verschiedene Konten, kein Kind, keine
 * Rechnungs- oder Steuerrolle und keine bereits verbrauchte Quelle.
 * Die Bedingungen stehen bewusst in SQL, damit Anzeige und Schreibprüfung
 * nicht auseinanderlaufen können.
 */
function candidateConditions(
  plans: NoVatPurchasePlans,
  bankAlias = 'b',
  entryAlias = 'e',
) {
  const b = sql.raw(bankAlias);
  const e = sql.raw(entryAlias);
  return sql`${e}.tenant_id=${b}.tenant_id
    and ${e}.type='entry' and ${e}.status='draft'
    and ${workflowRecordFilter('booking', sql`${e}.id`)}
    and ${workflowRecordFilter('booking', sql`${b}.id`)}
    and ${e}.parent_booking_id is null
    and ${e}.reversal_of is null and ${e}.reversed_by is null
    and ${e}.invoice_id is null and ${e}.invoice_payment_id is null
    and ${e}.invoice_correction_id is null and ${e}.invoice_refund_id is null
    and ${e}.monthly_service_event_id is null
    and ${e}.tax_source_booking_id is null
    and ${e}.posting_kind not like 'invoice-%'
    and ${e}.posting_kind <> 'manual-tax'
    and coalesce(${e}.posting_kind,'') not like 'monthly-service-%'
    and ${e}.amount <> 0
    and ${e}.currency = ${b}.currency
    and ${e}.coa_id is not null and ${e}.counter_coa_id is not null
    and ${e}.coa_id <> ${e}.counter_coa_id
    and exists(select 1 from chart_of_accounts a where a.tenant_id=${e}.tenant_id and a.id=${e}.coa_id)
    and exists(select 1 from chart_of_accounts a where a.tenant_id=${e}.tenant_id and a.id=${e}.counter_coa_id)
    and not exists(select 1 from bookings c where c.tenant_id=${e}.tenant_id and c.parent_booking_id=${e}.id and ${workflowRecordFilter('booking', sql`c.id`)})
    and not exists(select 1 from bookings tc where tc.tenant_id=${e}.tenant_id and tc.tax_source_booking_id=${e}.id and ${workflowRecordFilter('booking', sql`tc.id`)})
    and not exists(select 1 from invoice_payments p where p.tenant_id=${e}.tenant_id and p.booking_id=${e}.id)
    and ${b}.status='draft'
    and not exists(select 1 from bookings used where used.tenant_id=${b}.tenant_id and used.parent_booking_id=${b}.id and ${workflowRecordFilter('booking', sql`used.id`)})
    and not exists(select 1 from invoice_payments p where p.tenant_id=${b}.tenant_id and (p.booking_id=${b}.id or p.id=${b}.invoice_payment_id))
    and exists(select 1 from jsonb_populate_record(null::bookings,
      to_jsonb(${e})||jsonb_build_object('parent_booking_id',${b}.id)) intent
      cross join lateral (${projectedBankEffectSql(sql`intent`, sql`bank_coa.id`, plans)}) projected
      where projected.valid and projected.effect=${b}.amount::numeric)`;
}

/** Dieselbe Bankseiten-Auflösung wie das Lesemodell und `booking_bank_lifecycle`. */
const BANK_COA_LATERAL = sql`left join lateral (
  ${bankAccountSql()} order by a.id limit 1
) bank_coa on true`;

interface RawCandidateRow {
  [key: string]: unknown;
  id: string;
  booking_date: Date | string;
  amount: number | string;
  currency: string;
  document_number: string | null;
  notes: string | null;
  status: string | null;
  posting_kind: string | null;
  coa_id: string | null;
  counter_coa_id: string | null;
  debit_account: EntryCandidate['debit_account'] | null;
  credit_account: EntryCandidate['credit_account'] | null;
  document_count: number | string | null;
}

/**
 * Kandidaten für die Zuordnung an eine Bankquelle. Schreibfrei; das Ergebnis
 * ist eine Auswahlliste, keine Reservierung. Die erneute Prüfung erfolgt
 * innerhalb der Schreibtransaktion.
 */
export async function bankEntryCandidates(
  tx: DbExecutor,
  tenant: string,
  bankId: string,
): Promise<{
  bank_id: string;
  items: EntryCandidate[];
  liabilities: LiabilitySettlement[];
}> {
  if (!UUID.test(tenant))
    throw new BadRequestException({ error: 'bad_request' });
  if (!UUID.test(bankId))
    throw new BadRequestException({ error: 'bad_request', field: 'id' });
  const bank = await readBankAllocation(tx, tenant, bankId);
  const plans = await readNoVatPurchasePlans(tx, tenant);
  // Offene Verbindlichkeiten: nur Zahlungsausgang mit offenem Rest, Betrag höchstens der Rest.
  // Genau passende zuerst; der Schreibweg ist die Kontierung mit settles_document_id.
  const liabilities =
    bank.status === 'draft' &&
    bank.valid &&
    bank.amount < 0 &&
    bank.remainder < 0 &&
    !bank.consumed_invoice_payment
      ? (await liabilitySettlements(tx, tenant, bank, undefined, plans))
          .filter(
            (item) =>
              item.currency === bank.currency &&
              item.open_amount <= Math.abs(bank.remainder),
          )
          .sort(
            (a, b) => Number(b.matches_remainder) - Number(a.matches_remainder),
          )
      : [];
  if (bank.status !== 'draft' || !bank.valid || !bank.unused)
    return { bank_id: bank.id, items: [], liabilities };
  const result =
    await tx.execute(sql`select e.id,e.booking_date,e.amount,e.currency,e.document_number,e.notes,
    e.status,e.posting_kind,e.coa_id,e.counter_coa_id,
    case when a.id is null then null else jsonb_build_object('id',a.id,'number',a.number,'name',a.name) end as debit_account,
    case when k.id is null then null else jsonb_build_object('id',k.id,'number',k.number,'name',k.name) end as credit_account,
    (select count(*) from booking_documents bd where bd.tenant_id=e.tenant_id and bd.booking_id=e.id)::int as document_count
    from bookings b
    ${BANK_COA_LATERAL}
    join bookings e on ${candidateConditions(plans, 'b', 'e')}
    left join chart_of_accounts a on a.tenant_id=e.tenant_id and a.id=e.coa_id
    left join chart_of_accounts k on k.tenant_id=e.tenant_id and k.id=e.counter_coa_id
    where b.tenant_id=${tenant} and b.type='bank' and b.id=${bankId}::uuid
    order by e.booking_date desc,e.created_at desc,e.id`);
  const items = (result.rows as RawCandidateRow[]).map((row) => {
    const amount = Math.trunc(Number(row.amount));
    return {
      id: String(row.id),
      booking_date:
        row.booking_date instanceof Date
          ? row.booking_date.toISOString().slice(0, 10)
          : row.booking_date.slice(0, 10),
      amount,
      amount_eur: toEur(amount),
      currency: row.currency,
      document_number: row.document_number ?? '',
      notes: row.notes ?? '',
      lifecycle: row.status ?? 'draft',
      posting_kind: row.posting_kind ?? 'manual',
      coa_id: row.coa_id === null ? null : String(row.coa_id),
      counter_coa_id:
        row.counter_coa_id === null ? null : String(row.counter_coa_id),
      debit_account: row.debit_account ?? null,
      credit_account: row.credit_account ?? null,
      document_count: Number(row.document_count ?? 0),
    };
  });
  return { bank_id: bank.id, items, liabilities };
}

export interface EntryAssignmentResult {
  bank_id: string;
  entry: BankTransactionEntry;
  replayed: boolean;
}

/**
 * Bindet genau einen vollständig passenden Entwurf an genau eine Bankquelle.
 *
 * Reihenfolge: zuerst der Mandanten-Journallock, dann die Zielzeilen in
 * stabiler Ordnung. Alle Bedingungen werden innerhalb der Transaktion erneut
 * geprüft; eine veraltete Auswahl wird abgewiesen, nicht stillschweigend
 * übernommen. Ein bereits gebundener Entwurf führt zur idempotenten Antwort,
 * wenn er an genau diese Bankquelle gebunden ist — sonst zum Konflikt.
 */
export async function assignEntryToBank(
  tx: DbExecutor,
  tenant: string,
  bankId: string,
  entryId: string,
  actor: string,
): Promise<EntryAssignmentResult> {
  if (!UUID.test(tenant) || !UUID.test(bankId) || !UUID.test(entryId))
    throw new BadRequestException({ error: 'bad_request' });
  await tx.execute(sql`select journal_lock_tenant(${tenant}::uuid)`);
  // Stabile Sperrreihenfolge unabhängig von der Aufrufreihenfolge.
  const ordered = [bankId, entryId].sort();
  await tx.execute(sql`select id from bookings where tenant_id=${tenant}
    and id in (${sql.join(
      ordered.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}) order by id for update`);

  await assertWorkflowRecordActive(tx, 'booking', entryId);
  const bank = await readBankAllocation(tx, tenant, bankId);
  if (bank.status !== 'draft')
    throw new ConflictException({ error: 'bank_source_not_draft' });

  const current = await tx.execute(
    sql`select id,type,status,parent_booking_id,amount,currency from bookings
    where tenant_id=${tenant} and id=${entryId}::uuid`,
  );
  const row = current.rows[0] as
    | {
        id: string;
        type: string;
        status: string;
        parent_booking_id: string | null;
        amount: number | string;
        currency: string;
      }
    | undefined;
  if (!row) throw new NotFoundException({ error: 'not_found' });

  // Idempotente Wiederholung: derselbe Befehl auf denselben Zustand.
  if (row.parent_booking_id !== null) {
    if (String(row.parent_booking_id) === bankId)
      return {
        bank_id: bankId,
        entry: await entryById(tx, tenant, entryId),
        replayed: true,
      };
    throw new ConflictException({ error: 'entry_already_assigned' });
  }

  if (String(row.type) !== 'entry' || String(row.status) !== 'draft')
    throw new BadRequestException({ error: 'entry_not_assignable' });

  if (!bank.bank_coa_id)
    throw new ConflictException({ error: 'bank_source_unresolved' });
  if (!bank.unused)
    throw new ConflictException({ error: 'bank_source_already_used' });
  if (!bank.valid)
    throw new ConflictException({ error: 'bank_source_invalid' });

  const eligible = await tx.execute(
    sql`select 1 from bookings b
    ${BANK_COA_LATERAL}
    join bookings e on e.tenant_id=b.tenant_id and e.id=${entryId}::uuid
      and ${candidateConditions(await readNoVatPurchasePlans(tx, tenant), 'b', 'e')}
    where b.tenant_id=${tenant} and b.type='bank' and b.id=${bankId}::uuid
      for update of e`,
  );
  if (!eligible.rows.length)
    throw new ConflictException({
      error: 'entry_not_eligible',
      blocking_issues: [
        {
          code: 'entry_not_eligible',
          message:
            'Der Entwurf passt nicht vollständig zum Umsatz: Betrag, Währung, Bankseite, Konten, Belege oder Verwendung müssen übereinstimmen. Bitte die Auswahl erneut prüfen.',
        },
      ],
    });

  const updated = await tx.execute(
    sql`update bookings set parent_booking_id=${bankId}, updated_at=now()
    where tenant_id=${tenant} and id=${entryId}::uuid
      and type='entry' and status='draft' and parent_booking_id is null
    returning id`,
  );
  if (updated.rows.length !== 1)
    throw new ConflictException({ error: 'entry_assignment_changed' });

  await writeAudit(tx, {
    actor,
    action: 'booking.entry.assign',
    entity: 'booking',
    entityId: entryId,
    after: { bank_id: bankId, parent_booking_id: bankId },
  });

  return {
    bank_id: bankId,
    entry: await entryById(tx, tenant, entryId),
    replayed: false,
  };
}

interface RawEntry {
  [key: string]: unknown;
  id: string;
  status: string | null;
  journal_draft_version: string | null;
  journal_group_id: string | null;
  posting_kind: string | null;
  parent_booking_id: string | null;
  booking_date: Date | string;
  amount: number | string;
  tax_amount: number | string;
  currency: string | null;
  document_number: string | null;
  notes: string | null;
  coa_id: string | null;
  counter_coa_id: string | null;
  posted_at: Date | string | null;
  debit_account: BankTransactionEntry['debit_account'] | null;
  credit_account: BankTransactionEntry['credit_account'] | null;
  document_ids: unknown[] | null;
}

/** Liest genau die zugeordnete Zeile für den Rücklesenachweis. */
async function entryById(
  tx: DbExecutor,
  tenant: string,
  entryId: string,
): Promise<BankTransactionEntry> {
  const result = await tx.execute(sql`select e.*,
    case when a.id is null then null else jsonb_build_object('id',a.id,'number',a.number,'name',a.name) end as debit_account,
    case when k.id is null then null else jsonb_build_object('id',k.id,'number',k.number,'name',k.name) end as credit_account,
    coalesce((select jsonb_agg(bd.document_id) from booking_documents bd where bd.tenant_id=e.tenant_id and bd.booking_id=e.id),'[]'::jsonb) as document_ids
    from bookings e
    left join chart_of_accounts a on a.tenant_id=e.tenant_id and a.id=e.coa_id
    left join chart_of_accounts k on k.tenant_id=e.tenant_id and k.id=e.counter_coa_id
    where e.tenant_id=${tenant} and e.id=${entryId}::uuid
      and ${workflowRecordFilter('booking', sql`e.id`)}`);
  const row = result.rows[0] as RawEntry | undefined;
  if (!row) throw new NotFoundException({ error: 'not_found' });
  const amount = Math.trunc(Number(row.amount));
  const taxAmount = Math.trunc(Number(row.tax_amount));
  const postedAt = row.posted_at;
  const allocation = row.parent_booking_id
    ? await readBankAllocation(tx, tenant, row.parent_booking_id)
    : null;
  return {
    ...readTaxFields(row),
    id: String(row.id),
    parent_booking_id:
      row.parent_booking_id === null ? null : String(row.parent_booking_id),
    lifecycle: row.status ?? 'draft',
    journal_draft_version: row.journal_draft_version ?? null,
    journal_group_id: row.journal_group_id ?? null,
    posting_kind: row.posting_kind ?? 'manual',
    booking_date:
      row.booking_date instanceof Date
        ? row.booking_date.toISOString().slice(0, 10)
        : String(row.booking_date).slice(0, 10),
    amount,
    amount_eur: toEur(amount),
    tax_amount: taxAmount,
    tax_amount_eur: toEur(taxAmount),
    currency: row.currency ?? 'EUR',
    document_number: row.document_number ?? '',
    notes: row.notes ?? '',
    rationale: typeof row.rationale === 'string' ? row.rationale : '',
    coa_id: row.coa_id === null ? null : String(row.coa_id),
    counter_coa_id:
      row.counter_coa_id === null ? null : String(row.counter_coa_id),
    debit_account: row.debit_account ?? null,
    credit_account: row.credit_account ?? null,
    posted_at:
      postedAt === null || postedAt === undefined
        ? null
        : postedAt instanceof Date
          ? postedAt.toISOString()
          : String(postedAt),
    document_ids: Array.isArray(row.document_ids)
      ? row.document_ids.map(String)
      : [],
    allocation_effect:
      allocation?.entry_effects.find((entry) => entry.id === entryId)?.effect ??
      0,
  };
}
