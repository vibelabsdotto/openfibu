import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { toEur, toMinor } from '../money';
import { BOOKING_TYPES, type CreateBookingDto } from './dto';

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
}

export interface BookingShape {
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
  /** Abgeleitet: `linked|open` (bank), `ok` (entry). */
  status: 'linked' | 'open' | 'ok';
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

export interface BookingRow {
  id: string;
  type: string;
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

const str = (v: unknown, fallback = ''): string =>
  v === null || v === undefined ? fallback : String(v);
const isoDate = (v: Date | string): string =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
const iso = (v: Date | string): string =>
  v instanceof Date ? v.toISOString() : String(v);
const minorOf = (v: number | string | null | undefined): number =>
  Math.trunc(Number(v ?? 0));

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
      return toMinor(dto.amount_eur as string | number);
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
  if (!Number.isFinite(n)) throw new BadRequestException({ error: 'bad_request' });
  return n;
}

function mapBase(r: BookingRow): Omit<BookingShape, 'status' | 'entries' | 'documents'> {
  const amount = minorOf(r.amount);
  const taxAmount = minorOf(r.tax_amount);
  const bookingDate = isoDate(r.booking_date);
  return {
    id: String(r.id),
    type: str(r.type),
    parent_booking_id:
      r.parent_booking_id === null ? null : String(r.parent_booking_id),
    booking_date: bookingDate,
    tax_date: r.tax_date === null ? bookingDate : isoDate(r.tax_date),
    coa_id: r.coa_id === null ? null : String(r.coa_id),
    counter_coa_id:
      r.counter_coa_id === null ? null : String(r.counter_coa_id),
    tax_rate: Number(r.tax_rate ?? 0),
    tax_amount: taxAmount,
    tax_amount_eur: toEur(taxAmount),
    amount,
    amount_eur: toEur(amount),
    currency: str(r.currency, 'EUR'),
    contact_id: r.contact_id === null ? null : String(r.contact_id),
    category_id: r.category_id === null ? null : String(r.category_id),
    document_number: str(r.document_number),
    foreign_iban: str(r.foreign_iban),
    notes: str(r.notes),
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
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
  return {
    ...base,
    status:
      base.type === 'bank' ? (entries.length > 0 ? 'linked' : 'open') : 'ok',
    entries,
    documents,
  };
}

/**
 * Buchungen (CONTRACT §2/`bookings`, §4 `/v1/bookings`).
 * Liste merged Kind-Daten auf Bankzeilen, Status abgeleitet,
 * Doppik-Filter default an. Splits via `parent_booking_id`.
 * Bank<->Entry-Auto-Verknuepfung (Betrag + Datum +/-3 Tage,
 * best-effort, scheitert nie laut) nach dem Anlegen.
 */
@Injectable()
export class BookingsService {
  constructor(private readonly databaseService: DatabaseService) {}

  private get db(): RawDb {
    return this.databaseService.db as unknown as RawDb;
  }

  async list(query: BookingListQuery): Promise<BookingShape[]> {
    const { type, from, to, coa, contact, currency, min, max } = query;
    const conditions: SQL[] = [];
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
      conditions.push(sql`bookings.amount >= ${parseAmount({ amount_eur: min })}`);
    }
    if (max !== undefined && max !== '') {
      conditions.push(sql`bookings.amount <= ${parseAmount({ amount_eur: max })}`);
    }
    if (query.include_counter !== 'true') {
      // Doppik-Filter: reine Gegenbuchungen auf Bankkonten ausblenden.
      conditions.push(sql`not (bookings.type = 'entry' and bookings.coa_id in (
        select coa.id from chart_of_accounts coa where coa.number in (
          select ba.skr_account from bank_accounts ba where ba.skr_account <> '')))`);
    }
    const where =
      conditions.length > 0
        ? sql`where ${sql.join(conditions, sql` and `)}`
        : sql``;
    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 50) || 50));
    const page = Math.max(1, Number(query.page ?? 1) || 1);
    const offset = (page - 1) * limit;
    const result = await this.db.execute(
      sql`select * from bookings ${where} order by booking_date desc, created_at desc limit ${limit} offset ${offset}`,
    );
    const rows = result.rows as BookingRow[];
    if (rows.length === 0) return [];
    const ids = rows.map((r) => String(r.id));
    const childRes = await this.db.execute(
      sql`select * from bookings where parent_booking_id IN (${sql.join(ids.map((v) => sql`${v}::uuid`), sql`, `)}) order by created_at asc`,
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

  async create(dto: CreateBookingDto): Promise<BookingShape> {
    assertType(dto.type);
    const amount = parseAmount(dto);
    const id = randomUUID();
    await this.db.execute(
      sql`insert into bookings (id, type, parent_booking_id, booking_date, tax_date,
          coa_id, counter_coa_id, tax_rate, tax_amount, amount, currency,
          contact_id, category_id, document_number, foreign_iban, notes)
        values (${id}, ${dto.type}, ${dto.parent_booking_id ?? null}, ${dto.booking_date},
          ${dto.tax_date ?? null}, ${dto.coa_id ?? null}, ${dto.counter_coa_id ?? null},
          ${String(parseRate(dto.tax_rate as string | number | undefined, 0))},
          ${parseOptionalAmount({ tax_amount_eur: dto.tax_amount_eur as string | number | undefined, tax_amount: dto.tax_amount }) ?? 0},
          ${amount}, ${dto.currency ?? 'EUR'}, ${dto.contact_id ?? null},
          ${dto.category_id ?? null}, ${dto.document_number ?? ''},
          ${dto.foreign_iban ?? ''}, ${dto.notes ?? ''})`,
    );
    if (!dto.parent_booking_id) {
      await this.autoLink(id, dto.type, amount, dto.booking_date).catch(
        () => undefined,
      );
    }
    return this.detail(id);
  }

  async update(
    id: string,
    dto: import('./dto').UpdateBookingDto,
  ): Promise<BookingShape> {
    const header = await this.fetchHeader(id);
    if (!header) throw new NotFoundException({ error: 'not_found' });
    const current = mapBase(header);
    if (dto.type !== undefined) assertType(dto.type);
    const amount = parseOptionalAmount(dto) ?? current.amount;
    await this.db.execute(
      sql`update bookings set type = ${dto.type ?? current.type},
        booking_date = ${dto.booking_date ?? current.booking_date},
        tax_date = ${dto.tax_date === undefined ? header.tax_date : dto.tax_date},
        coa_id = ${dto.coa_id === undefined ? current.coa_id : dto.coa_id},
        counter_coa_id = ${dto.counter_coa_id === undefined ? current.counter_coa_id : dto.counter_coa_id},
        tax_rate = ${dto.tax_rate === undefined ? String(current.tax_rate) : String(parseRate(dto.tax_rate as string | number | undefined, 0))},
        tax_amount = ${parseOptionalAmount({ tax_amount_eur: dto.tax_amount_eur as string | number | undefined, tax_amount: dto.tax_amount }) ?? current.tax_amount},
        amount = ${amount}, currency = ${dto.currency ?? current.currency},
        contact_id = ${dto.contact_id === undefined ? current.contact_id : dto.contact_id},
        category_id = ${dto.category_id === undefined ? current.category_id : dto.category_id},
        document_number = ${dto.document_number ?? current.document_number},
        foreign_iban = ${dto.foreign_iban ?? current.foreign_iban},
        notes = ${dto.notes ?? current.notes},
        updated_at = now() where id = ${id}`,
    );
    return this.detail(id);
  }

  async remove(id: string): Promise<{ ok: true }> {
    const header = await this.fetchHeader(id);
    if (!header) throw new NotFoundException({ error: 'not_found' });
    await this.db.execute(
      sql`delete from booking_documents where booking_id = ${id}`,
    );
    // Kinder kaskadieren per FK (parent_booking_id ON DELETE CASCADE).
    await this.db.execute(sql`delete from bookings where id = ${id}`);
    return { ok: true };
  }

  /** Split-Kind anlegen (erbt Datum vom Bank-Kopf, wenn keins mitkommt). */
  async addEntry(
    parentId: string,
    dto: import('./dto').CreateBookingEntryDto,
  ): Promise<BookingShape> {
    const parent = await this.fetchHeader(parentId);
    if (!parent) throw new NotFoundException({ error: 'not_found' });
    const amount = parseAmount(dto);
    const id = randomUUID();
    await this.db.execute(
      sql`insert into bookings (id, type, parent_booking_id, booking_date, tax_date,
          coa_id, counter_coa_id, tax_rate, tax_amount, amount, currency,
          contact_id, category_id, document_number, foreign_iban, notes)
        values (${id}, 'entry', ${parentId},
          ${dto.booking_date ?? isoDate(parent.booking_date)},
          ${dto.tax_date ?? null}, ${dto.coa_id ?? null}, ${dto.counter_coa_id ?? null},
          ${String(parseRate(dto.tax_rate as string | number | undefined, 0))},
          ${parseOptionalAmount({ tax_amount_eur: dto.tax_amount_eur as string | number | undefined, tax_amount: dto.tax_amount }) ?? 0},
          ${amount}, ${dto.currency ?? 'EUR'}, ${dto.contact_id ?? null},
          ${dto.category_id ?? null}, ${dto.document_number ?? ''},
          ${dto.foreign_iban ?? ''}, ${dto.notes ?? ''})`,
    );
    return this.detail(id);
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
    const contactId =
      bank.contact_id === null ? null : String(bank.contact_id);
    let history: BookingRow | null = null;
    if (iban !== '') {
      const res = await this.db.execute(
        sql`select * from bookings where type = 'entry' and foreign_iban = ${iban} order by booking_date desc, created_at desc limit 1`,
      );
      history = (res.rows as BookingRow[])[0] ?? null;
    }
    if (!history && contactId !== null) {
      const res = await this.db.execute(
        sql`select * from bookings where type = 'entry' and contact_id = ${contactId} order by booking_date desc, created_at desc limit 1`,
      );
      history = (res.rows as BookingRow[])[0] ?? null;
    }
    if (!history) {
      const res = await this.db.execute(
        sql`select * from bookings where type = 'entry' order by booking_date desc, created_at desc limit 1`,
      );
      history = (res.rows as BookingRow[])[0] ?? null;
    }
    const rangeRes = await this.db.execute(
      sql`select * from number_ranges where kind = 'receipt' order by year desc nulls last limit 1`,
    );
    const range = (
      rangeRes.rows as Record<string, unknown>[]
    )[0];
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
      if (range) {
        fallback.document_number = previewNumber(range);
      }
      return fallback;
    }
    const proposal: SuggestShape = {
      bank_id: bankId,
      coa_id: history.coa_id === null ? null : String(history.coa_id),
      tax_rate: Number(history.tax_rate ?? 0),
      document_number: range ? previewNumber(range) : str(history.document_number),
      amount,
      amount_eur: toEur(amount),
      entries: [],
    };
    if (history.parent_booking_id !== null) {
      const sibRes = await this.db.execute(
        sql`select * from bookings where parent_booking_id = ${String(history.parent_booking_id)} order by created_at asc`,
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
    const booking = await this.fetchHeader(bookingId);
    if (!booking) throw new NotFoundException({ error: 'not_found' });
    const docRes = await this.db.execute(
      sql`select id from documents where id = ${documentId}`,
    );
    if (docRes.rows.length === 0) {
      throw new NotFoundException({ error: 'not_found' });
    }
    const dup = await this.db.execute(
      sql`select 1 from booking_documents where booking_id = ${bookingId} and document_id = ${documentId} limit 1`,
    );
    if (dup.rows.length > 0) {
      throw new ConflictException({ error: 'conflict' });
    }
    await this.db.execute(
      sql`insert into booking_documents (booking_id, document_id) values (${bookingId}, ${documentId})`,
    );
    return { ok: true };
  }

  async unlinkDocument(
    bookingId: string,
    documentId: string,
  ): Promise<{ ok: true }> {
    const existing = await this.db.execute(
      sql`select 1 from booking_documents where booking_id = ${bookingId} and document_id = ${documentId} limit 1`,
    );
    if (existing.rows.length === 0) {
      throw new NotFoundException({ error: 'not_found' });
    }
    await this.db.execute(
      sql`delete from booking_documents where booking_id = ${bookingId} and document_id = ${documentId}`,
    );
    return { ok: true };
  }

  // -- internals ----------------------------------------------------------

  private async fetchHeader(id: string): Promise<BookingRow | null> {
    const result = await this.db.execute(
      sql`select * from bookings where id = ${id}`,
    );
    return (result.rows as BookingRow[])[0] ?? null;
  }

  private async detail(id: string): Promise<BookingShape> {
    const header = await this.fetchHeader(id);
    if (!header) throw new NotFoundException({ error: 'not_found' });
    const childRes = await this.db.execute(
      sql`select * from bookings where parent_booking_id = ${id} order by created_at asc`,
    );
    const docRes = await this.db.execute(
      sql`select d.id, d.number, d.date, d.filename, d.info from documents d
        join booking_documents bd on bd.document_id = d.id
        where bd.booking_id = ${id} order by d.date desc`,
    );
    const documents = (docRes.rows as Record<string, unknown>[]).map((d) => ({
      id: String(d.id),
      number: str(d.number),
      date: isoDate(d.date as Date | string),
      filename: str(d.filename),
      info: str(d.info),
    }));
    return withChildren(
      mapBase(header),
      childRes.rows as BookingRow[],
      documents,
    );
  }

  /**
   * Auto-Verknuepfung (Port von `link_bank_to_entries`): Betrag +
   * Datum (+/-3 Tage). Entry->offene Bankbewegung als Kind haengen;
   * Bank->offene Entries als Kinder einsammeln. Schlaegt nie fehl.
   */
  private async autoLink(
    id: string,
    type: string,
    amount: number,
    date: string,
  ): Promise<void> {
    if (type === 'entry') {
      const candidates = await this.db.execute(
        sql`select id from bookings where type = 'bank' and amount = ${amount}
          and booking_date between (${date}::date - interval '3 days') and (${date}::date + interval '3 days')
          and not exists (select 1 from bookings c where c.parent_booking_id = bookings.id)
          limit 1`,
      );
      const bankId = (candidates.rows as Record<string, unknown>[])[0]?.id;
      if (bankId !== undefined) {
        await this.db.execute(
          sql`update bookings set parent_booking_id = ${String(bankId)} where id = ${id}`,
        );
      }
      return;
    }
    const candidates = await this.db.execute(
      sql`select id from bookings where type = 'entry' and parent_booking_id is null and amount = ${amount}
        and booking_date between (${date}::date - interval '3 days') and (${date}::date + interval '3 days')
        limit 20`,
    );
    const ids = (candidates.rows as Record<string, unknown>[]).map((r) =>
      String(r.id),
    );
    if (ids.length > 0) {
      await this.db.execute(
        sql`update bookings set parent_booking_id = ${id} where id IN (${sql.join(ids.map((v) => sql`${v}::uuid`), sql`, `)})`,
      );
    }
  }
}

function previewNumber(range: Record<string, unknown>): string {
  const year =
    range.year === null || range.year === undefined
      ? null
      : Number(range.year);
  const fullYear = year ?? new Date().getFullYear();
  const yy = String(fullYear % 100).padStart(2, '0');
  const seq = Number(range.current ?? 0) + 1;
  return `${yy}${str(range.letter)}${str(range.prefix)}${String(seq).padStart(3, '0')}`;
}
