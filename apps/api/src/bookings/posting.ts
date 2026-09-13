import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { type DbExecutor, writeAudit } from '../common/audit';
import {
  addBookingEvidence,
  inspectBookingEvidence,
  type BookingEvidenceInspection,
} from '../common/booking-evidence';
import { isTaxCategory, isValidNonTaxableCapital } from '../common/tax';
import { roundMinor, taxFromGross, taxFromNet } from '../money';
import { journalRows, type JournalRow } from './journal-read';

export interface PostingIssue {
  id: string;
  code: string;
  message: string;
}
export interface PostingPreview {
  ids: string[];
  fingerprint: string;
  can_post: boolean;
  items: JournalRow[];
  blocking_issues: PostingIssue[];
  warning_issues: PostingIssue[];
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

function taxIssues(
  row: StoredBooking,
  accounts: Account[],
  add: (code: string, message: string) => void,
) {
  const rate = Number(row.tax_rate),
    tax = Number(row.tax_amount),
    amount = Number(row.amount);
  const category = row.tax_category;
  if (!isTaxCategory(category)) {
    add('bad_tax_category', 'Die Steuerkategorie ist ungültig.');
    return;
  }
  if (
    !Number.isSafeInteger(tax) ||
    !Number.isFinite(rate) ||
    rate < 0 ||
    rate > 100
  ) {
    add('invalid_tax_amount', 'Steuerbetrag oder Steuersatz ist ungültig.');
    return;
  }
  if (category === 'non-taxable-capital') {
    const debit = accounts.find((a) => a.id === row.coa_id),
      credit = accounts.find((a) => a.id === row.counter_coa_id);
    if (
      !isValidNonTaxableCapital({
        ...row,
        tax_rate_pct: rate,
        tax_amount: tax,
        coa_framework: debit?.framework,
        coa_number: debit?.number,
        counter_coa_framework: credit?.framework,
        counter_coa_number: credit?.number,
      })
    )
      add(
        'invalid_non_taxable_capital',
        'Kapitalentstehung erfordert EUR, Steuerbetrag und Steuersatz null sowie SKR04 1298 an 2900.',
      );
    return;
  }
  if (
    category === 'payment' &&
    ['manual', 'import', 'payment'].includes(row.posting_kind) &&
    (rate !== 0 || tax !== 0)
  )
    add(
      'unexpected_tax_on_payment',
      'Eine reine Zahlung darf keine Steuer enthalten.',
    );
  const expectedRate = ['domestic-standard', 'input-standard'].includes(
    category,
  )
    ? 19
    : ['domestic-reduced', 'input-reduced'].includes(category)
      ? 7
      : category === 'domestic-zero'
        ? 0
        : null;
  if (expectedRate !== null && rate !== expectedRate)
    add(
      'tax_category_rate_mismatch',
      'Steuerkategorie und Steuersatz widersprechen sich.',
    );
  if (['manual', 'import'].includes(row.posting_kind)) {
    if (
      Number.isSafeInteger(amount) &&
      [
        'domestic-standard',
        'domestic-reduced',
        'domestic-other',
        'input-standard',
        'input-reduced',
        'input-other',
      ].includes(category)
    ) {
      const expected =
        row.posting_kind === 'import'
          ? taxFromGross(amount, rate)
          : taxFromNet(amount, rate);
      // Preserve the existing SCALE=4 calculation and accepted cent rounding.
      if (tax !== expected && tax !== roundMinor(expected, 2))
        add(
          'tax_amount_inconsistent',
          'Der Steuerbetrag entspricht nicht dem Betrag und Steuersatz.',
        );
    }
    if (
      (rate === 0 && tax !== 0) ||
      (tax !== 0 && Math.sign(tax) !== Math.sign(amount))
    )
      add(
        'tax_amount_inconsistent',
        'Steuerbetrag, Steuersatz und Buchungsrichtung widersprechen sich.',
      );
    if (
      ['domestic-zero', 'eu-supply', 'export'].includes(category) &&
      tax !== 0
    )
      add(
        'unexpected_tax_on_exempt_supply',
        'Diese Steuerkategorie erlaubt keinen Steuerbetrag.',
      );
  }
}

/** Archived invoice bytes are DB originals, not fabricated document references. */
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
    (finalized_pdf_b64 is not null and pdf_sha256 is not null and
      encode(sha256(decode(finalized_pdf_b64,'base64')),'hex')=pdf_sha256) as pdf_valid,
    (finalized_xml is null or (xml_sha256 is not null and
      encode(sha256(convert_to(finalized_xml,'UTF8')),'hex')=xml_sha256)) as xml_valid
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
    sql`select * from bookings where tenant_id=${tenant} and id=any(${idArray(ids)}) order by id`,
  );
  const rows = selected.rows as StoredBooking[];
  if (rows.length !== ids.length)
    throw new NotFoundException({ error: 'not_found' });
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
  const evidence = new Map<string, BookingEvidenceInspection>();
  const blocking_issues: PostingIssue[] = [],
    warning_issues: PostingIssue[] = [];
  for (const row of rows) {
    const add = (code: string, message: string) =>
      blocking_issues.push({ id: row.id, code, message });
    if (row.type !== 'entry') {
      add(
        'entry_required',
        'Bankbewegungen sind Quellen und dürfen nicht festgeschrieben werden.',
      );
      continue;
    }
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
    taxIssues(row, accounts, add);
    if (
      locked.has(date(row.booking_date).slice(0, 7)) ||
      locked.has(date(row.tax_date ?? row.booking_date).slice(0, 7))
    )
      add('period_locked', 'Die Buchungs- oder Steuerperiode ist gesperrt.');
    const item = items.find((item) => item.id === row.id)!;
    const check = await inspectBookingEvidence(
      tx,
      row.id,
      tenant,
      item.documents.map((d) => d.id),
    );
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
    if (row.tax_category === 'exempt-review')
      warning_issues.push({
        id: row.id,
        code: 'tax_review_required',
        message:
          'Die ungeklärte Steuerkategorie bleibt bei steuerlichen Auswertungen ein Prüfpunkt.',
      });
    if (row.currency !== 'EUR')
      warning_issues.push({
        id: row.id,
        code: 'foreign_currency_not_converted',
        message:
          'Für diese Währung entsteht keine automatische EUR-Umrechnung.',
      });
  }
  const fingerprint = digest({
    version: 'journal-posting-v1',
    tenant,
    ids,
    rows,
    accounts,
    periods: periods.rows,
    items,
    originals,
    evidence: [...evidence.entries()],
    blocking_issues,
  });
  const preview: PostingPreview = {
    ids,
    fingerprint,
    can_post: blocking_issues.length === 0,
    items,
    blocking_issues,
    warning_issues,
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
  for (const item of inspection.preview.items) {
    const proof = inspection.evidence.get(item.id)!;
    if (proof.record_document_id)
      await addBookingEvidence(
        tx,
        item.id,
        tenant,
        { kind: 'original', document_id: proof.record_document_id },
        actor,
      );
  }
  const updated =
    await tx.execute(sql`update bookings set status='posted',posted_at=now(),updated_at=now()
    where tenant_id=${tenant} and id=any(${idArray(inspection.preview.ids)}) and type='entry' and status='draft' returning id`);
  if (updated.rows.length !== inspection.preview.ids.length)
    throw new ConflictException({ error: 'posting_changed' });
  for (const item of inspection.preview.items)
    await writeAudit(tx, {
      actor,
      action: 'booking.post',
      entity: 'booking',
      entityId: item.id,
      before: { lifecycle: item.lifecycle },
      after: { status: 'posted' },
    });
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
export async function postingStatus(
  tx: DbExecutor,
  tenant: string,
  idempotencyKey: string,
): Promise<PostingResult | null> {
  const found = await command(tx, tenant, idempotencyKey);
  return found ? { ids: found.ids, posted: true, replayed: true } : null;
}
export async function commitPosting(
  tx: DbExecutor,
  tenant: string,
  input: PostingInput,
  actor: string,
): Promise<PostingResult> {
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
    return { ids: previous.ids, posted: true, replayed: true };
  }
  const inspection = await inspectPosting(tx, tenant, input.ids);
  if (inspection.preview.fingerprint !== input.expected_fingerprint)
    throw new ConflictException({
      error: 'posting_changed',
      blocking_issues: inspection.preview.blocking_issues,
    });
  assertPostingAllowed(inspection.preview);
  await writePosting(tx, tenant, inspection, actor);
  await writeAudit(tx, {
    actor,
    action: 'booking.posting.committed',
    entity: 'booking_posting',
    entityId: input.idempotency_key,
    after: {
      ids: input.ids,
      fingerprint: input.expected_fingerprint,
      posted: true,
    } satisfies StoredCommand,
  });
  return { ids: input.ids, posted: true, replayed: false };
}
