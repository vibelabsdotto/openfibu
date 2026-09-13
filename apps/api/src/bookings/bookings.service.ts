import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { writeAudit } from '../common/audit';
import {
  capitalClassificationGet,
  capitalClassificationPreview,
  capitalClassificationCreate,
  type CapitalClassificationInput,
  capitalDisplayProjection,
  validateCapitalDisplay,
  type CapitalDisplaySource,
} from './capital-classification';
import {
  addBookingEvidence,
  bookingControls,
  bookingCapturePolicy,
  addBookingCapturePolicy,
  type BookingEvidenceInput,
  type BookingCapturePolicyInput,
  type BankLifecycle,
} from '../common/booking-evidence';
import { assertPeriodOpen } from '../common/periods';
import {
  defaultCategoryByRate,
  isTaxCategory,
  isValidNonTaxableCapital,
  type TaxCategory,
} from '../common/tax';
import { tenantId } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { NumberRangesService } from '../number-ranges/number-ranges.service';
import { toEur, toMinor } from '../money';
import { BOOKING_TYPES, type CreateBookingDto } from './dto';
import { journalDetail, journalList, type JournalQuery } from './journal-read';
import {
  assertPostingAllowed,
  commitPosting,
  inspectPosting,
  lockPosting,
  postingStatus,
  writePosting,
  type PostingInput,
} from './posting';

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
}

export interface BookingShape extends BankLifecycle {
  id: string;
  type: string;
  parent_booking_id: string | null;
  booking_date: string;
  tax_date: string;
  coa_id: string | null;
  counter_coa_id: string | null;
  tax_rate: number;
  tax_amount: number;
  tax_amount_eur: string;
  amount: number;
  amount_eur: string;
  currency: string;
  contact_id: string | null;
  category_id: string | null;
  document_number: string;
  foreign_iban: string;
  notes: string;
  created_at: string;
  updated_at: string;
  /** Phase 1a: draft|posted|reversed|legacy (Festschreibestatus). */
  lifecycle: string;
  reversal_of: string | null;
  reversed_by: string | null;
  posted_at: string | null;
  /**
   * Explizite Seiten (Phase 1a, P0-03): `coa_id` führt als Soll,
   * `counter_coa_id` als Haben. Das Vorzeichen von `amount` beschreibt die
   * Richtung des Geschäftsvorfalls aus Sicht der Primärseite (Bankimport:
   * negativ = Abfluss) und dreht Soll/Haben nicht um.
   */
  debit_coa_id: string | null;
  credit_coa_id: string | null;
  /** Abgeleitet: `linked|open` (bank), `ok` (entry). */
  status: 'linked' | 'open' | 'ok';
  /** Steuerkategorie (P0-06) + Posting-Rolle für UStVA. */
  tax_category: string;
  effective_tax_category: string;
  capital_classification_id: string | null;
  posting_kind: string;
  /** Splits (Kinder) — bei Bankzeilen gemergte Entry-Daten. */
  entries: BookingShape[];
  /** Verknuepfte Belege (nur Detail-Read). */
  documents: LinkedDocument[];
}

export interface LinkedDocument {
  id: string;
  number: string;
  date: string;
  filename: string;
  info: string;
}

type LinkedDocumentRow = Omit<LinkedDocument, 'date'> & {
  date: Date | string;
};

export interface BookingRow {
  bank_lifecycle?: BankLifecycle;
  capital_display?: CapitalDisplaySource | null;
  id: string;
  type: string;
  tax_category: string | null;
  posting_kind: string | null;
  parent_booking_id: string | null;
  booking_date: Date | string;
  tax_date: Date | string | null;
  coa_id: string | null;
  counter_coa_id: string | null;
  tax_rate: string | number | null;
  tax_amount: number | string | null;
  amount: number | string;
  currency: string | null;
  contact_id: string | null;
  category_id: string | null;
  document_number: string | null;
  foreign_iban: string | null;
  notes: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  status: string;
  reversal_of: string | null;
  reversed_by: string | null;
  posted_at: Date | string | null;
  invoice_id?: string | null;
  invoice_payment_id?: string | null;
  invoice_correction_id?: string | null;
}

export interface BookingListQuery {
  type?: string;
  from?: string;
  to?: string;
  coa?: string;
  contact?: string;
  currency?: string;
  min?: string;
  max?: string;
  include_counter?: string;
  page?: string | number;
  limit?: string | number;
}

export interface SuggestShape {
  bank_id: string;
  coa_id: string | null;
  tax_rate: number;
  document_number: string;
  amount: number;
  amount_eur: string;
  /** Split-Vorlage: gesamte Aufteilung als Vorschlag, nichts gespeichert. */
  entries: Array<{
    coa_id: string | null;
    tax_rate: number;
    amount: number;
    amount_eur: string;
    document_number: string;
  }>;
}

const str = (v: string | null | undefined, fallback = ''): string =>
  v === null || v === undefined ? fallback : String(v);
const isoDate = (v: Date | string): string =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
const iso = (v: Date | string): string =>
  v instanceof Date ? v.toISOString() : String(v);
const minorOf = (v: number | string | null | undefined): number =>
  Math.trunc(Number(v ?? 0));

/** Steuerkategorie validieren oder aus Satz ableiten (P0-06). */
function validatedCategory(
  raw: unknown,
  rateStr: string,
  fallback?: string,
): TaxCategory {
  if (isTaxCategory(raw)) return raw;
  if (raw !== undefined && raw !== null && raw !== '') {
    throw new BadRequestException({ error: 'bad_tax_category' });
  }
  if (fallback !== undefined && isTaxCategory(fallback)) return fallback;
  return defaultCategoryByRate(Number(rateStr));
}

/** Manual zero-tax declarations reject contradictions rather than truncating
 * or overwriting supplied tax. Invoice-engine payment metadata is separate. */
async function assertManualTaxCategory(
  tx: RawDb,
  value: {
    type: string;
    currency: string;
    tax_category: string;
    tax_rate: number;
    tax_amount: number;
    coa_id: string | null;
    counter_coa_id: string | null;
  },
  raw: { tax_amount?: number; tax_amount_eur?: string | number } = {},
): Promise<void> {
  const capital = value.tax_category === 'non-taxable-capital';
  if (!capital && value.tax_category !== 'payment') return;
  const error = capital
    ? 'invalid_non_taxable_capital'
    : 'unexpected_tax_on_payment';
  if (
    value.tax_rate !== 0 ||
    value.tax_amount !== 0 ||
    (raw.tax_amount !== undefined && raw.tax_amount !== 0) ||
    (raw.tax_amount_eur !== undefined &&
      (toMinor(raw.tax_amount_eur) !== 0 ||
        /[1-9]/.test(String(raw.tax_amount_eur))))
  )
    throw new BadRequestException({ error });
  if (!capital) return;
  await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
  const accounts =
    await tx.execute(sql`select id,framework,number from chart_of_accounts
    where tenant_id=${tenantId()} and id in (${value.coa_id},${value.counter_coa_id}) for share`);
  const rows = accounts.rows as Array<{
    id: string;
    framework: string;
    number: string;
  }>;
  const debit = rows.find((row) => row.id === value.coa_id);
  const credit = rows.find((row) => row.id === value.counter_coa_id);
  if (
    !isValidNonTaxableCapital({
      ...value,
      tax_rate_pct: value.tax_rate,
      coa_framework: debit?.framework,
      coa_number: debit?.number,
      counter_coa_framework: credit?.framework,
      counter_coa_number: credit?.number,
    })
  )
    throw new BadRequestException({ error });
}

function assertType(type: string): void {
  if (!(BOOKING_TYPES as readonly string[]).includes(type)) {
    throw new BadRequestException({ error: 'bad_request' });
  }
}

/** Pflicht-Betrag: `amount_eur` gewinnt, sonst `amount` (Minor). */
function parseAmount(dto: {
  amount_eur?: string | number;
  amount?: number;
}): number {
  if (dto.amount_eur !== undefined) {
    try {
      return toMinor(dto.amount_eur);
    } catch {
      throw new BadRequestException({ error: 'bad_request' });
    }
  }
  if (dto.amount !== undefined) {
    const n = Math.trunc(Number(dto.amount));
    if (!Number.isSafeInteger(n)) {
      throw new BadRequestException({ error: 'bad_request' });
    }
    return n;
  }
  throw new BadRequestException({ error: 'bad_request' });
}

function parseOptionalAmount(dto: {
  amount_eur?: string | number;
  tax_amount_eur?: string | number;
  amount?: number;
  tax_amount?: number;
}): number | undefined {
  const eur = dto.amount_eur ?? dto.tax_amount_eur;
  const minor = dto.amount ?? dto.tax_amount;
  if (eur === undefined && minor === undefined) {
    return undefined;
  }
  return parseAmount({ amount_eur: eur, amount: minor });
}

function parseRate(v: string | number | undefined, fallback: number): number {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n))
    throw new BadRequestException({ error: 'bad_request' });
  return n;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Journal-Invariante für festgeschriebene Sätze (Phase 1a, P0-03):
 * zwei gesetzte, verschiedene Konten und Betrag ≠ 0. Gilt zusätzlich als
 * DB-CHECK, damit auch direkte SQL-Schreiber (invoices/import) sie einhalten.
 */
function assertPostable(
  coaId: string | null | undefined,
  counterCoaId: string | null | undefined,
  amount: number,
): void {
  if (!coaId || !counterCoaId) {
    throw new BadRequestException({ error: 'accounts_required' });
  }
  if (coaId === counterCoaId) {
    throw new BadRequestException({ error: 'same_account' });
  }
  if (amount === 0) {
    throw new BadRequestException({ error: 'zero_amount' });
  }
}

function assertCreatableStatus(status: string | undefined): 'draft' | 'posted' {
  const s = status ?? 'posted';
  if (s !== 'draft' && s !== 'posted') {
    throw new BadRequestException({ error: 'bad_request' });
  }
  return s;
}

function mapBase(
  r: BookingRow,
): Omit<BookingShape, 'status' | 'entries' | 'documents'> {
  const amount = minorOf(r.amount);
  const taxAmount = minorOf(r.tax_amount);
  const bookingDate = isoDate(r.booking_date);
  const coaId = r.coa_id === null ? null : String(r.coa_id);
  const counterCoaId =
    r.counter_coa_id === null ? null : String(r.counter_coa_id);
  return {
    id: String(r.id),
    type: str(r.type),
    parent_booking_id:
      r.parent_booking_id === null ? null : String(r.parent_booking_id),
    booking_date: bookingDate,
    tax_date: r.tax_date === null ? bookingDate : isoDate(r.tax_date),
    coa_id: coaId,
    counter_coa_id: counterCoaId,
    tax_rate: Number(r.tax_rate ?? 0),
    tax_amount: taxAmount,
    tax_amount_eur: toEur(taxAmount),
    amount,
    amount_eur: toEur(amount),
    currency: str(r.currency, 'EUR'),
    tax_category: str(r.tax_category, 'domestic-standard'),
    effective_tax_category: r.capital_display?.valid
      ? 'non-taxable-capital'
      : str(r.tax_category, 'domestic-standard'),
    capital_classification_id: r.capital_display?.valid
      ? r.capital_display.id
      : null,
    posting_kind: str(r.posting_kind, 'manual'),
    contact_id: r.contact_id === null ? null : String(r.contact_id),
    category_id: r.category_id === null ? null : String(r.category_id),
    document_number: str(r.document_number),
    foreign_iban: str(r.foreign_iban),
    notes: str(r.notes),
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
    lifecycle: str(r.status, 'legacy'),
    allocation_status:
      r.type === 'bank'
        ? (r.bank_lifecycle?.allocation_status ?? 'unassigned')
        : null,
    journal_status:
      r.type === 'bank'
        ? (r.bank_lifecycle?.journal_status ?? 'unposted')
        : null,
    reversal_of:
      r.reversal_of === null || r.reversal_of === undefined
        ? null
        : String(r.reversal_of),
    reversed_by:
      r.reversed_by === null || r.reversed_by === undefined
        ? null
        : String(r.reversed_by),
    posted_at:
      r.posted_at === null || r.posted_at === undefined
        ? null
        : iso(r.posted_at),
    debit_coa_id: coaId,
    credit_coa_id: counterCoaId,
  };
}

function withChildren(
  base: Omit<BookingShape, 'status' | 'entries' | 'documents'>,
  children: BookingRow[],
  documents: LinkedDocument[] = [],
): BookingShape {
  const entries = children.map((c) => ({
    ...mapBase(c),
    status: 'ok' as const,
    entries: [],
    documents: [] as LinkedDocument[],
  }));
  // Compatibility status reports allocation only, never actual journal posting.
  const fullyAllocated = base.allocation_status === 'complete';
  return {
    ...base,
    status: base.type === 'bank' ? (fullyAllocated ? 'linked' : 'open') : 'ok',
    entries,
    documents,
  };
}

/**
 * Buchungen (CONTRACT §2/`bookings`, §4 `/v1/bookings`).
 * Liste merged Kind-Daten auf Bankzeilen, Status abgeleitet,
 * Doppik-Filter default an. Splits via `parent_booking_id`.
 * Bank/Entry-Auto-Verknuepfung nur bei positiver gemeinsamer IBAN oder Kontakt-ID,
 * kompatiblen übrigen Referenzen und genau einem gleichwährungs-/betragsgleichen Entwurf.
 * Fehler rollen die gesamte Erstellung zurück.
 *
 * Phase 1a (P0-03/P0-04): Jede Zeile ist ein Buchungssatz mit zwei Seiten
 * (coa=Soll, counter=Haben). `posted`/`reversed`/`legacy` sind
 * unveränderbar — nur `draft` darf geändert/gelöscht werden. Storno nur
 * per Gegenbuchung (`reverse`). Alle Mehrschritt-Schreibzugriffe laufen in
 * EINER Transaktion (P1-01) und schreiben Audit-Ereignisse (P0-04).
 * Auch `parent_booking_id` ist nach Festschreibung unveränderbar.
 * DB-Trigger in 0013 schützen die Zeilen und schreiben vollständige Historie.
 */
@Injectable()
export class BookingsService {
  constructor(private readonly databaseService: DatabaseService) {}

  private get db(): RawDb {
    return this.databaseService.db;
  }

  journal(query: JournalQuery) {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      return journalList(tx, tenantId(), query);
    });
  }

  journalDetail(id: string) {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      return journalDetail(tx, tenantId(), id);
    });
  }

  postingPreview(ids: string[]) {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      return (await inspectPosting(tx, tenantId(), ids)).preview;
    });
  }

  posting(input: PostingInput, actor: string) {
    return this.databaseService.transaction(
      (tx) => commitPosting(tx, tenantId(), input, actor),
      { actor },
    );
  }

  postingStatus(key: string) {
    return postingStatus(this.db, tenantId(), key);
  }

  async list(query: BookingListQuery): Promise<BookingShape[]> {
    const { type, from, to, coa, contact, currency, min, max } = query;
    const tid = tenantId();
    const conditions: SQL[] = [sql`bookings.tenant_id = ${tid}`];
    if (type !== undefined && type !== '') {
      assertType(type);
      conditions.push(sql`bookings.type = ${type}`);
    }
    if (from) conditions.push(sql`bookings.booking_date >= ${from}`);
    if (to) conditions.push(sql`bookings.booking_date <= ${to}`);
    if (coa) {
      conditions.push(
        sql`(bookings.coa_id = ${coa} or bookings.counter_coa_id = ${coa})`,
      );
    }
    if (contact) conditions.push(sql`bookings.contact_id = ${contact}`);
    if (currency) conditions.push(sql`bookings.currency = ${currency}`);
    if (min !== undefined && min !== '') {
      conditions.push(
        sql`bookings.amount >= ${parseAmount({ amount_eur: min })}`,
      );
    }
    if (max !== undefined && max !== '') {
      conditions.push(
        sql`bookings.amount <= ${parseAmount({ amount_eur: max })}`,
      );
    }
    if (query.include_counter !== 'true') {
      // Doppik-Filter: reine Gegenbuchungen auf Bankkonten ausblenden.
      conditions.push(sql`not (bookings.type = 'entry' and bookings.coa_id in (
        select coa.id from chart_of_accounts coa where coa.tenant_id = ${tid} and coa.number in (
          select ba.skr_account from bank_accounts ba where ba.tenant_id = ${tid} and ba.skr_account <> '')))`);
    }
    const where =
      conditions.length > 0
        ? sql`where ${sql.join(conditions, sql` and `)}`
        : sql``;
    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 50) || 50));
    const page = Math.max(1, Number(query.page ?? 1) || 1);
    const offset = (page - 1) * limit;
    const result = await this.db.execute(
      sql`select bookings.*, booking_bank_lifecycle(bookings) as bank_lifecycle, ${capitalDisplayProjection} from bookings ${where} order by booking_date desc, created_at desc limit ${limit} offset ${offset}`,
    );
    const rows = result.rows as BookingRow[];
    if (rows.length === 0) return [];
    const ids = rows.map((r) => String(r.id));
    const childRes = await this.db.execute(
      sql`select bookings.*, booking_bank_lifecycle(bookings) as bank_lifecycle, ${capitalDisplayProjection} from bookings where parent_booking_id IN (${sql.join(
        ids.map((v) => sql`${v}::uuid`),
        sql`, `,
      )}) and tenant_id = ${tid} order by created_at asc`,
    );
    await validateCapitalDisplay(
      [...rows, ...(childRes.rows as BookingRow[])],
      tid,
    );
    const byParent = new Map<string, BookingRow[]>();
    for (const c of childRes.rows as BookingRow[]) {
      const key = String(c.parent_booking_id);
      const group = byParent.get(key) ?? [];
      group.push(c);
      byParent.set(key, group);
    }
    return rows.map((r) =>
      withChildren(mapBase(r), byParent.get(String(r.id)) ?? []),
    );
  }

  async get(id: string): Promise<BookingShape> {
    return this.detail(id);
  }

  capitalClassification(id: string) {
    return capitalClassificationGet(this.db, id, tenantId());
  }

  capitalClassificationPreview(id: string) {
    return this.databaseService.transaction((tx) =>
      capitalClassificationPreview(tx, id, tenantId()),
    );
  }

  classifyCapital(
    id: string,
    input: CapitalClassificationInput,
    actor: string,
  ) {
    if (input.reason.trim().length < 10)
      throw new BadRequestException({ error: 'bad_request' });
    return this.databaseService.transaction(
      (tx) => capitalClassificationCreate(tx, id, tenantId(), input, actor),
      { actor, reason: input.reason },
    );
  }

  async evidenceReviews(id: string) {
    if (!(await this.fetchHeader(id)))
      throw new NotFoundException({ error: 'not_found' });
    const result = await this.db.execute(
      sql`select id,tenant_id,booking_id,kind,document_id,document_sha256,document_bytes,booking_snapshot,reason,no_input_vat,reviewed_by,reviewed_at from booking_evidence where tenant_id=${tenantId()} and booking_id=${id} order by reviewed_at,id`,
    );
    return result.rows;
  }

  async evidence(id: string, input: BookingEvidenceInput, actor: string) {
    return this.databaseService.transaction(
      (tx) => addBookingEvidence(tx, id, tenantId(), input, actor),
      { actor, reason: input.reason },
    );
  }

  async capturePolicy() {
    return bookingCapturePolicy(this.db, tenantId());
  }

  async createCapturePolicy(input: BookingCapturePolicyInput) {
    return this.databaseService.transaction((tx) =>
      addBookingCapturePolicy(tx, tenantId(), input),
    );
  }

  async controls(from?: string, to?: string) {
    for (const date of [from, to]) {
      if (
        date &&
        (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          !Number.isFinite(Date.parse(date)) ||
          new Date(date).toISOString().slice(0, 10) !== date)
      )
        throw new BadRequestException({ error: 'bad_request' });
    }
    if (from && to && from > to)
      throw new BadRequestException({ error: 'bad_request' });
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      const result = await bookingControls(tx, tenantId());
      if (!from && !to) return result;
      result.items = result.items.filter(
        (item) =>
          (!from || item.business_date >= from) &&
          (!to || item.business_date <= to),
      );
      result.total = result.items.length;
      const ids = new Set(result.items.map((item) => item.booking_id));
      result.blocking_issues = result.blocking_issues
        .map((issue) => ({
          ...issue,
          ids: issue.ids.filter((id) => ids.has(id)),
        }))
        .filter((issue) => issue.ids.length);
      result.warning_issues = result.warning_issues
        .map((issue) => ({
          ...issue,
          ids: issue.ids.filter((id) => ids.has(id)),
        }))
        .filter((issue) => issue.ids.length);
      return result;
    });
  }

  async create(dto: CreateBookingDto, actor: string): Promise<BookingShape> {
    assertType(dto.type);
    const amount = parseAmount(dto);
    const lifecycle = assertCreatableStatus(dto.status);
    const coaId = dto.coa_id ?? null;
    const counterCoaId = dto.counter_coa_id ?? null;
    if (lifecycle === 'posted') {
      assertPostable(coaId, counterCoaId, amount);
    }
    const id = randomUUID();
    const taxRate = String(parseRate(dto.tax_rate, 0));
    const taxCategory = validatedCategory(dto.tax_category, taxRate);
    const taxAmount =
      parseOptionalAmount({
        tax_amount_eur: dto.tax_amount_eur,
        tax_amount: dto.tax_amount,
      }) ?? 0;
    await this.databaseService.transaction(
      async (tx) => {
        await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
        await assertManualTaxCategory(
          tx,
          {
            type: dto.type,
            currency: dto.currency ?? 'EUR',
            tax_category: taxCategory,
            tax_rate: Number(taxRate),
            tax_amount: taxAmount,
            coa_id: coaId,
            counter_coa_id: counterCoaId,
          },
          dto,
        );
        if (lifecycle === 'posted')
          await assertPeriodOpen(tx, dto.booking_date);
        if (dto.parent_booking_id) {
          const parent = await tx.execute(
            sql`select id from bookings where id = ${dto.parent_booking_id} and tenant_id = ${tenantId()}`,
          );
          if (parent.rows.length === 0) {
            throw new NotFoundException({ error: 'not_found' });
          }
        }
        await tx.execute(
          sql`insert into bookings (id, tenant_id, type, parent_booking_id, booking_date, tax_date,
            coa_id, counter_coa_id, tax_rate, tax_amount, amount, currency,
            tax_category, posting_kind,
            contact_id, category_id, document_number, foreign_iban, notes, status, posted_at)
          values (${id}, ${tenantId()}, ${dto.type}, ${dto.parent_booking_id ?? null}, ${dto.booking_date},
            ${dto.tax_date ?? null}, ${coaId}, ${counterCoaId},
            ${taxRate}, ${taxAmount},
            ${amount}, ${dto.currency ?? 'EUR'},
            ${taxCategory}, 'manual',
            ${dto.contact_id ?? null},
            ${dto.category_id ?? null}, ${dto.document_number ?? ''},
            ${dto.foreign_iban ?? ''}, ${dto.notes ?? ''},
            'draft', null)`,
        );
        if (dto.document_id) {
          const original = await tx.execute(
            sql`select id from documents where tenant_id=${tenantId()} and id=${dto.document_id} for share`,
          );
          if (!original.rows.length)
            throw new NotFoundException({ error: 'not_found' });
          await tx.execute(
            sql`insert into booking_documents(tenant_id,booking_id,document_id) values(${tenantId()},${id},${dto.document_id})`,
          );
        }
        await writeAudit(tx, {
          actor,
          action: 'booking.create',
          entity: 'booking',
          entityId: id,
          after: { id, type: dto.type, status: 'draft', amount },
        });
        if (lifecycle === 'posted') {
          await lockPosting(tx, tenantId(), [id]);
          const inspection = await inspectPosting(tx, tenantId(), [id]);
          assertPostingAllowed(inspection.preview, true);
          await writePosting(tx, tenantId(), inspection, actor);
        }
        if (!dto.parent_booking_id && lifecycle === 'draft') {
          await this.autoLink(
            tx,
            id,
            dto.type,
            amount,
            dto.booking_date,
            dto.currency ?? 'EUR',
            dto.foreign_iban ?? '',
            dto.contact_id ?? null,
          );
        }
      },
      { actor },
    );
    return this.detail(id);
  }

  async update(
    id: string,
    dto: import('./dto').UpdateBookingDto,
    actor: string,
  ): Promise<BookingShape> {
    await this.databaseService.transaction(
      async (tx) => {
        const header = await this.fetchHeader(id, tx, true);
        if (!header) throw new NotFoundException({ error: 'not_found' });
        if (header.status !== 'draft') {
          throw new ConflictException({ error: 'not_draft' });
        }
        const current = mapBase(header);
        if (dto.type !== undefined) assertType(dto.type);
        if (
          dto.status !== undefined &&
          dto.status !== 'draft' &&
          dto.status !== 'posted'
        ) {
          throw new BadRequestException({ error: 'bad_request' });
        }
        const amount = parseOptionalAmount(dto) ?? current.amount;
        const coaId = dto.coa_id === undefined ? current.coa_id : dto.coa_id;
        const counterCoaId =
          dto.counter_coa_id === undefined
            ? current.counter_coa_id
            : dto.counter_coa_id;
        const targetStatus = dto.status ?? 'draft';
        if (targetStatus === 'posted') {
          assertPostable(coaId, counterCoaId, amount);
        }
        const bookingDate = dto.booking_date ?? current.booking_date;
        const taxRate =
          dto.tax_rate === undefined
            ? String(current.tax_rate)
            : String(parseRate(dto.tax_rate, 0));
        const taxAmount =
          parseOptionalAmount({
            tax_amount_eur: dto.tax_amount_eur,
            tax_amount: dto.tax_amount,
          }) ?? current.tax_amount;
        const taxCategory = validatedCategory(
          dto.tax_category,
          taxRate,
          current.tax_category,
        );
        await assertManualTaxCategory(
          tx,
          {
            type: dto.type ?? current.type,
            currency: dto.currency ?? current.currency,
            tax_category: taxCategory,
            tax_rate: Number(taxRate),
            tax_amount: taxAmount,
            coa_id: coaId,
            counter_coa_id: counterCoaId,
          },
          dto,
        );
        if (targetStatus === 'posted') {
          await assertPeriodOpen(tx, bookingDate);
        }
        const updated = await tx.execute(
          sql`update bookings set type = ${dto.type ?? current.type},
          booking_date = ${bookingDate},
          tax_date = ${dto.tax_date === undefined ? header.tax_date : dto.tax_date},
          coa_id = ${coaId},
          counter_coa_id = ${counterCoaId},
          tax_rate = ${taxRate},
          tax_amount = ${taxAmount},
          tax_category = ${taxCategory},
          amount = ${amount}, currency = ${dto.currency ?? current.currency},
          contact_id = ${dto.contact_id === undefined ? current.contact_id : dto.contact_id},
          category_id = ${dto.category_id === undefined ? current.category_id : dto.category_id},
          document_number = ${dto.document_number ?? current.document_number},
          foreign_iban = ${dto.foreign_iban ?? current.foreign_iban},
          notes = ${dto.notes ?? current.notes},
          status = 'draft', posted_at = null,
          updated_at = now() where id = ${id} and tenant_id = ${tenantId()} returning *`,
        );
        await writeAudit(tx, {
          actor,
          action: 'booking.update',
          entity: 'booking',
          entityId: id,
          before: header,
          after: updated.rows[0],
        });
        if (targetStatus === 'posted') {
          await lockPosting(tx, tenantId(), [id]);
          const inspection = await inspectPosting(tx, tenantId(), [id]);
          assertPostingAllowed(inspection.preview, true);
          await writePosting(tx, tenantId(), inspection, actor);
        }
      },
      { actor },
    );
    return this.detail(id);
  }

  /** Entwurf festschreiben (draft → posted, validiert, Periode offen). */
  async post(id: string, actor: string): Promise<BookingShape> {
    await this.databaseService.transaction(
      async (tx) => {
        await lockPosting(tx, tenantId(), [id]);
        const inspection = await inspectPosting(tx, tenantId(), [id]);
        assertPostingAllowed(inspection.preview, true);
        await writePosting(tx, tenantId(), inspection, actor);
      },
      { actor },
    );
    return this.detail(id);
  }

  async remove(id: string, actor: string): Promise<{ ok: true }> {
    await this.databaseService.transaction(
      async (tx) => {
        const header = await this.fetchHeader(id, tx, true);
        if (!header) throw new NotFoundException({ error: 'not_found' });
        if (header.status !== 'draft') {
          throw new ConflictException({ error: 'not_draft_use_reverse' });
        }
        const current = mapBase(header);
        await tx.execute(
          sql`delete from booking_documents where booking_id = ${id} and tenant_id = ${tenantId()}`,
        );
        // Kinder kaskadieren per FK (parent_booking_id ON DELETE CASCADE).
        await tx.execute(
          sql`delete from bookings where id = ${id} and tenant_id = ${tenantId()}`,
        );
        await writeAudit(tx, {
          actor,
          action: 'booking.remove',
          entity: 'booking',
          entityId: id,
          before: current,
        });
      },
      { actor },
    );
    return { ok: true };
  }

  /**
   * Storno per Generalumkehr (P0-04): nur `posted`, nur bei offener
   * Storno-Periode. Erzeugt eine verknüpfte Gegenbuchung (Betrag negiert)
   * mit heutigem Buchungs- und Steuerdatum; Gegenbuchungen der Kinder
   * hängen am Storno-Kopf. Ursprünge und ihre Beleglinks bleiben erhalten.
   */
  async reverse(id: string, actor: string, reason = ''): Promise<BookingShape> {
    const day = todayIso();
    const newHeaderId = await this.databaseService.transaction(
      async (tx) => {
        const header = await this.fetchHeader(id, tx, true);
        if (!header) throw new NotFoundException({ error: 'not_found' });
        if (header.status !== 'posted') {
          throw new ConflictException({ error: 'not_posted' });
        }
        await assertPeriodOpen(tx, day);
        const current = mapBase(header);
        const childRes = await tx.execute(
          sql`select bookings.*, ${capitalDisplayProjection} from bookings where parent_booking_id = ${id} and tenant_id = ${tenantId()} order by created_at asc for update`,
        );
        const children = childRes.rows as BookingRow[];
        // Invoice components and applied bank receipts must use their subledger
        // correction/refund workflow, never detach a generic negative pair.
        const sources = [header, ...children];
        if (sources.some((source) => source.capital_display))
          throw new ConflictException({
            error: 'capital_classification_reverse_unsupported',
          });
        const applied = await tx.execute(sql`select 1 from invoice_payments
          where tenant_id = ${tenantId()} and booking_id in (${sql.join(
            sources.map((source) => sql`${source.id}::uuid`),
            sql`, `,
          )}) limit 1`);
        if (
          applied.rows.length ||
          sources.some(
            (source) =>
              source.invoice_id ||
              source.invoice_payment_id ||
              source.invoice_correction_id ||
              source.posting_kind?.startsWith('invoice-'),
          )
        ) {
          throw new ConflictException({ error: 'use_invoice_correction' });
        }
        for (const child of children) {
          if ((child.status ?? 'legacy') !== 'posted') {
            throw new ConflictException({ error: 'child_not_posted' });
          }
        }
        const reverseOne = async (
          source: Omit<BookingShape, 'status' | 'entries' | 'documents'>,
          newParentId: string | null,
        ): Promise<string> => {
          const revId = randomUUID();
          await tx.execute(
            sql`insert into bookings (id, tenant_id, type, parent_booking_id, booking_date, tax_date,
              coa_id, counter_coa_id, tax_rate, tax_amount, amount, currency,
              tax_category, posting_kind,
              contact_id, category_id, document_number, foreign_iban, notes,
              status, posted_at, reversal_of)
            values (${revId}, ${tenantId()}, ${source.type}, ${newParentId}, ${day},
              ${day}, ${source.coa_id}, ${source.counter_coa_id},
              ${String(source.tax_rate)}, ${-source.tax_amount}, ${-source.amount},
              ${source.currency}, ${source.tax_category}, ${source.posting_kind},
              ${source.contact_id}, ${source.category_id},
              ${source.document_number}, ${source.foreign_iban},
              ${source.notes === '' ? 'Storno' : `Storno: ${source.notes}`},
              'posted', now(), ${source.id})`,
          );
          await tx.execute(
            sql`update bookings set status = 'reversed', reversed_by = ${revId}, updated_at = now() where id = ${source.id} and tenant_id = ${tenantId()}`,
          );
          await writeAudit(tx, {
            actor,
            action: 'booking.reverse',
            entity: 'booking',
            entityId: source.id,
            reason,
            before: source,
            after: { reversed_by: revId },
          });
          await tx.execute(
            sql`insert into booking_documents (booking_id, document_id, tenant_id)
            select ${revId}, document_id, tenant_id from booking_documents
            where booking_id = ${source.id} and tenant_id = ${tenantId()}`,
          );
          return revId;
        };
        const createdHeaderId = await reverseOne(current, null);
        for (const child of children) {
          await reverseOne(mapBase(child), createdHeaderId);
        }
        return createdHeaderId;
      },
      { actor, reason },
    );
    return this.detail(newHeaderId);
  }

  /** Split-Kind anlegen (erbt Datum vom Bank-Kopf, wenn keins mitkommt). */
  async addEntry(
    parentId: string,
    dto: import('./dto').CreateBookingEntryDto,
    actor: string,
  ): Promise<BookingShape> {
    const parent = await this.fetchHeader(parentId);
    if (!parent) throw new NotFoundException({ error: 'not_found' });
    return this.create(
      {
        ...dto,
        type: 'entry',
        parent_booking_id: parentId,
        booking_date: dto.booking_date ?? isoDate(parent.booking_date),
      },
      actor,
    );
  }

  /**
   * Kontierungsvorschlag aus der Historie (read-only, CONTRACT §2):
   * SKR + Steuer der letzten passenden Buchung desselben Empfaengers
   * (IBAN-, sonst Kontakt-, sonst letzte Entry-Historie), naechste
   * Belegnr. aus dem Kreis `receipt`, Split-Vorlage als Gesamtbild.
   */
  async suggest(bankId: string): Promise<SuggestShape> {
    const bank = await this.fetchHeader(bankId);
    if (!bank) throw new NotFoundException({ error: 'not_found' });
    if (bank.type !== 'bank') {
      throw new BadRequestException({ error: 'bad_request' });
    }
    const iban = str(bank.foreign_iban);
    const contactId = bank.contact_id === null ? null : String(bank.contact_id);
    let history: BookingRow | null = null;
    if (iban !== '') {
      const res = await this.db.execute(
        sql`select * from bookings where type = 'entry' and tenant_id = ${tenantId()} and foreign_iban = ${iban} order by booking_date desc, created_at desc limit 1`,
      );
      history = (res.rows as BookingRow[])[0] ?? null;
    }
    if (!history && contactId !== null) {
      const res = await this.db.execute(
        sql`select * from bookings where type = 'entry' and tenant_id = ${tenantId()} and contact_id = ${contactId} order by booking_date desc, created_at desc limit 1`,
      );
      history = (res.rows as BookingRow[])[0] ?? null;
    }
    if (!history) {
      const res = await this.db.execute(
        sql`select * from bookings where type = 'entry' and tenant_id = ${tenantId()} order by booking_date desc, created_at desc limit 1`,
      );
      history = (res.rows as BookingRow[])[0] ?? null;
    }
    let receiptNumber = '';
    try {
      receiptNumber = (
        await new NumberRangesService(this.databaseService).peek('receipt')
      ).next;
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
    }
    const amount = minorOf(bank.amount);
    const fallback: SuggestShape = {
      bank_id: bankId,
      coa_id: null,
      tax_rate: 0,
      document_number: '',
      amount,
      amount_eur: toEur(amount),
      entries: [],
    };
    if (!history) {
      fallback.document_number = receiptNumber;
      return fallback;
    }
    const proposal: SuggestShape = {
      bank_id: bankId,
      coa_id: history.coa_id === null ? null : String(history.coa_id),
      tax_rate: Number(history.tax_rate ?? 0),
      document_number: receiptNumber || str(history.document_number),
      amount,
      amount_eur: toEur(amount),
      entries: [],
    };
    if (history.parent_booking_id !== null) {
      const sibRes = await this.db.execute(
        sql`select * from bookings where parent_booking_id = ${String(history.parent_booking_id)} and tenant_id = ${tenantId()} order by created_at asc`,
      );
      proposal.entries = (sibRes.rows as BookingRow[]).map((s) => {
        const a = minorOf(s.amount);
        return {
          coa_id: s.coa_id === null ? null : String(s.coa_id),
          tax_rate: Number(s.tax_rate ?? 0),
          amount: a,
          amount_eur: toEur(a),
          document_number: str(s.document_number),
        };
      });
    }
    return proposal;
  }

  async linkDocument(
    bookingId: string,
    documentId: string,
  ): Promise<{ ok: true }> {
    return this.databaseService.transaction(async (tx) => {
      const booking = await this.fetchHeader(bookingId, tx, true);
      if (!booking) throw new NotFoundException({ error: 'not_found' });
      const docRes = await tx.execute(
        sql`select id from documents where id = ${documentId} and tenant_id = ${tenantId()}`,
      );
      if (docRes.rows.length === 0) {
        throw new NotFoundException({ error: 'not_found' });
      }
      const dup = await tx.execute(
        sql`select 1 from booking_documents where booking_id = ${bookingId} and document_id = ${documentId} and tenant_id = ${tenantId()} limit 1`,
      );
      if (dup.rows.length > 0) {
        throw new ConflictException({ error: 'conflict' });
      }
      await tx.execute(
        sql`insert into booking_documents (booking_id, document_id, tenant_id) values (${bookingId}, ${documentId}, ${tenantId()})`,
      );
      return { ok: true as const };
    });
  }

  async unlinkDocument(
    bookingId: string,
    documentId: string,
  ): Promise<{ ok: true }> {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      const existing = await tx.execute(
        sql`select 1 from booking_documents where booking_id = ${bookingId} and document_id = ${documentId} and tenant_id = ${tenantId()} limit 1`,
      );
      if (existing.rows.length === 0) {
        throw new NotFoundException({ error: 'not_found' });
      }
      await tx.execute(
        sql`delete from booking_documents where booking_id = ${bookingId} and document_id = ${documentId} and tenant_id = ${tenantId()}`,
      );
      return { ok: true as const };
    });
  }

  // -- internals ----------------------------------------------------------

  private async fetchHeader(
    id: string,
    exec: RawDb = this.db,
    lock = false,
  ): Promise<BookingRow | null> {
    // Every row-locking caller uses the same order as posting and DB guards.
    if (lock)
      await exec.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
    const result = await exec.execute(
      sql`select bookings.*, booking_bank_lifecycle(bookings) as bank_lifecycle, ${capitalDisplayProjection} from bookings where id = ${id} and tenant_id = ${tenantId()} ${lock ? sql`for update` : sql``}`,
    );
    return (result.rows as BookingRow[])[0] ?? null;
  }

  private async detail(id: string): Promise<BookingShape> {
    const header = await this.fetchHeader(id);
    if (!header) throw new NotFoundException({ error: 'not_found' });
    const childRes = await this.db.execute(
      sql`select bookings.*, booking_bank_lifecycle(bookings) as bank_lifecycle, ${capitalDisplayProjection} from bookings where parent_booking_id = ${id} and tenant_id = ${tenantId()} order by created_at asc`,
    );
    const docRes = await this.db.execute(
      sql`select d.id, d.number, d.date, d.filename, d.info from documents d
        join booking_documents bd on bd.document_id = d.id and bd.tenant_id = ${tenantId()}
        where bd.booking_id = ${id} and d.tenant_id = ${tenantId()} order by d.date desc`,
    );
    const documents = (docRes.rows as LinkedDocumentRow[]).map((d) => ({
      id: String(d.id),
      number: str(d.number),
      date: isoDate(d.date),
      filename: str(d.filename),
      info: str(d.info),
    }));
    await validateCapitalDisplay(
      [header, ...(childRes.rows as BookingRow[])],
      tenantId(),
    );
    return withChildren(
      mapBase(header),
      childRes.rows as BookingRow[],
      documents,
    );
  }

  /** Only an unambiguous mutable pair is linked, inside creation's transaction. */
  private async autoLink(
    tx: RawDb,
    id: string,
    type: string,
    amount: number,
    date: string,
    currency: string,
    iban: string,
    contact: string | null,
  ): Promise<void> {
    const candidates = await tx.execute(sql`select id from bookings b
      where b.type = ${type === 'entry' ? 'bank' : 'entry'}
        and b.tenant_id = ${tenantId()} and b.status = 'draft'
        and b.invoice_id is null and b.invoice_payment_id is null and b.invoice_correction_id is null
        and b.posting_kind not like 'invoice-%'
        and b.parent_booking_id is null and b.amount = ${amount} and b.amount <> 0 and b.currency = ${currency}
        and ((btrim(${iban}) <> '' and b.foreign_iban = ${iban}) or (${contact}::uuid is not null and b.contact_id = ${contact}::uuid))
        and (${iban} = '' or b.foreign_iban = '' or b.foreign_iban = ${iban})
        and (${contact}::uuid is null or b.contact_id is null or b.contact_id = ${contact}::uuid)
        and b.booking_date between (${date}::date - interval '3 days') and (${date}::date + interval '3 days')
        and not exists (select 1 from bookings c where c.tenant_id = b.tenant_id and c.parent_booking_id = b.id)
        and not exists (select 1 from invoice_payments p where p.tenant_id = b.tenant_id and p.booking_id = b.id)
      order by b.id limit 2 for update`);
    if (candidates.rows.length !== 1) return;
    const candidate = (candidates.rows[0] as { id: string }).id;
    await tx.execute(sql`update bookings set parent_booking_id = ${type === 'entry' ? candidate : id}, updated_at = now()
      where id = ${type === 'entry' ? id : candidate} and tenant_id = ${tenantId()} and status = 'draft'`);
  }
}
