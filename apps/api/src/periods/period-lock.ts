import { BadRequestException, ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { type DbExecutor, writeAudit } from '../common/audit';
import {
  bookingDuplicates,
  duplicateIndex,
  type DuplicateIssue,
  invoiceDraftIssue,
  invoiceDuplicates,
} from '../common/duplicates';
import { workflowRecordFilter } from '../common/workflow-removal';
import {
  addOriginalEvidence,
  evidenceReadyAtPosting,
} from '../common/booking-evidence';
import { bankLifecycleSql } from '../bookings/booking-states';
import { roundingResidues } from '../bookings/cents';
import { formatDe } from '../money';
import {
  finishPostingTaxComponents,
  inspectPosting,
  lockPosting,
  writePosting,
} from '../bookings/posting';
import {
  liabilityBalances,
  liabilitySettlementFindings,
} from '../bookings/kontierung-preview';

export const PERIOD_LOCK_VERSION = 'period-lock-v1';
export interface PeriodLockInput {
  version: typeof PERIOD_LOCK_VERSION;
  expected_fingerprint: string;
  idempotency_key: string;
  note?: string;
}
interface Command {
  period: string;
  version: typeof PERIOD_LOCK_VERSION;
  fingerprint: string;
  note: string;
  ids: string[];
}
function assertKey(key: string) {
  if (
    typeof key !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)
  )
    throw new BadRequestException({
      error: 'bad_request',
      field: 'idempotency_key',
    });
}
async function periodState(tx: DbExecutor, tenant: string, period: string) {
  const result = await tx.execute(
    sql`select period,locked,locked_at,locked_by,note from accounting_periods where tenant_id=${tenant} and period=${period}`,
  );
  return (
    (result.rows[0] as
      | {
          period: string;
          locked: boolean;
          locked_at: string | Date | null;
          locked_by: string | null;
          note: string;
        }
      | undefined) ?? {
      period,
      locked: false,
      locked_at: null,
      locked_by: null,
      note: '',
    }
  );
}

/** Older postings with fractions of a cent stop the closing of a balance sheet.
 * The last month of the fiscal year is the last chance to clear them. */
async function residueIssue(tx: DbExecutor, tenant: string, period: string) {
  const [year, month] = period.split('-').map(Number);
  const day = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const profile =
    await tx.execute(sql`select profit_method from company_profiles
    where tenant_id=${tenant} and valid_from<=${day} order by valid_from desc limit 1`);
  if (
    (profile.rows[0] as { profit_method: string } | undefined)
      ?.profit_method !== 'balance'
  )
    return null;
  const { fiscal_year, accounts } = await roundingResidues(tx, tenant, day);
  if (!accounts.length) return null;
  const last = fiscal_year.to <= day;
  const numbers = accounts.map((a) => a.account_number);
  const shown = numbers.slice(0, 5).join(', ');
  return {
    last,
    issue: {
      id: period,
      code: 'posted_fraction_of_cent',
      message: `${accounts.length === 1 ? 'Ein Konto hat' : `${accounts.length} Konten haben`} aus früheren Buchungen Bruchteile eines Cents im Saldo (${shown}${numbers.length > 5 ? ' und weitere' : ''}). ${
        last
          ? 'Buche jetzt die Rundungsdifferenz, sonst lässt sich das Geschäftsjahr nicht abschließen.'
          : 'Buche die Rundungsdifferenz spätestens im letzten Monat des Geschäftsjahres.'
      }`,
    },
  };
}

/** Drafts of this month that may repeat another booking, and invoice drafts
 * whose revenue is already in the books. Hints, never a reason to stop. */
async function duplicateIssues(
  tx: DbExecutor,
  tenant: string,
  period: string,
  ids: string[],
): Promise<Array<DuplicateIssue & { id: string }>> {
  const index = await duplicateIndex(tx, tenant);
  const selected = new Set(ids);
  const reported = new Set<string>();
  const issues = index.bookings
    .filter((booking) => selected.has(booking.id!))
    .flatMap((booking) => {
      reported.add(booking.id!);
      return bookingDuplicates(index, booking)
        .filter((issue) => !reported.has(issue.related.id))
        .map((issue) => ({ id: booking.id!, ...issue }));
    });
  for (const invoice of index.invoices)
    for (const booking of invoiceDuplicates(index, invoice))
      if (
        [booking.date, invoice.issue_date, invoice.service_date].some((date) =>
          date?.startsWith(period),
        )
      )
        issues.push({
          id: booking.id!,
          ...invoiceDraftIssue(booking, invoice),
        });
  return issues;
}

/** Include both dates: closing a tax month must not strand an active draft. */
export async function inspectPeriodLock(
  tx: DbExecutor,
  tenant: string,
  period: string,
) {
  const state = await periodState(tx, tenant, period);
  const selected =
    await tx.execute(sql`with recursive selected as (select id,journal_group_id,tax_source_booking_id,reversal_of from bookings b where tenant_id=${tenant}
    and type='entry' and status='draft' and ${workflowRecordFilter('booking', sql`b.id`)}
    and (to_char(booking_date,'YYYY-MM')=${period} or to_char(coalesce(tax_date,booking_date),'YYYY-MM')=${period})
    union select b.id,b.journal_group_id,b.tax_source_booking_id,b.reversal_of from bookings b join selected s
      on (b.journal_group_id=s.journal_group_id or b.id=s.tax_source_booking_id or b.tax_source_booking_id=s.id or b.id=s.reversal_of)
      where b.tenant_id=${tenant} and b.type='entry' and b.status='draft')
    select id from selected order by (reversal_of is not null), (tax_source_booking_id is not null),id`);
  const ids = (selected.rows as { id: string }[]).map((row) => row.id);
  const inspections: Awaited<ReturnType<typeof inspectPosting>>[] = [];
  // Keep the historical posting command's 100-ID contract. All batches share
  // this snapshot/transaction; there is never a partial period commit.
  for (let i = 0; i < ids.length; i += 100)
    inspections.push(await inspectPosting(tx, tenant, ids.slice(i, i + 100)));
  const blocking_issues = inspections.flatMap((i) => i.preview.blocking_issues);
  // Service recognition may not precede the actual posting of its advances.
  // Same-period receipts are already part of this atomic posting selection.
  const dependencies =
    await tx.execute(sql`select distinct s.id from bookings s join bookings p
    on p.tenant_id=s.tenant_id and p.invoice_id=s.invoice_id and p.posting_kind='invoice-payment'
    and p.tax_context->'invoice_service'=s.tax_context->'invoice_service'
    and p.booking_date < (s.tax_context->'invoice_service'->>'service_date')::date
    where s.tenant_id=${tenant} and s.id=any(ARRAY[${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}]::uuid[])
      and s.posting_kind='invoice-revenue' and p.status='draft'
      and not (p.id=any(ARRAY[${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]::uuid[]))`);
  for (const row of dependencies.rows as { id: string }[])
    blocking_issues.push({
      id: row.id,
      code: 'advance_receipt_not_posted',
      message:
        'Zuerst die Zahlungsperiode der zugehörigen Vorauszahlung prüfen und festschreiben.',
    });
  // Verbindlichkeitsausgleich: Belege der ausgewählten Entwürfe dürfen nicht
  // doppelt oder ohne offenen Posten ausgeglichen sein (3300 bliebe im Soll).
  blocking_issues.push(
    ...liabilitySettlementFindings(
      await liabilityBalances(tx, tenant, { bookingIds: ids }),
    ),
  );
  // Bank heads are sources and never posted. Their original review is written
  // by this lock when a valid bank original is linked; otherwise the head
  // blocks the lock exactly as booking controls report it.
  const banks = await tx.execute(
    sql`select l.id,l.evidence_status,l.allocation_status,b.booking_date::text as day,b.amount::text as amount,b.currency
      from ${bankLifecycleSql(
        tenant,
        sql`select b.id from bookings b where b.tenant_id=${tenant} and b.type='bank'
        and ${workflowRecordFilter('booking', sql`b.id`)} and to_char(b.booking_date,'YYYY-MM')=${period}`,
      )} l join bookings b on b.tenant_id=${tenant} and b.id=l.id
    where l.evidence_status='missing' or l.allocation_status<>'complete' order by b.booking_date,l.id`,
  );
  const bankRows = banks.rows as Array<{
    id: string;
    evidence_status: string;
    allocation_status: string;
    day: string;
    amount: string;
    currency: string;
  }>;
  const bankName = (id: string) => {
    const row = bankRows.find((bank) => bank.id === id)!;
    return `Der Bankumsatz vom ${row.day.split('-').reverse().join('.')} über ${formatDe(BigInt(row.amount))} ${row.currency}`;
  };
  const bankIds = bankRows
    .filter((row) => row.evidence_status === 'missing')
    .map((row) => row.id);
  const ready = await evidenceReadyAtPosting(tx, tenant, bankIds);
  const bank_evidence = bankIds
    .filter((id) => ready.has(id))
    .map((id) => ({ booking_id: id, document_id: ready.get(id)! }));
  for (const id of bankIds.filter((id) => !ready.has(id)))
    blocking_issues.push({
      id,
      code: 'booking_evidence_required',
      message: `${bankName(id)} hat kein gültiges verknüpftes Bankoriginal (Datei fehlt, Hash/Größe weicht ab oder mehrdeutig).`,
    });
  // Same allocation state booking controls report as bank_allocation_incomplete:
  // an unassigned or partial bank head could not be booked after the lock.
  for (const row of bankRows.filter(
    ({ allocation_status }) => allocation_status !== 'complete',
  ))
    blocking_issues.push({
      id: row.id,
      code: 'bank_allocation_incomplete',
      message: `${bankName(row.id)} ist noch nicht vollständig zugeordnet. Kontiere ihn, nach dem Sperren geht das nicht mehr.`,
    });
  const residue = await residueIssue(tx, tenant, period);
  if (residue?.last) blocking_issues.push(residue.issue);
  const duplicates = await duplicateIssues(tx, tenant, period, ids);
  // A running month can still receive bank transactions and documents.
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  if (period >= today.slice(0, 7))
    blocking_issues.push({
      id: period,
      code: 'period_not_ended',
      message:
        'Der Monat ist noch nicht abgelaufen und kann erst nach Monatsende gesperrt werden.',
    });
  if (state.locked)
    blocking_issues.unshift({
      id: period,
      code: 'period_locked',
      message: 'Der Monat ist bereits gesperrt.',
    });
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify({
        version: PERIOD_LOCK_VERSION,
        tenant,
        period,
        state,
        ids,
        postings: inspections.map((i) => i.preview.fingerprint),
        bank_evidence,
      }),
    )
    .digest('hex');
  return {
    inspections,
    preview: {
      version: PERIOD_LOCK_VERSION,
      period,
      period_state: state,
      fingerprint,
      ids,
      can_lock: blocking_issues.length === 0,
      blocking_issues,
      warning_issues: [
        ...inspections.flatMap((i) => i.preview.warning_issues),
        ...(residue && !residue.last ? [residue.issue] : []),
        ...duplicates,
      ],
      items: inspections.flatMap((i) => i.preview.items),
      tax_components: inspections.flatMap((i) => i.preview.tax_components),
      /** Bank originals whose review this lock writes. */
      bank_evidence,
      unlock_mode: 'additions_only' as const,
    },
  };
}
async function command(tx: DbExecutor, tenant: string, key: string) {
  assertKey(key);
  const result = await tx.execute(
    sql`select after from audit_events where tenant_id=${tenant} and entity='period_lock' and action='period.lock.committed' and entity_id=${key}::uuid order by occurred_at,id limit 1`,
  );
  return (result.rows[0] as { after: Command } | undefined)?.after ?? null;
}
async function readResult(
  tx: DbExecutor,
  tenant: string,
  stored: Command,
  replayed: boolean,
) {
  if (stored.ids.length) {
    const result = await tx.execute(
      sql`select id from bookings where tenant_id=${tenant} and id=any(ARRAY[${sql.join(
        stored.ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]::uuid[]) and type='entry' and status in ('posted','reversed')`,
    );
    if (result.rows.length !== stored.ids.length)
      throw new ConflictException({ error: 'period_lock_changed' });
  }
  // A later unlock does not undo the command or make its postings mutable.
  const state = await periodState(tx, tenant, stored.period);
  return {
    version: stored.version,
    period: stored.period,
    ids: stored.ids,
    committed: true as const,
    replayed,
    locked: state.locked,
    period_state: state,
    unlock_mode: 'additions_only' as const,
  };
}
export async function periodLockStatus(
  tx: DbExecutor,
  tenant: string,
  period: string,
  key: string,
) {
  const stored = await command(tx, tenant, key);
  if (!stored || stored.period !== period) return null;
  return readResult(tx, tenant, stored, true);
}
export async function commitPeriodLock(
  tx: DbExecutor,
  tenant: string,
  period: string,
  input: PeriodLockInput,
  actor: string,
) {
  assertKey(input.idempotency_key);
  if (input.version !== PERIOD_LOCK_VERSION)
    throw new BadRequestException({ error: 'period_lock_version_unsupported' });
  if (
    typeof input.expected_fingerprint !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.expected_fingerprint)
  )
    throw new BadRequestException({
      error: 'bad_request',
      field: 'expected_fingerprint',
    });
  await tx.execute(sql`select journal_lock_tenant(${tenant}::uuid)`);
  const previous = await command(tx, tenant, input.idempotency_key);
  if (previous) {
    if (
      previous.period !== period ||
      previous.version !== input.version ||
      previous.fingerprint !== input.expected_fingerprint ||
      previous.note !== (input.note ?? '')
    )
      throw new ConflictException({ error: 'idempotency_conflict' });
    return readResult(tx, tenant, previous, true);
  }
  const inspection = await inspectPeriodLock(tx, tenant, period);
  if (inspection.preview.fingerprint !== input.expected_fingerprint)
    throw new ConflictException({
      error: 'period_lock_changed',
      blocking_issues: inspection.preview.blocking_issues,
    });
  if (!inspection.preview.can_lock)
    throw new ConflictException({
      error: 'period_lock_blocked',
      blocking_issues: inspection.preview.blocking_issues,
    });
  // These are the same validators and writer used by commitPosting. Tenant
  // guards serialize membership, evidence, account and period mutations.
  await tx.execute(sql`select set_config('accounting.period_lock','on',true)`);
  for (const batch of inspection.inspections) {
    await lockPosting(tx, tenant, batch.preview.ids);
    await writePosting(tx, tenant, batch, actor, true);
  }
  // Existing tax legs may be in a later batch than their source.
  for (const batch of inspection.inspections)
    await finishPostingTaxComponents(tx, tenant, batch, actor);
  await addOriginalEvidence(
    tx,
    tenant,
    inspection.preview.bank_evidence,
    actor,
  );
  await tx.execute(sql`insert into accounting_periods(tenant_id,period,locked,locked_at,locked_by,note)
    values(${tenant},${period},true,now(),${actor},${input.note ?? ''})
    on conflict(tenant_id,period) do update set locked=true,locked_at=now(),locked_by=${actor},note=${input.note ?? ''}`);
  await writeAudit(tx, {
    actor,
    action: 'period.lock',
    entity: 'period',
    reason: input.note ?? '',
    after: { period, locked: true },
  });
  const stored: Command = {
    version: input.version,
    period,
    fingerprint: input.expected_fingerprint,
    note: input.note ?? '',
    ids: inspection.preview.ids,
  };
  await writeAudit(tx, {
    actor,
    action: 'period.lock.committed',
    entity: 'period_lock',
    entityId: input.idempotency_key,
    after: stored,
  });
  return readResult(tx, tenant, stored, false);
}
