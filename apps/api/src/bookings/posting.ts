import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { type DbExecutor, writeAudits } from '../common/audit';
import type { DuplicateIssue } from '../common/duplicates';
import {
  assertWorkflowRecordActive,
  removedBookings,
  workflowRecordFilter,
} from '../common/workflow-removal';
import {
  addOriginalEvidence,
  inspectBookingEvidences,
  type BookingEvidenceInspection,
} from '../common/booking-evidence';
import { isWholeCents } from '../common/cents';
import {
  ROUNDING_DIFFERENCE_SUBCASE,
  taxCaseIssues,
} from '../common/tax-cases';
import { formatDe } from '../money';
import { resolveNoVatComponentValidity } from './no-vat-purchase';
import { assetSourceColumns, readTaxFields } from '../ustva/tax-source';
import {
  inspectActiveTaxComponents,
  writeTaxComponents,
  type TaxComponent,
} from './tax-components';
import { journalRows, type JournalRow } from './journal-read';
import { shapeRow, shapeRows } from '../ustva/row-shape';

export interface PostingIssue {
  id: string;
  code: string;
  message: string;
  /** The other record a hint points to. */
  related?: DuplicateIssue['related'];
}
export interface PostingPreview {
  ids: string[];
  fingerprint: string;
  can_post: boolean;
  items: JournalRow[];
  blocking_issues: PostingIssue[];
  warning_issues: PostingIssue[];
  tax_components: Array<TaxComponent & { tax_source_booking_id: string }>;
}
export interface PostingInput {
  ids: string[];
  expected_fingerprint: string;
  idempotency_key: string;
}
export interface PostingResult {
  ids: string[];
  posted: true;
  replayed: boolean;
}
interface Account {
  id: string;
  number: string;
  framework: string;
  name: string;
}
interface StoredBooking {
  id: string;
  type: string;
  status: string;
  coa_id: string | null;
  counter_coa_id: string | null;
  amount: string | number;
  tax_amount: string | number;
  tax_rate: string | number;
  tax_category: string;
  posting_kind: string;
  currency: string;
  booking_date: Date | string;
  tax_date: Date | string | null;
  [key: string]: unknown;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function postingIds(ids: unknown): string[] {
  if (
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 100 ||
    ids.some((id) => typeof id !== 'string' || !UUID.test(id)) ||
    new Set((ids as string[]).map((id) => id.toLowerCase())).size !== ids.length
  )
    throw new BadRequestException({ error: 'bad_request', field: 'ids' });
  // Preserve the exact validated tokens. Ordering is part of the idempotent command.
  return ids as string[];
}
function key(value: string) {
  if (typeof value !== 'string' || !UUID.test(value))
    throw new BadRequestException({
      error: 'bad_request',
      field: 'idempotency_key',
    });
}
function idArray(ids: string[]) {
  return sql`ARRAY[${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]::uuid[]`;
}
function canonical(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
const digest = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
const date = (value: Date | string) =>
  value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);

/** A reversal mirrors its original, an asset leaves the ledger with the cost it
 * entered with, and a rounding difference clears what is less than a cent. */
const mayCarryFraction = (row: StoredBooking): boolean =>
  row.reversal_of != null ||
  row.posting_kind.startsWith('asset-') ||
  (row.tax_subcase === ROUNDING_DIFFERENCE_SUBCASE &&
    Math.abs(Number(row.amount)) < 100);

function taxIssues(
  row: StoredBooking,
  accounts: Account[],
  add: (code: string, message: string) => void,
) {
  const debit = accounts.find((a) => a.id === row.coa_id);
  const credit = accounts.find((a) => a.id === row.counter_coa_id);
  for (const issue of taxCaseIssues(
    {
      ...row,
      ...readTaxFields(row),
      amount: Number(row.amount),
      tax_amount: Number(row.tax_amount),
      booking_date: date(row.booking_date),
      tax_date: row.tax_date === null ? null : date(row.tax_date),
      coa_number: debit?.number,
      coa_framework: debit?.framework,
      counter_coa_number: credit?.number,
      counter_coa_framework: credit?.framework,
    },
    'posting',
  ))
    add(issue.code, issue.message);
}

/** Issued invoices prove their own postings; they are not documents. */
async function invoiceOriginals(
  tx: DbExecutor,
  tenant: string,
  items: JournalRow[],
) {
  const ids = [
    ...new Set(
      items.flatMap((item) =>
        item.sources.filter((s) => s.kind === 'invoice').map((s) => s.id),
      ),
    ),
  ].sort();
  if (!ids.length) return [];
  const result = await tx.execute(sql`select id,pdf_sha256,xml_sha256,
    pdf_sha256 is not null as pdf_valid,true as xml_valid
    from invoices where tenant_id=${tenant} and id=any(${idArray(ids)}) order by id`);
  return result.rows as Array<{
    id: string;
    pdf_sha256: string | null;
    xml_sha256: string | null;
    pdf_valid: boolean;
    xml_valid: boolean;
  }>;
}

/** No writes, locks or evidence reviews here. Preview runs in a DB READ ONLY
 * snapshot; commit invokes this same decision after acquiring the tenant lock. */
export async function inspectPosting(
  tx: DbExecutor,
  tenant: string,
  suppliedIds: string[],
) {
  const ids = postingIds(suppliedIds);
  const selected = await tx.execute(
    sql`select b.*,case when b.tax_source_booking_id is not null then
      exists(select 1 from bookings s where s.tenant_id=b.tenant_id and s.id=b.tax_source_booking_id
        and booking_tax_components_valid(s))
      else booking_tax_components_valid(b) end as tax_components_valid
      from bookings b where b.tenant_id=${tenant} and b.id=any(${idArray(ids)}) order by b.id`,
  );
  const rows = selected.rows as StoredBooking[];
  await resolveNoVatComponentValidity(tx, tenant, rows);
  if (rows.length !== ids.length)
    throw new NotFoundException({ error: 'not_found' });
  // Keep derived validation context out of the historical stored-row fingerprint.
  // These identities come only from authoritative same-tenant asset relations.
  const assetSources = await tx.execute(sql`select b.id,${assetSourceColumns}
    from bookings b where b.tenant_id=${tenant} and b.id=any(${idArray(ids)})
      and b.posting_kind like 'asset-%' order by b.id`);
  const assetProvenance = new Map(
    (
      assetSources.rows as Array<{
        id: string;
        asset_id: string | null;
        asset_disposal_id: string | null;
      }>
    ).map((row) => [row.id, row]),
  );
  const items = await journalRows(tx, tenant, ids);
  const accountResult =
    await tx.execute(sql`select id,framework,number,name from chart_of_accounts where tenant_id=${tenant}
    and id in (select coa_id from bookings where tenant_id=${tenant} and id=any(${idArray(ids)})
      union select counter_coa_id from bookings where tenant_id=${tenant} and id=any(${idArray(ids)})) order by id`);
  const accounts = accountResult.rows as Account[];
  const periods =
    await tx.execute(sql`select * from accounting_periods where tenant_id=${tenant}
    and period in (select to_char(booking_date,'YYYY-MM') from bookings where tenant_id=${tenant} and id=any(${idArray(ids)})
      union select to_char(coalesce(tax_date,booking_date),'YYYY-MM') from bookings where tenant_id=${tenant} and id=any(${idArray(ids)})) order by period`);
  const locked = new Set(
    (periods.rows as Array<{ period: string; locked: boolean }>)
      .filter((p) => p.locked)
      .map((p) => p.period),
  );
  const originals = await invoiceOriginals(tx, tenant, items);
  const archived = await removedBookings(tx, tenant, [
    ...ids,
    ...rows.flatMap((row) =>
      typeof row.parent_booking_id === 'string' ? [row.parent_booking_id] : [],
    ),
  ]);
  const active = rows
    .filter(
      (row) =>
        row.type === 'entry' &&
        !archived.has(row.id) &&
        !archived.has(String(row.parent_booking_id)),
    )
    .map((row) => row.id);
  const componentPlans = await inspectActiveTaxComponents(tx, tenant, active);
  const checks = await inspectBookingEvidences(
    tx,
    tenant,
    new Map(
      active.map((id) => [
        id,
        items.find((item) => item.id === id)!.documents.map((d) => d.id),
      ]),
    ),
  );
  const evidence = new Map<string, BookingEvidenceInspection>();
  const tax_components: PostingPreview['tax_components'] = [];
  const blocking_issues: PostingIssue[] = [],
    warning_issues: PostingIssue[] = [];
  for (const row of rows) {
    const add = (code: string, message: string) =>
      blocking_issues.push({ id: row.id, code, message });
    if (archived.has(row.id)) {
      add(
        'record_removed',
        'Diese Buchung wurde aus der aktiven Bearbeitung entfernt und darf nicht festgeschrieben werden.',
      );
      continue;
    }
    if (
      typeof row.parent_booking_id === 'string' &&
      archived.has(row.parent_booking_id)
    ) {
      add(
        'record_removed',
        'Die verknüpfte Quelle wurde aus der aktiven Bearbeitung entfernt.',
      );
      continue;
    }
    if (row.type !== 'entry') {
      add(
        'entry_required',
        'Bankbewegungen sind Quellen und dürfen nicht festgeschrieben werden.',
      );
      continue;
    }
    const service = (
      row.tax_context as
        { invoice_service?: { service_date: string } } | undefined
    )?.invoice_service;
    if (
      service &&
      ['invoice-revenue', 'invoice-vat', 'invoice-advance-settlement'].includes(
        String(row.posting_kind),
      ) &&
      service.service_date >
        new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Europe/Berlin',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date())
    )
      add(
        'service_date_not_reached',
        'Die geplante Leistung kann erst zum Leistungsdatum in der ausdrücklichen Periodenprüfung festgeschrieben werden.',
      );
    if (row.status !== 'draft')
      add('not_draft', 'Nur ein Entwurf kann festgeschrieben werden.');
    if (!row.coa_id || !row.counter_coa_id)
      add('accounts_required', 'Soll- und Habenkonto fehlen.');
    else if (row.coa_id === row.counter_coa_id)
      add('same_account', 'Soll- und Habenkonto müssen verschieden sein.');
    else if (
      !accounts.some((a) => a.id === row.coa_id) ||
      !accounts.some((a) => a.id === row.counter_coa_id)
    )
      add(
        'accounts_required',
        'Die Konten müssen im eigenen Mandanten vorhanden sein.',
      );
    if (!Number.isSafeInteger(Number(row.amount)))
      add(
        'invalid_amount',
        'Der Betrag ist keine sichere Minor-Unit-Ganzzahl.',
      );
    else if (Number(row.amount) === 0)
      add('zero_amount', 'Der Buchungsbetrag darf nicht null sein.');
    taxIssues({ ...row, ...assetProvenance.get(row.id) }, accounts, add);
    const components =
      row.journal_draft_version === 'period-lock-v1' &&
      row.tax_source_booking_id != null
        ? { components: [], blocking_issues: [] }
        : componentPlans.get(row.id)!;
    for (const issue of components.blocking_issues)
      add(issue.code, issue.message);
    tax_components.push(
      ...components.components.map((component) => ({
        ...component,
        tax_source_booking_id: row.id,
      })),
    );
    const fraction = [
      Number(row.amount),
      Number(row.tax_amount),
      ...components.components.map((component) => component.amount),
    ].find((minor) => !isWholeCents(minor));
    if (fraction !== undefined && !mayCarryFraction(row))
      add(
        'fraction_of_cent',
        `${formatDe(fraction, 4)} ${row.currency} hat Bruchteile eines Cents, gebucht wird in ganzen Cent. ${
          ['manual', 'payment'].includes(row.posting_kind)
            ? 'Stelle die Entwürfe in einem Schritt auf ganze Cent.'
            : 'Erfasse die Zahlung an der Rechnung neu.'
        }`,
      );
    if (
      locked.has(date(row.booking_date).slice(0, 7)) ||
      locked.has(date(row.tax_date ?? row.booking_date).slice(0, 7))
    )
      add('period_locked', 'Die Buchungs- oder Steuerperiode ist gesperrt.');
    const item = items.find((item) => item.id === row.id)!;
    const check = checks.get(row.id)!;
    evidence.set(row.id, check);
    if (check.status === 'missing')
      add('booking_evidence_required', 'Ein gültiger Originalnachweis fehlt.');
    if (check.status === 'generated_source') {
      const invoiceIds = new Set(
        item.sources.filter((s) => s.kind === 'invoice').map((s) => s.id),
      );
      const validInvoice = originals.some(
        (o) => invoiceIds.has(o.id) && o.pdf_valid && o.xml_valid,
      );
      if (!validInvoice && !check.originals.some((o) => o.valid))
        add(
          'booking_evidence_required',
          'Der erzeugte Buchungssatz hat keinen prüfbaren Originalnachweis am Ursprung.',
        );
    }
    if (row.currency !== 'EUR')
      warning_issues.push({
        id: row.id,
        code: 'foreign_currency_not_converted',
        message:
          'Für diese Währung entsteht keine automatische EUR-Umrechnung.',
      });
  }
  // Later optional columns count only with a set value (see ustva/row-shape).
  const fingerprint = digest({
    version: 'journal-posting-datev-v1',
    tenant,
    ids,
    rows: shapeRows('bookings', rows),
    accounts,
    periods: periods.rows,
    items: items.map((item) => shapeRow('bookings', item)),
    originals,
    evidence: [...evidence.entries()],
    blocking_issues,
    tax_components,
  });
  const preview: PostingPreview = {
    ids,
    fingerprint,
    can_post: blocking_issues.length === 0,
    items,
    blocking_issues,
    warning_issues,
    tax_components,
  };
  return { preview, evidence };
}

/** Lock before any reads/row locks. The same advisory lock is taken by journal,
 * period, evidence, original-link and account guards, including absent rows. */
export async function lockPosting(
  tx: DbExecutor,
  tenant: string,
  ids: string[],
) {
  postingIds(ids);
  await tx.execute(sql`select journal_lock_tenant(${tenant}::uuid)`);
  await tx.execute(
    sql`select id from bookings where tenant_id=${tenant} and id=any(${idArray(ids)}) order by id for update`,
  );
  await tx.execute(sql`select id from chart_of_accounts where tenant_id=${tenant} and id in (
    select coa_id from bookings where tenant_id=${tenant} and id=any(${idArray(ids)})
    union select counter_coa_id from bookings where tenant_id=${tenant} and id=any(${idArray(ids)})) order by id for share`);
  await tx.execute(sql`select period from accounting_periods where tenant_id=${tenant} and period in (
    select to_char(booking_date,'YYYY-MM') from bookings where tenant_id=${tenant} and id=any(${idArray(ids)})
    union select to_char(coalesce(tax_date,booking_date),'YYYY-MM') from bookings where tenant_id=${tenant} and id=any(${idArray(ids)})) order by period for share`);
}

export function assertPostingAllowed(preview: PostingPreview, single = false) {
  if (!preview.can_post) {
    const first = preview.blocking_issues[0];
    if (single && first.code === 'entry_required')
      throw new BadRequestException({ error: 'entry_required' });
    throw new ConflictException({
      error: single ? first.code : 'posting_blocked',
      blocking_issues: preview.blocking_issues,
    });
  }
}

export async function writePosting(
  tx: DbExecutor,
  tenant: string,
  inspection: Awaited<ReturnType<typeof inspectPosting>>,
  actor: string,
  deferTaxComponents = false,
) {
  assertPostingAllowed(inspection.preview);
  const documentIds = [
    ...new Set(
      [...inspection.evidence.values()].flatMap((e) =>
        e.originals.map((d) => d.id),
      ),
    ),
  ].sort();
  await tx.execute(
    sql`select id from documents where tenant_id=${tenant} and id=any(${idArray(documentIds)}) order by id for share`,
  );
  await addOriginalEvidence(
    tx,
    tenant,
    inspection.preview.items.flatMap((item) => {
      const document_id = inspection.evidence.get(item.id)!.record_document_id;
      return document_id ? [{ booking_id: item.id, document_id }] : [];
    }),
    actor,
  );
  const updated =
    await tx.execute(sql`update bookings set status='posted',posted_at=now(),updated_at=now()
    where tenant_id=${tenant} and id=any(${idArray(inspection.preview.ids)})
      and ${workflowRecordFilter('booking', sql`bookings.id`)}
      and type='entry' and status='draft' returning id`);
  if (updated.rows.length !== inspection.preview.ids.length)
    throw new ConflictException({ error: 'posting_changed' });
  const reversals =
    await tx.execute(sql`update bookings o set status='reversed',reversed_by=r.id,updated_at=now()
    from bookings r where r.tenant_id=${tenant} and r.id=any(${idArray(inspection.preview.ids)})
    and r.reversal_of=o.id and o.tenant_id=r.tenant_id and o.status='posted' and o.reversed_by is null
    returning o.id,r.id as reversal_id`);
  await writeAudits(
    tx,
    (reversals.rows as { id: string; reversal_id: string }[]).map((row) => ({
      actor,
      action: 'booking.reverse',
      entity: 'booking',
      entityId: row.id,
      after: { status: 'reversed', reversed_by: row.reversal_id },
    })),
  );
  if (!deferTaxComponents)
    await finishPostingTaxComponents(tx, tenant, inspection, actor);
  await writeAudits(
    tx,
    inspection.preview.items.map((item) => ({
      actor,
      action: 'booking.post',
      entity: 'booking',
      entityId: item.id,
      before: { lifecycle: item.lifecycle },
      after: { status: 'posted' },
    })),
  );
}

/** Complete tax groups only after every period batch has transitioned. */
export async function finishPostingTaxComponents(
  tx: DbExecutor,
  tenant: string,
  inspection: Awaited<ReturnType<typeof inspectPosting>>,
  actor: string,
) {
  const sources =
    await tx.execute(sql`select id from bookings where tenant_id=${tenant}
    and id=any(${idArray(inspection.preview.ids)}) and tax_source_booking_id is null order by id`);
  await writeTaxComponents(
    tx,
    tenant,
    (sources.rows as Array<{ id: string }>).map((row) => row.id),
    actor,
  );
}

interface StoredCommand {
  ids: string[];
  fingerprint: string;
  posted: true;
}
async function command(
  tx: DbExecutor,
  tenant: string,
  idempotencyKey: string,
): Promise<StoredCommand | null> {
  key(idempotencyKey);
  const result =
    await tx.execute(sql`select after from audit_events where tenant_id=${tenant} and entity='booking_posting'
    and action='booking.posting.committed' and entity_id=${idempotencyKey}::uuid order by occurred_at,id limit 1`);
  return (
    (result.rows[0] as { after: StoredCommand } | undefined)?.after ?? null
  );
}
async function verifiedPostingReplay(
  tx: DbExecutor,
  tenant: string,
  ids: string[],
): Promise<PostingResult> {
  postingIds(ids);
  const result = await tx.execute(sql`select id,type,status from bookings
    where tenant_id=${tenant} and id=any(${idArray(ids)})`);
  const rows = result.rows as Array<{
    id: string;
    type: string;
    status: string;
  }>;
  if (rows.length !== ids.length)
    throw new ConflictException({ error: 'record_removed' });
  for (const id of ids) await assertWorkflowRecordActive(tx, 'booking', id);
  if (
    rows.some(
      (row) =>
        row.type !== 'entry' || !['posted', 'reversed'].includes(row.status),
    )
  )
    throw new ConflictException({ error: 'posting_changed' });
  return { ids, posted: true, replayed: true };
}

export async function postingStatus(
  tx: DbExecutor,
  tenant: string,
  idempotencyKey: string,
): Promise<PostingResult | null> {
  const found = await command(tx, tenant, idempotencyKey);
  return found ? verifiedPostingReplay(tx, tenant, found.ids) : null;
}
export async function commitPosting(
  tx: DbExecutor,
  tenant: string,
  input: PostingInput,
  _actor: string,
): Promise<PostingResult> {
  void _actor;
  postingIds(input.ids);
  key(input.idempotency_key);
  if (
    typeof input.expected_fingerprint !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.expected_fingerprint)
  )
    throw new BadRequestException({
      error: 'bad_request',
      field: 'expected_fingerprint',
    });
  await lockPosting(tx, tenant, input.ids);
  const previous = await command(tx, tenant, input.idempotency_key);
  if (previous) {
    if (
      JSON.stringify(previous.ids) !== JSON.stringify(input.ids) ||
      previous.fingerprint !== input.expected_fingerprint
    )
      throw new ConflictException({ error: 'idempotency_conflict' });
    return verifiedPostingReplay(tx, tenant, previous.ids);
  }
  throw new ConflictException({ error: 'use_period_lock' });
}
