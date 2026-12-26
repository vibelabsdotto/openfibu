import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { writeAudit, type DbExecutor } from '../common/audit';
import {
  capitalClassificationGet,
  capitalClassificationPreview,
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
} from '../common/booking-evidence';
import { addBankLifecycles, type BankLifecycle } from './booking-states';
import {
  deleteReversalDraft,
  lockedPeriods,
  reversalDay,
  type ReversalDay,
} from './reversal';
import {
  isNoVatPurchaseFields,
  missingReasonIssue,
  missingTaxDateIssue,
  type TaxIssue,
  type TaxFields,
} from '../common/tax-cases';
import { assertDraftFits, draftIssues } from './draft-check';
import { taxComponentsValid } from './no-vat-purchase';
import { readTaxFields } from '../ustva/tax-source';
import {
  TAX_FIELD_NAMES,
  taxInput,
  taxAssignments,
  taxInsertColumns,
  taxInsertValues,
} from './tax-input';

import { tenantId } from '../common/tenant';
import {
  assertWorkflowRecordActive,
  deleteWorkflowRecord,
  readWorkflowRemoval,
  readWorkflowRemovals,
  workflowRemovalOf,
  workflowRecordFilter,
  type WorkflowDeleteResult,
} from '../common/workflow-removal';
import type { Sphere } from '../nonprofit/rules';
import { writeInitialSphere } from '../nonprofit/sphere-write';
import { caseIssue } from '../common/capital-cases';
import {
  bookingDuplicates,
  duplicateIndex,
  type DuplicateIndex,
  type DuplicateIssue,
} from '../common/duplicates';
import { DatabaseService } from '../database/database.service';
import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { NumberRangesService } from '../number-ranges/number-ranges.service';
import { toEur, toMinor, taxFromNet, formatPlain, roundMinor } from '../money';
import { assertWholeCents } from '../common/cents';
import {
  BOOKING_TYPES,
  type BulkKontierungDto,
  type BulkKontierungPreviewDto,
  type CreateBookingDto,
  type KontierungDto,
} from './dto';
import { journalDetail, journalList, type JournalQuery } from './journal-read';
import {
  bankTransactionDetail,
  bankTransactionList,
  positiveInteger,
  type BankTransactionQuery,
} from './bank-read';
import {
  kontierungPreview,
  bankAllocationIssues,
  kontierungDigest,
  type KontierungPreview,
  KONTIERUNG_UUID,
  assertLiabilityBalancesKept,
  liabilityBalances,
  liabilitySettled,
  liabilitySettledConflict,
  type KontierungPreviewInput,
} from './kontierung-preview';
import { bulkKontierungPreview } from './kontierung-bulk';
import { assignEntryToBank, bankEntryCandidates } from './entry-assignment';
import {
  projectedBankEffect,
  readBankAllocation,
  type BankEffectIntent,
} from './bank-allocation';
import {
  commitPosting,
  inspectPosting,
  postingStatus,
  type PostingInput,
} from './posting';

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
}

export interface BookingShape extends BankLifecycle, TaxFields {
  id: string;
  type: string;
  parent_booking_id: string | null;
  booking_date: string;
  /** Stored tax date; null when none was given. */
  tax_date: string | null;
  /** Date the tax rules apply to: tax_date, else booking_date. */
  effective_tax_date: string;
  coa_id: string | null;
  counter_coa_id: string | null;
  tax_rate: number | null;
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
  /** Herleitung, getrennt vom kurzen Buchungstext. */
  rationale: string;
  created_at: string;
  updated_at: string;
  /** Phase 1a: draft|posted|reversed (Festschreibestatus). */
  lifecycle: string;
  journal_draft_version: string | null;
  journal_group_id: string | null;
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
  tax_category: string | null;
  effective_tax_category: string | null;
  tax_source_booking_id: string | null;
  tax_component_ids: string[];
  capital_classification_id: string | null;
  posting_kind: string;
  /** Splits (Kinder) — bei Bankzeilen gemergte Entry-Daten. */
  entries: BookingShape[];
  /** Verknuepfte Belege (nur Detail-Read). */
  documents: LinkedDocument[];
}

export type RetainedBookingShape = BookingShape &
  Awaited<ReturnType<typeof readWorkflowRemoval>> & {
    entries: RetainedBookingShape[];
  };

interface BulkKontierungSaved {
  items: Array<{ id: string; bank_id: string }>;
  fingerprint: string;
  request_digest: string;
}

export type WrittenBookingShape = RetainedBookingShape & {
  draft_issues: TaxIssue[];
  /** Hints, for example another booking of the same event. */
  warning_issues: DuplicateIssue[];
};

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
  tax_source_booking_id?: string | null;
  [key: string]: unknown;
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
  archived?: string;
  type?: string;
  from?: string;
  to?: string;
  coa?: string;
  contact?: string;
  currency?: string;
  min?: string;
  max?: string;
  include_counter?: string;
  /** Every booking once as a row of its own, without nested `entries`. */
  flat?: string;
  page?: string | number;
  limit?: string | number;
}
const BOOKING_LIST_FIELDS: ReadonlySet<string> = new Set([
  'archived',
  'type',
  'from',
  'to',
  'coa',
  'contact',
  'currency',
  'min',
  'max',
  'include_counter',
  'flat',
  'page',
  'limit',
]);

export interface SuggestShape extends TaxFields {
  bank_id: string;
  coa_id: string | null;
  tax_rate: number | null;
  document_number: string;
  amount: number;
  amount_eur: string;
  /** Split-Vorlage: gesamte Aufteilung als Vorschlag, nichts gespeichert. */
  entries: Array<
    TaxFields & {
      coa_id: string | null;
      tax_rate: number | null;
      amount: number;
      amount_eur: string;
      document_number: string;
    }
  >;
  /** Nachvollziehbare Herkunft; `null` ohne belastbare Grundlage. */
  source: { kind: 'iban' | 'contact'; id: string; label: string } | null;
  /** Maschinenlesbarer Grund, warum kein belastbarer Vorschlag vorliegt. */
  missing: string | null;
}

const str = (v: string | null | undefined, fallback = ''): string =>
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
  return assertWholeCents(
    parseAmount({ amount_eur: eur, amount: minor }),
    'tax_amount_eur' in dto ? 'tax_amount' : 'amount',
  );
}

function calculatedTax(fields: TaxFields, amount: number): number {
  return fields.tax_rate_status === 'known' &&
    fields.tax_rate !== null &&
    [
      'domestic-sale',
      'domestic-purchase',
      'rc-incoming-eu-service',
      'rc-incoming-foreign-service',
    ].includes(fields.tax_category ?? '')
    ? roundMinor(taxFromNet(amount, fields.tax_rate))
    : 0;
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

/** 422 before a case that requires an explicit tax date is stored without one. */
function assertExplicitTaxDate(
  fields: TaxFields,
  storedTaxDate: string | null,
): void {
  const issue = missingTaxDateIssue(fields, storedTaxDate);
  if (issue)
    throw new UnprocessableEntityException({
      error: issue.code,
      code: issue.code,
      field: 'tax_date',
      tax_category: fields.tax_category,
      message: issue.message,
    });
}

/** 422 before the other-non-exchange catch-all is stored without a reason. */
function assertStatedReason(fields: TaxFields): void {
  const issue = missingReasonIssue(fields);
  if (issue)
    throw new UnprocessableEntityException({
      error: issue.code,
      code: issue.code,
      field: 'tax_context.reason',
      tax_category: fields.tax_category,
      message: issue.message,
    });
}

/** A checked but unsaved draft, compared with what is already booked. */
function kontierungDuplicates(
  index: DuplicateIndex,
  { draft, accounts, bank_id }: KontierungPreview,
): DuplicateIssue[] {
  if (draft.posting_kind !== 'manual' || draft.amount === 0) return [];
  return bookingDuplicates(index, {
    id: null,
    date: draft.booking_date,
    tax_date: draft.tax_date ?? draft.booking_date,
    amount: draft.amount,
    tax_amount: draft.tax_amount,
    currency: draft.currency,
    contact_id: null,
    document_number: '',
    parent_booking_id: bank_id,
    invoice_id: null,
    debit: accounts.debit?.number ?? '',
    credit: accounts.credit?.number ?? '',
    documents: draft.document_id ? [draft.document_id] : [],
  });
}

function assertCreatableStatus(status: string | undefined): 'draft' | 'posted' {
  const s = status ?? 'draft';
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
    tax_date: r.tax_date === null ? null : isoDate(r.tax_date),
    effective_tax_date: r.tax_date === null ? bookingDate : isoDate(r.tax_date),
    coa_id: coaId,
    counter_coa_id: counterCoaId,
    ...readTaxFields(r),
    tax_amount: taxAmount,
    tax_amount_eur: toEur(taxAmount),
    amount,
    amount_eur: toEur(amount),
    currency: str(r.currency, 'EUR'),
    tax_category: r.tax_category,
    effective_tax_category: r.capital_display?.valid
      ? 'non-taxable-capital'
      : r.tax_category,
    capital_classification_id: r.capital_display?.valid
      ? r.capital_display.id
      : null,
    tax_source_booking_id: r.tax_source_booking_id ?? null,
    tax_component_ids: Array.isArray(r.tax_component_ids)
      ? (r.tax_component_ids as string[])
      : [],
    posting_kind: str(r.posting_kind, 'manual'),
    contact_id: r.contact_id === null ? null : String(r.contact_id),
    category_id: r.category_id === null ? null : String(r.category_id),
    document_number: str(r.document_number),
    foreign_iban: str(r.foreign_iban),
    notes: str(r.notes),
    rationale: typeof r.rationale === 'string' ? r.rationale : '',
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
    lifecycle: str(r.status),
    journal_draft_version:
      typeof r.journal_draft_version === 'string'
        ? r.journal_draft_version
        : null,
    journal_group_id:
      typeof r.journal_group_id === 'string' ? r.journal_group_id : null,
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
 * Reine Bankgegenbuchungen standardmaessig ausgeblendet. Splits via `parent_booking_id`.
 * Bank/Entry-Auto-Verknuepfung nur bei positiver gemeinsamer IBAN oder Kontakt-ID,
 * kompatiblen übrigen Referenzen und genau einem gleichwährungs-/betragsgleichen Entwurf.
 * Fehler rollen die gesamte Erstellung zurück.
 *
 * Phase 1a (P0-03/P0-04): Jede Zeile ist ein Buchungssatz mit zwei Seiten
 * (coa=Soll, counter=Haben). `posted`/`reversed` sind
 * unveränderbar. Aktive Entwürfe sind editierbar; Entfernen bewahrt den Datensatz. Storno nur
 * per Gegenbuchung (`reverse`). Alle Mehrschritt-Schreibzugriffe laufen in
 * EINER Transaktion (P1-01) und schreiben Audit-Ereignisse (P0-04).
 * Auch `parent_booking_id` ist nach Festschreibung unveränderbar.
 * DB-Trigger in 0013 schützen die Zeilen und schreiben vollständige Historie.
 */
/** Optional links of a booking to master data. */
const REFERENCES = [
  { field: 'coa_id', table: 'chart_of_accounts' },
  { field: 'counter_coa_id', table: 'chart_of_accounts' },
  { field: 'contact_id', table: 'contacts' },
  { field: 'category_id', table: 'categories' },
] as const;

@Injectable()
export class BookingsService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly legalForms: LegalFormsService,
  ) {}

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
      const detail = await journalDetail(tx, tenantId(), id);
      return {
        ...detail,
        warning_issues:
          detail.lifecycle === 'draft' ? await this.duplicatesOf(tx, id) : [],
      };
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
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      return postingStatus(tx, tenantId(), key);
    });
  }

  private async kontierungCommand(tx: DbExecutor, key: string) {
    if (typeof key !== 'string' || !KONTIERUNG_UUID.test(key))
      throw new BadRequestException({
        error: 'bad_request',
        field: 'idempotency_key',
      });
    const result =
      await tx.execute(sql`select after from audit_events where tenant_id=${tenantId()}
      and entity='booking_kontierung' and action='booking.kontierung.saved' and entity_id=${key}::uuid order by occurred_at,id limit 1`);
    return (
      (
        result.rows[0] as
          | {
              after: {
                id: string;
                bank_id: string;
                saved: true;
                fingerprint: string;
                request_digest: string;
              };
            }
          | undefined
      )?.after ?? null
    );
  }

  async kontierungStatus(key: string) {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      const command = await this.kontierungCommand(tx, key);
      if (!command) return null;
      return this.kontierungReplay(tx, command);
    });
  }

  private async kontierungReplay(
    tx: DbExecutor,
    command: { id: string; bank_id: string },
  ) {
    // The audit proves a past write, not that its draft is still active.
    const current =
      await tx.execute(sql`select id,type,parent_booking_id from bookings
      where tenant_id=${tenantId()} and id in (${command.id}::uuid,${command.bank_id}::uuid)`);
    const rows = current.rows as Array<{
      id: string;
      type: string;
      parent_booking_id: string | null;
    }>;
    const entry = rows.find((row) => row.id === command.id.toLowerCase());
    const bank = rows.find((row) => row.id === command.bank_id.toLowerCase());
    if (!entry || !bank)
      throw new ConflictException({
        error: 'record_removed',
        id: !entry ? command.id : command.bank_id,
      });
    await assertWorkflowRecordActive(tx, 'booking', command.id);
    await assertWorkflowRecordActive(tx, 'booking', command.bank_id);
    if (
      entry.type !== 'entry' ||
      bank.type !== 'bank' ||
      entry.parent_booking_id !== bank.id
    )
      throw new ConflictException({ error: 'kontierung_changed' });
    return {
      id: command.id,
      bank_id: command.bank_id,
      saved: true as const,
      replayed: true,
    };
  }

  kontierung(input: KontierungDto, actor: string) {
    if (
      !KONTIERUNG_UUID.test(input.bank_id) ||
      !KONTIERUNG_UUID.test(input.idempotency_key) ||
      !/^[a-f0-9]{64}$/.test(input.expected_fingerprint)
    )
      throw new BadRequestException({ error: 'bad_request' });
    const { expected_fingerprint, idempotency_key, sphere, ...original } =
      input;
    const requestDigest = kontierungDigest(
      sphere ? { ...original, sphere } : original,
    );
    return this.databaseService.transaction(
      async (tx) => {
        await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
        await tx.execute(
          sql`select id from bookings where tenant_id=${tenantId()} and id=${input.bank_id}::uuid for update`,
        );
        for (const documentId of new Set(
          [original.document_id, original.settles_document_id].filter(
            (value): value is string => typeof value === 'string',
          ),
        ))
          await tx.execute(
            sql`select id from documents where tenant_id=${tenantId()} and id=${documentId}::uuid for share`,
          );
        // Replay checks the committed IDs before inspecting a new intent.
        // Its own committed draft may already have consumed the bank remainder.
        const previous = await this.kontierungCommand(tx, idempotency_key);
        if (previous) {
          if (
            previous.fingerprint !== expected_fingerprint ||
            previous.request_digest !== requestDigest ||
            previous.bank_id !== input.bank_id
          )
            throw new ConflictException({ error: 'idempotency_conflict' });
          return this.kontierungReplay(tx, previous);
        }
        const preview = await kontierungPreview(
          tx,
          tenantId(),
          original,
          (date) => this.legalForms.caseProfile(date, tx),
        );
        if (preview.fingerprint !== expected_fingerprint)
          throw new ConflictException({
            error: 'kontierung_changed',
            blocking_issues: preview.blocking_issues,
          });
        if (!preview.can_save)
          throw new ConflictException({
            error: 'kontierung_blocked',
            blocking_issues: preview.blocking_issues,
          });
        const id = await this.writeKontierung(tx, preview, original, {
          sphere,
          actor,
        });
        await writeAudit(tx, {
          actor,
          action: 'booking.kontierung.saved',
          entity: 'booking_kontierung',
          entityId: idempotency_key,
          after: {
            id,
            bank_id: input.bank_id,
            saved: true,
            fingerprint: expected_fingerprint,
            request_digest: requestDigest,
            draft: preview.draft,
            ...(preview.settlement
              ? {
                  settles_document_id: preview.settlement.document_id,
                  settled_open_amount: preview.settlement.open_amount,
                }
              : {}),
          },
        });
        return {
          id,
          bank_id: input.bank_id,
          saved: true as const,
          replayed: false,
        };
      },
      { actor },
    );
  }

  /** The booking of one checked bank transaction with its original. */
  private async writeKontierung(
    tx: DbExecutor,
    preview: KontierungPreview,
    input: { rationale?: string },
    { sphere, actor }: { sphere?: Sphere; actor: string },
  ): Promise<string> {
    const {
      tax_model_version: modelVersion,
      tax_rule_version: ruleVersion,
      document_id,
      ...draft
    } = preview.draft;
    void modelVersion;
    void ruleVersion;
    const id = await this.createInTransaction(
      tx,
      {
        ...draft,
        type: 'entry',
        parent_booking_id: preview.bank_id,
        status: 'draft',
        amount_eur: formatPlain(draft.amount, 4),
        document_id: document_id ?? undefined,
        rationale: input.rationale,
        sphere,
      },
      actor,
    );
    if (document_id)
      await addBookingEvidence(
        tx,
        id,
        tenantId(),
        { kind: 'original', document_id },
        actor,
      );
    return id;
  }

  /** Several bank transactions with the same account and tax facts. */
  async bulkKontierungPreview(input: BulkKontierungPreviewDto) {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      const { preview, rows } = await bulkKontierungPreview(
        tx,
        tenantId(),
        input,
        (date) => this.legalForms.caseProfile(date, tx),
      );
      const index = await duplicateIndex(tx, tenantId());
      for (const row of rows)
        for (const issue of kontierungDuplicates(index, row.preview))
          preview.warning_issues.push({
            ...issue,
            bank_ids: [row.preview.bank_id],
          });
      return preview;
    });
  }

  private async bulkKontierungCommand(tx: DbExecutor, key: string) {
    const result = await tx.execute(sql`select after from audit_events
      where tenant_id=${tenantId()} and entity='booking_kontierung'
        and action='booking.kontierung.bulk_saved' and entity_id=${key}::uuid
      order by occurred_at,id limit 1`);
    const found = result.rows[0] as { after: BulkKontierungSaved } | undefined;
    return found?.after ?? null;
  }

  /** The stored answer, as long as every booking of it still exists. */
  private async bulkKontierungReplay(
    tx: DbExecutor,
    { items }: BulkKontierungSaved,
  ) {
    for (const { id, bank_id } of items) {
      const row = await tx.execute(sql`select 1 from bookings
        where tenant_id=${tenantId()} and id=${id}::uuid
          and parent_booking_id=${bank_id}::uuid`);
      if (!row.rows.length)
        throw new ConflictException({ error: 'record_removed', id });
      await assertWorkflowRecordActive(tx, 'booking', id);
    }
    return { count: items.length, items, saved: true as const, replayed: true };
  }

  bulkKontierungStatus(key: string) {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      const command = await this.bulkKontierungCommand(tx, key);
      return command ? this.bulkKontierungReplay(tx, command) : null;
    });
  }

  /** All or nothing: one transaction, checked again right before writing. */
  bulkKontierung(input: BulkKontierungDto, actor: string) {
    const { expected_fingerprint, idempotency_key, sphere, ...original } =
      input;
    const request_digest = kontierungDigest({ ...original, sphere });
    return this.databaseService.transaction(
      async (tx) => {
        await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
        const previous = await this.bulkKontierungCommand(tx, idempotency_key);
        if (previous) {
          if (
            previous.fingerprint !== expected_fingerprint ||
            previous.request_digest !== request_digest
          )
            throw new ConflictException({ error: 'idempotency_conflict' });
          return this.bulkKontierungReplay(tx, previous);
        }
        const { preview, rows } = await bulkKontierungPreview(
          tx,
          tenantId(),
          original,
          (date) => this.legalForms.caseProfile(date, tx),
        );
        const { blocking_issues } = preview;
        if (preview.fingerprint !== expected_fingerprint)
          throw new ConflictException({
            error: 'kontierung_changed',
            message:
              'Die Umsätze haben sich geändert. Es wurde nichts gebucht. Prüfe die Vorschau neu.',
            blocking_issues,
          });
        if (!preview.can_save)
          throw new ConflictException({
            error: 'kontierung_blocked',
            message: `Es wurde nichts gebucht. ${blocking_issues[0].message}`,
            blocking_issues,
          });
        const items: BulkKontierungSaved['items'] = [];
        for (const row of rows)
          items.push({
            id: await this.writeKontierung(tx, row.preview, original, {
              sphere,
              actor,
            }),
            bank_id: row.preview.bank_id,
          });
        const saved: BulkKontierungSaved = {
          items,
          fingerprint: expected_fingerprint,
          request_digest,
        };
        await writeAudit(tx, {
          actor,
          action: 'booking.kontierung.bulk_saved',
          entity: 'booking_kontierung',
          entityId: idempotency_key,
          after: saved,
        });
        return {
          count: items.length,
          items,
          saved: true as const,
          replayed: false,
        };
      },
      { actor },
    );
  }

  private async assertBankChild(
    tx: DbExecutor,
    bankId: string,
    intent: Omit<BankEffectIntent, 'bank_coa_id' | 'parent_booking_id'>,
    excludeId?: string,
  ) {
    const bank = await readBankAllocation(tx, tenantId(), bankId, excludeId);
    const effect = await projectedBankEffect(tx, tenantId(), {
      ...intent,
      bank_coa_id: bank.bank_coa_id,
      parent_booking_id: bankId,
    });
    const issues = bankAllocationIssues(bank, effect, intent.currency);
    if (issues.length)
      throw new ConflictException({
        error: 'bank_allocation_blocked',
        blocking_issues: issues,
      });
  }

  /**
   * Tabellenfähige Bankliste (additiver Lesezugriff). Fachlicher Lesezugriff
   * auf bereits erfasste Kontobewegungen; die Owner-only-Grenze gilt weiter
   * nur für Bankverbindungen und Importhistorie (`/v1/banking`).
   */
  bankTransactions(query: BankTransactionQuery) {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      return bankTransactionList(tx, tenantId(), query);
    });
  }

  bankTransaction(id: string) {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      return bankTransactionDetail(tx, tenantId(), id);
    });
  }

  /**
   * Schreibfreie Prüfung eines noch nicht gespeicherten Kontierungsentwurfs.
   * Es wird nichts angelegt; das vorhandene Fachmodell bewertet die Wirkung.
   */
  async kontierungPreview(input: KontierungPreviewInput) {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      const preview = await kontierungPreview(tx, tenantId(), input, (date) =>
        this.legalForms.caseProfile(date, tx),
      );
      preview.warning_issues.push(
        ...kontierungDuplicates(await duplicateIndex(tx, tenantId()), preview),
      );
      return preview;
    });
  }

  /** Schreibfreie Kandidatenliste für die Zuordnung eines Entwurfs. */
  bankTransactionCandidates(bankId: string) {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      return bankEntryCandidates(tx, tenantId(), bankId);
    });
  }

  /**
   * Bindet genau einen vollständig passenden Entwurf an eine Bankquelle.
   * Kein implizites Matching: die Auswahl ist ausdrücklich, die Prüfung
   * läuft innerhalb der Schreibtransaktion erneut.
   */
  async assignBankEntry(bankId: string, entryId: string, actor: string) {
    return this.databaseService.transaction(
      (tx) => assignEntryToBank(tx, tenantId(), bankId, entryId, actor),
      { actor },
    );
  }

  async list(
    query: BookingListQuery,
  ): Promise<Array<Omit<RetainedBookingShape, 'entries'>>> {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      return this.listInTransaction(tx, query);
    });
  }

  private async listInTransaction(
    tx: DbExecutor,
    query: BookingListQuery,
  ): Promise<Array<Omit<RetainedBookingShape, 'entries'>>> {
    const { type, from, to, coa, contact, currency, min, max } = query;
    const tid = tenantId();
    // The answer is a bare array without a total: a caller must learn from an
    // error, not from missing rows, that a filter or page size does not apply.
    for (const field of Object.keys(query))
      if (!BOOKING_LIST_FIELDS.has(field))
        throw new BadRequestException({ error: 'bad_request', field });
    const limit = positiveInteger(query.limit, 'limit', 50, 100);
    const page = positiveInteger(query.page, 'page', 1, 2147483647);
    if (
      query.archived !== undefined &&
      !['true', 'false'].includes(query.archived)
    )
      throw new BadRequestException({
        error: 'bad_request',
        field: 'archived',
      });
    const conditions: SQL[] = [
      sql`bookings.tenant_id = ${tid}`,
      workflowRecordFilter(
        'booking',
        sql`bookings.id`,
        query.archived === 'true',
      ),
    ];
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
    if (query.flat !== undefined && !['true', 'false'].includes(query.flat))
      throw new BadRequestException({ error: 'bad_request', field: 'flat' });
    const flat = query.flat === 'true';
    if (query.include_counter !== 'true' && !flat) {
      // Zeilen, die nur das Bankkonto gegenbuchen, ausblenden.
      conditions.push(sql`not (bookings.type = 'entry' and bookings.coa_id in (
        select coa.id from chart_of_accounts coa where coa.tenant_id = ${tid} and coa.number in (
          select ba.skr_account from bank_accounts ba where ba.tenant_id = ${tid} and ba.skr_account <> '')))`);
    }
    const where =
      conditions.length > 0
        ? sql`where ${sql.join(conditions, sql` and `)}`
        : sql``;
    const offset = (page - 1) * limit;
    const result = await tx.execute(
      sql`select bookings.*, ARRAY(select c.id from bookings c where c.tenant_id=bookings.tenant_id and c.tax_source_booking_id=bookings.id and ${workflowRecordFilter('booking', sql`c.id`)} order by c.id) as tax_component_ids, ${capitalDisplayProjection} from bookings ${where} order by booking_date desc, created_at desc, id desc limit ${limit} offset ${offset}`,
    );
    const rows = result.rows as BookingRow[];
    if (rows.length === 0) return [];
    const ids = rows.map((r) => String(r.id));
    const childRes = await tx.execute(
      sql`select bookings.*, ARRAY(select c.id from bookings c where c.tenant_id=bookings.tenant_id and c.tax_source_booking_id=bookings.id and ${workflowRecordFilter('booking', sql`c.id`)} order by c.id) as tax_component_ids, ${capitalDisplayProjection} from bookings where parent_booking_id IN (${sql.join(
        ids.map((v) => sql`${v}::uuid`),
        sql`, `,
      )}) and tenant_id = ${tid} and ${workflowRecordFilter('booking', sql`bookings.id`)} order by created_at asc`,
    );
    validateCapitalDisplay([...rows, ...(childRes.rows as BookingRow[])]);
    await addBankLifecycles(tx, tid, [
      ...rows,
      ...(childRes.rows as BookingRow[]),
    ]);
    const byParent = new Map<string, BookingRow[]>();
    for (const c of childRes.rows as BookingRow[]) {
      const key = String(c.parent_booking_id);
      const group = byParent.get(key) ?? [];
      group.push(c);
      byParent.set(key, group);
    }
    const rowsOut = await this.removalDetailsBatch(
      rows.map((r) =>
        withChildren(mapBase(r), byParent.get(String(r.id)) ?? []),
      ),
      tx,
    );
    return flat
      ? rowsOut.map(({ entries, ...row }) => {
          void entries;
          return row;
        })
      : rowsOut;
  }

  async get(id: string): Promise<RetainedBookingShape> {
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

  async classifyCapital(
    id: string,
    input: CapitalClassificationInput,
    actor: string,
  ) {
    void id;
    void input;
    void actor;
    return Promise.reject(
      new ConflictException({
        error: 'historical_capital_classification_closed',
        action: 'use_tax_case_non_taxable_outside_exchange',
      }),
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
      async (tx) => {
        await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
        await assertWorkflowRecordActive(tx, 'booking', id);
        if (input.document_id)
          await assertWorkflowRecordActive(tx, 'document', input.document_id);
        return addBookingEvidence(tx, id, tenantId(), input, actor);
      },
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
      const active = await tx.execute(sql`select id from bookings
        where tenant_id=${tenantId()} and ${workflowRecordFilter('booking', sql`bookings.id`)}`);
      const activeIds = new Set(
        (active.rows as Array<{ id: string }>).map((row) => row.id),
      );
      result.items = result.items.filter(
        (item) =>
          activeIds.has(item.booking_id) &&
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

  async create(
    dto: CreateBookingDto,
    actor: string,
  ): Promise<WrittenBookingShape> {
    const id = await this.databaseService.transaction(
      async (tx) => {
        await this.assertCaseFits(tx, dto, dto.booking_date);
        return this.createInTransaction(tx, dto, actor);
      },
      { actor },
    );
    return this.written(id);
  }

  /** Bookings and documents that may record the same event. */
  private async duplicatesOf(
    tx: DbExecutor,
    id: string,
  ): Promise<DuplicateIssue[]> {
    const index = await duplicateIndex(tx, tenantId());
    const own = index.bookings.find((row) => row.id === id);
    return own ? bookingDuplicates(index, own) : [];
  }

  /** A written draft with what still keeps it out of the books. */
  private async written(id: string): Promise<WrittenBookingShape> {
    const booking = await this.detail(id);
    return {
      ...booking,
      warning_issues: await this.duplicatesOf(this.db, id),
      draft_issues: await draftIssues(this.db, tenantId(), { ...booking }),
    };
  }

  /** A case that does not fit the legal form is refused where somebody picks
   * it. Stored bookings keep theirs. */
  private async assertCaseFits(
    tx: DbExecutor,
    fields: Parameters<typeof caseIssue>[0],
    date: string,
  ) {
    if (!fields.tax_category && !fields.tax_subcase) return;
    const issue = caseIssue(
      fields,
      await this.legalForms.caseProfile(date, tx),
    );
    if (issue)
      throw new BadRequestException({
        error: issue.code,
        message: issue.message,
      });
  }

  /** Ids of a request must exist in the own tenant, like documents do. */
  private async assertReferences(
    tx: DbExecutor,
    ids: Partial<Record<(typeof REFERENCES)[number]['field'], string | null>>,
  ) {
    for (const { field, table } of REFERENCES) {
      const id = ids[field];
      if (!id) continue;
      const found = await tx.execute(
        sql`select 1 from ${sql.raw(table)} where tenant_id = ${tenantId()} and id = ${id}`,
      );
      if (found.rows.length === 0)
        throw new NotFoundException({ error: 'not_found', field });
    }
  }

  /** The generic writer also serves kontierung and the appropriation of the
   * result, without a nested commit. */
  async createInTransaction(
    tx: DbExecutor,
    dto: CreateBookingDto,
    actor: string,
    /** Only the server clears older fractions of a cent. */
    allowFraction = false,
  ): Promise<string> {
    assertType(dto.type);
    const lifecycle = assertCreatableStatus(dto.status);
    if (lifecycle === 'posted')
      throw new ConflictException({ error: 'use_period_lock' });
    const amount = parseAmount(dto);
    if (!allowFraction) assertWholeCents(amount, 'amount');
    const coaId = dto.coa_id ?? null;
    const counterCoaId = dto.counter_coa_id ?? null;

    const id = randomUUID();
    const fields = taxInput(
      dto.type === 'bank'
        ? {
            tax_rate_status: 'not-applicable',
            input_tax_deduction: 'not-applicable',
            ...dto,
          }
        : dto,
      undefined,
      dto.tax_date ?? dto.booking_date ?? null,
    );
    assertExplicitTaxDate(fields, dto.tax_date ?? null);
    assertStatedReason(fields);
    const postingKind =
      dto.posting_kind ?? (dto.type === 'bank' ? 'payment' : 'manual');
    const taxAmount =
      parseOptionalAmount({
        tax_amount_eur: dto.tax_amount_eur,
        tax_amount: dto.tax_amount,
      }) ?? calculatedTax(fields, amount);
    if (isNoVatPurchaseFields(fields) && taxAmount !== 0)
      throw new BadRequestException({ error: 'unexpected_tax_without_rate' });
    await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);

    if (dto.parent_booking_id) {
      await assertWorkflowRecordActive(tx, 'booking', dto.parent_booking_id);
      const parent = await tx.execute(
        sql`select id,type from bookings where id = ${dto.parent_booking_id} and tenant_id = ${tenantId()} for update`,
      );
      if (parent.rows.length === 0) {
        throw new NotFoundException({ error: 'not_found' });
      }
      if ((parent.rows[0] as { type: string }).type === 'bank') {
        await this.assertBankChild(tx, dto.parent_booking_id, {
          ...fields,
          type: dto.type,
          amount,
          tax_amount: taxAmount,
          currency: dto.currency ?? 'EUR',
          coa_id: coaId,
          counter_coa_id: counterCoaId,
          posting_kind: postingKind,
          booking_date: dto.booking_date,
          tax_date: dto.tax_date ?? null,
        });
      }
    }
    await this.assertReferences(tx, dto);
    await assertDraftFits(tx, tenantId(), {
      ...fields,
      type: dto.type,
      posting_kind: postingKind,
      currency: dto.currency ?? 'EUR',
      amount,
      tax_amount: taxAmount,
      booking_date: dto.booking_date,
      tax_date: dto.tax_date ?? null,
      coa_id: coaId,
      counter_coa_id: counterCoaId,
    });
    await tx.execute(
      sql`insert into bookings (id, tenant_id, type, parent_booking_id, booking_date, tax_date,
            coa_id, counter_coa_id, tax_amount, amount, currency,
            ${taxInsertColumns}, posting_kind,
            contact_id, category_id, document_number, foreign_iban, notes, rationale, status, posted_at)
          values (${id}, ${tenantId()}, ${dto.type}, ${dto.parent_booking_id ?? null}, ${dto.booking_date},
            ${dto.tax_date ?? null}, ${coaId}, ${counterCoaId},
            ${taxAmount},
            ${amount}, ${dto.currency ?? 'EUR'},
            ${taxInsertValues(fields)}, ${postingKind},
            ${dto.contact_id ?? null},
            ${dto.category_id ?? null}, ${dto.document_number ?? ''},
            ${dto.foreign_iban ?? ''}, ${dto.notes ?? ''}, ${dto.rationale ?? ''},
            'draft', null)`,
    );
    if (dto.document_id) {
      await assertWorkflowRecordActive(tx, 'document', dto.document_id);
      const original = await tx.execute(
        sql`select id from documents where tenant_id=${tenantId()} and id=${dto.document_id} for share`,
      );
      if (!original.rows.length)
        throw new NotFoundException({ error: 'not_found' });
      const liabilityBefore = await liabilityBalances(tx, tenantId(), {
        documentIds: [dto.document_id],
      });
      await tx.execute(
        sql`insert into booking_documents(tenant_id,booking_id,document_id) values(${tenantId()},${id},${dto.document_id})`,
      );
      assertLiabilityBalancesKept(
        liabilityBefore,
        await liabilityBalances(tx, tenantId(), {
          documentIds: [dto.document_id],
        }),
        'link',
        id,
      );
    }
    await writeAudit(tx, {
      actor,
      action: 'booking.create',
      entity: 'booking',
      entityId: id,
      after: { id, type: dto.type, status: 'draft', amount },
    });
    if (dto.sphere) await writeInitialSphere(tx, id, dto.sphere, actor);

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
    return id;
  }

  async update(
    id: string,
    dto: import('./dto').UpdateBookingDto,
    actor: string,
  ): Promise<WrittenBookingShape> {
    if (dto.status === 'posted')
      throw new ConflictException({ error: 'use_period_lock' });
    await this.databaseService.transaction(
      async (tx) => {
        const header = await this.fetchHeader(id, tx, true);
        if (!header) throw new NotFoundException({ error: 'not_found' });
        await this.assertOrdinaryDraft(tx, header);
        if (header.status !== 'draft') {
          throw new ConflictException({ error: 'not_draft' });
        }
        // Ausgeglichene Verbindlichkeit: Summen beider Seiten bleiben fest.
        const liabilityBefore = await liabilityBalances(tx, tenantId(), {
          bookingIds: [id],
        });
        const current = mapBase(header);
        if (dto.type !== undefined) assertType(dto.type);
        if (
          dto.status !== undefined &&
          dto.status !== 'draft' &&
          dto.status !== 'posted'
        ) {
          throw new BadRequestException({ error: 'bad_request' });
        }
        const amount =
          parseOptionalAmount({
            amount_eur: dto.amount_eur,
            amount: dto.amount,
          }) ?? current.amount;
        const coaId = dto.coa_id === undefined ? current.coa_id : dto.coa_id;
        const counterCoaId =
          dto.counter_coa_id === undefined
            ? current.counter_coa_id
            : dto.counter_coa_id;

        const bookingDate = dto.booking_date ?? current.booking_date;
        const taxDate =
          dto.tax_date === undefined ? current.tax_date : dto.tax_date;
        const fields = taxInput(
          dto,
          readTaxFields(header),
          taxDate ?? isoDate(bookingDate),
        );
        // A legacy draft that already lacks the date keeps accepting edits
        // that leave tax facts and dates alone; the period preview still
        // blocks it until the date is supplied.
        const touchesTax =
          dto.tax_date !== undefined ||
          dto.booking_date !== undefined ||
          TAX_FIELD_NAMES.some(
            (name) => (dto as Record<string, unknown>)[name] !== undefined,
          );
        if (
          touchesTax ||
          !missingTaxDateIssue(readTaxFields(header), current.tax_date)
        )
          assertExplicitTaxDate(fields, taxDate);
        if (touchesTax) assertStatedReason(fields);
        const stored = readTaxFields(header);
        if (
          fields.tax_category !== stored.tax_category ||
          fields.tax_subcase !== stored.tax_subcase
        )
          await this.assertCaseFits(tx, fields, bookingDate);
        await this.assertReferences(tx, dto);
        const taxAmount =
          parseOptionalAmount({
            tax_amount_eur: dto.tax_amount_eur,
            tax_amount: dto.tax_amount,
          }) ??
          (dto.amount_eur !== undefined ||
          dto.amount !== undefined ||
          dto.tax_rate !== undefined
            ? calculatedTax(fields, amount)
            : current.tax_amount);
        if (isNoVatPurchaseFields(fields) && taxAmount !== 0)
          throw new BadRequestException({
            error: 'unexpected_tax_without_rate',
          });
        const postingKind = dto.posting_kind ?? current.posting_kind;
        // A stored contradiction stays readable and its notes stay editable;
        // whoever changes what it books has to make it fit.
        if (
          touchesTax ||
          amount !== current.amount ||
          taxAmount !== current.tax_amount ||
          coaId !== current.coa_id ||
          counterCoaId !== current.counter_coa_id ||
          postingKind !== current.posting_kind ||
          (dto.type ?? current.type) !== current.type
        )
          await assertDraftFits(tx, tenantId(), {
            ...fields,
            type: dto.type ?? current.type,
            posting_kind: postingKind,
            currency: dto.currency ?? current.currency,
            amount,
            tax_amount: taxAmount,
            booking_date: isoDate(bookingDate),
            tax_date: taxDate,
            coa_id: coaId,
            counter_coa_id: counterCoaId,
          });
        if (current.parent_booking_id) {
          await assertWorkflowRecordActive(
            tx,
            'booking',
            current.parent_booking_id,
          );
          const parent = await tx.execute(
            sql`select type from bookings where tenant_id=${tenantId()} and id=${current.parent_booking_id}::uuid for update`,
          );
          if ((parent.rows[0] as { type: string } | undefined)?.type === 'bank')
            await this.assertBankChild(
              tx,
              current.parent_booking_id,
              {
                ...fields,
                id,
                type: dto.type ?? current.type,
                amount,
                tax_amount: taxAmount,
                currency: dto.currency ?? current.currency,
                coa_id: coaId,
                counter_coa_id: counterCoaId,
                posting_kind: postingKind,
                booking_date: bookingDate,
                tax_date: taxDate,
              },
              id,
            );
        }
        if (current.type === 'bank') {
          const used = await readBankAllocation(tx, tenantId(), id);
          if (
            !used.unused &&
            (amount !== current.amount ||
              (dto.currency ?? current.currency) !== current.currency ||
              coaId !== current.coa_id ||
              (dto.type ?? current.type) !== 'bank')
          )
            throw new ConflictException({ error: 'bank_source_in_use' });
        }

        const updated = await tx.execute(
          sql`update bookings set type = ${dto.type ?? current.type},
          booking_date = ${bookingDate},
          tax_date = ${dto.tax_date === undefined ? header.tax_date : dto.tax_date},
          coa_id = ${coaId},
          counter_coa_id = ${counterCoaId},
          ${taxAssignments(fields)},
          tax_amount = ${taxAmount},
          posting_kind = ${postingKind},
          amount = ${amount}, currency = ${dto.currency ?? current.currency},
          contact_id = ${dto.contact_id === undefined ? current.contact_id : dto.contact_id},
          category_id = ${dto.category_id === undefined ? current.category_id : dto.category_id},
          document_number = ${dto.document_number ?? current.document_number},
          foreign_iban = ${dto.foreign_iban ?? current.foreign_iban},
          notes = ${dto.notes ?? current.notes},
          rationale = ${dto.rationale ?? current.rationale},
          status = 'draft', posted_at = null,
          updated_at = now() where id = ${id} and tenant_id = ${tenantId()} returning *`,
        );
        assertLiabilityBalancesKept(
          liabilityBefore,
          await liabilityBalances(tx, tenantId(), { bookingIds: [id] }),
          'update',
          id,
        );
        await writeAudit(tx, {
          actor,
          action: 'booking.update',
          entity: 'booking',
          entityId: id,
          before: header,
          after: updated.rows[0],
        });
      },
      { actor },
    );
    return this.written(id);
  }

  /** Individual posting is closed; only period lock may post new rows. */
  post(id: string, actor: string): Promise<RetainedBookingShape> {
    void id;
    void actor;
    throw new ConflictException({ error: 'use_period_lock' });
  }

  /** Physische Löschung eines nie festgeschriebenen Entwurfs. */
  async delete(id: string, actor: string): Promise<WorkflowDeleteResult> {
    return this.databaseService.transaction(
      async (tx) => {
        const header = await this.fetchHeader(id, tx, true);
        if (!header) throw new NotFoundException({ error: 'not_found' });
        const reversal = await deleteReversalDraft(tx, tenantId(), id, actor);
        if (reversal) return reversal;
        await this.assertOrdinaryDraft(tx, header);
        // Die Verbindlichkeit bleibt, solange ihr Ausgleich besteht. Den
        // Ausgleich selbst zu löschen öffnet sie wieder (Rückweg).
        const bookingId = id.toLowerCase();
        for (const balance of await liabilityBalances(tx, tenantId(), {
          bookingIds: [id],
        }))
          if (
            liabilitySettled(balance) &&
            balance.credit_ids.includes(bookingId) &&
            !balance.payment_ids.includes(bookingId)
          )
            throw liabilitySettledConflict(balance, 'delete', id);
        return deleteWorkflowRecord(tx, 'booking', id, actor);
      },
      { actor },
    );
  }

  /**
   * Storno per Generalumkehr (P0-04): nur `posted`, nur bei offener
   * Storno-Periode. Erzeugt eine verknüpfte Gegenbuchung (Betrag negiert)
   * als geschützten Entwurf. Den Tag bestimmt `reversalDay`.
   * Ursprünge bleiben bis zur Periodenfestschreibung unverändert.
   */
  async reverse(
    id: string,
    actor: string,
    reason = '',
    date?: string,
  ): Promise<RetainedBookingShape & { reversal: ReversalDay }> {
    const created = await this.databaseService.transaction(
      async (tx) => {
        const linked = await tx.execute(
          sql`select 1 from profit_appropriation_bookings
            where tenant_id = ${tenantId()} and booking_id = ${id} limit 1`,
        );
        if (linked.rows.length)
          throw new ConflictException({ error: 'use_appropriation_reversal' });
        return this.reverseInTransaction(tx, id, actor, reason, date);
      },
      { actor, reason },
    );
    return { ...(await this.detail(created.id)), reversal: created.day };
  }

  /** Protected reversal draft inside the caller's transaction. */
  async reverseInTransaction(
    tx: DbExecutor,
    id: string,
    actor: string,
    reason: string,
    requested?: string,
  ): Promise<{ id: string; day: ReversalDay }> {
    if (reason.trim().length < 10)
      throw new BadRequestException({ error: 'reversal_reason_required' });
    const header = await this.fetchHeader(id, tx, true);
    if (!header) throw new NotFoundException({ error: 'not_found' });
    if (header.status !== 'posted') {
      throw new ConflictException({ error: 'not_posted' });
    }
    if (header.type !== 'entry')
      throw new ConflictException({ error: 'use_entry_reversal' });
    if (header.tax_source_booking_id)
      throw new ConflictException({ error: 'use_tax_source_reversal' });
    const current = mapBase(header);
    const childRes = await tx.execute(
      sql`select bookings.*, ${capitalDisplayProjection} from bookings where parent_booking_id = ${id} and tenant_id = ${tenantId()} and tax_source_booking_id is null and ${workflowRecordFilter('booking', sql`bookings.id`)} order by created_at asc for update`,
    );
    const children = childRes.rows as BookingRow[];
    // Invoice components and applied bank receipts must use their subledger
    // correction/refund workflow, never detach a generic negative pair.
    const sources = [header, ...children];
    const pending = await tx.execute(sql`select id from bookings
          where tenant_id=${tenantId()} and reversal_of in (${sql.join(
            sources.map((source) => sql`${source.id}::uuid`),
            sql`, `,
          )}) limit 1`);
    if (pending.rows.length)
      throw new ConflictException({ error: 'reversal_exists' });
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
      if (child.status !== 'posted' || child.type !== 'entry') {
        throw new ConflictException({ error: 'child_not_posted' });
      }
    }
    const locked = await lockedPeriods(tx, tenantId());
    const chosen = reversalDay(
      locked,
      sources.map((source) => isoDate(source.booking_date)).sort()[
        sources.length - 1
      ],
      requested,
    );
    const day = chosen.date;
    // On the same day the reversal also belongs to the same tax period.
    const taxDay = (source: {
      booking_date: string;
      tax_date: string | null;
    }) =>
      isoDate(source.booking_date) === day &&
      !locked.has((source.tax_date ?? day).slice(0, 7))
        ? (source.tax_date ?? day)
        : day;
    const journalGroupId = randomUUID();
    const reverseOne = async (
      source: Omit<BookingShape, 'status' | 'entries' | 'documents'>,
      newParentId: string | null,
      taxSourceId: string | null = null,
    ): Promise<string> => {
      assertPostable(source.coa_id, source.counter_coa_id, source.amount);
      const revId = randomUUID();
      await tx.execute(
        sql`insert into bookings (id, tenant_id, type, parent_booking_id, booking_date, tax_date,
              coa_id, counter_coa_id, tax_amount, amount, currency,
              ${taxInsertColumns}, posting_kind,
              contact_id, category_id, document_number, foreign_iban, notes,
              status, posted_at, reversal_of, tax_source_booking_id,
              journal_draft_version, journal_group_id)
            values (${revId}, ${tenantId()}, ${source.type}, ${newParentId}, ${day},
              ${taxDay(source)}, ${source.coa_id}, ${source.counter_coa_id},
              ${-source.tax_amount}, ${-source.amount},
              ${source.currency}, ${taxInsertValues(source)}, ${source.posting_kind},
              ${source.contact_id}, ${source.category_id},
              ${source.document_number}, ${source.foreign_iban},
              ${source.notes === '' ? 'Storno' : `Storno: ${source.notes}`},
              'draft', null, ${source.id}, ${taxSourceId},
              'period-lock-v1', ${journalGroupId})`,
      );
      await writeAudit(tx, {
        actor,
        action: 'booking.reversal.draft',
        entity: 'booking',
        entityId: revId,
        reason,
        before: source,
        after: {
          id: revId,
          reversal_of: source.id,
          status: 'draft',
          journal_draft_version: 'period-lock-v1',
          journal_group_id: journalGroupId,
          tax_source_booking_id: taxSourceId,
        },
      });
      await tx.execute(
        sql`insert into booking_documents (booking_id, document_id, tenant_id)
            select ${revId}, document_id, tenant_id from booking_documents
            where booking_id = ${source.id} and tenant_id = ${tenantId()}`,
      );
      if (!taxSourceId) {
        // Reverse the persisted tax legs exactly, not a newly calculated
        // account plan. Their originals remain posted until period lock.
        const components = await tx.execute(sql`select * from bookings
              where tenant_id=${tenantId()} and tax_source_booking_id=${source.id}::uuid
              order by id for update`);
        for (const component of components.rows as BookingRow[]) {
          if (component.status !== 'posted' || component.reversed_by)
            throw new ConflictException({
              error: 'tax_component_reversal_source_invalid',
            });
          const componentParent = source.tax_category?.startsWith('rc-')
            ? null
            : newParentId;
          await reverseOne(mapBase(component), componentParent, revId);
        }
        // Only manual core tax cases carry tax legs. Payments, capital and
        // exchange differences have none; their component plan is empty by
        // design and must not block the reversal.
        const carriesComponents =
          components.rows.length > 0 ||
          (source.posting_kind === 'manual' &&
            [
              'domestic-sale',
              'domestic-purchase',
              'rc-incoming-eu-service',
              'rc-incoming-foreign-service',
            ].includes(source.tax_category ?? ''));
        if (
          carriesComponents &&
          !(await taxComponentsValid(tx, tenantId(), revId))
        )
          throw new ConflictException({
            error: 'tax_components_incomplete',
          });
      }
      return revId;
    };
    const createdHeaderId = await reverseOne(current, null);
    for (const child of children) {
      await reverseOne(mapBase(child), createdHeaderId);
    }
    return { id: createdHeaderId, day: chosen };
  }

  /** Split-Kind anlegen (erbt Datum vom Bank-Kopf, wenn keins mitkommt). */
  async addEntry(
    parentId: string,
    dto: import('./dto').CreateBookingEntryDto,
    actor: string,
  ): Promise<RetainedBookingShape> {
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
   * SKR + Steuer einer geeigneten festgeschriebenen Buchung desselben
   * Empfängers. Es gibt keinen Fallback auf die letzte beliebige Buchung:
   * ohne belastbare Grundlage bleibt der Vorschlag leer und nennt den Grund.
   * Die kompatible Antwortform des bestehenden Vertrags bleibt erhalten;
   * `source` und `missing` sind additive, begründende Felder.
   */
  async suggest(bankId: string): Promise<SuggestShape> {
    await assertWorkflowRecordActive(this.db, 'booking', bankId);
    const bank = await this.fetchHeader(bankId);
    if (!bank) throw new NotFoundException({ error: 'not_found' });
    if (bank.type !== 'bank') {
      throw new BadRequestException({ error: 'bad_request' });
    }
    const iban = str(bank.foreign_iban);
    const contactId = bank.contact_id === null ? null : String(bank.contact_id);
    // Nur geeignete Quellen: festgeschrieben, nicht storniert, echte
    // Journalbuchung, ohne technische Steuer-/Rechnungsrollen und mit
    // vollständiger Steuerzuordnung. Entwürfe und technische Komponenten
    // taugen nicht als Kontierungsvorlage.
    let history: BookingRow | null = null;
    let source: SuggestShape['source'] = null;
    const eligible = sql`select * from bookings where tenant_id = ${tenantId()}
      and ${workflowRecordFilter('booking', sql`bookings.id`)}
      and status = 'posted' and reversal_of is null and reversed_by is null
      and parent_booking_id is null and invoice_id is null and invoice_payment_id is null
      and invoice_correction_id is null and tax_source_booking_id is null
      and posting_kind not like 'invoice-%' and posting_kind not in ('payment','import','manual-tax')
      and coalesce(tax_category,'') <> ''`;
    if (iban !== '') {
      const res = await this.db.execute(
        sql`${eligible} and foreign_iban = ${iban} order by booking_date desc, created_at desc limit 1`,
      );
      history = (res.rows as BookingRow[])[0] ?? null;
      if (history)
        source = {
          kind: 'iban',
          id: String(history.id),
          label: `Gleiche IBAN wie Buchung ${history.document_number || history.id}`,
        };
    }
    if (!history && contactId !== null) {
      const res = await this.db.execute(
        sql`${eligible} and contact_id = ${contactId} order by booking_date desc, created_at desc limit 1`,
      );
      history = (res.rows as BookingRow[])[0] ?? null;
      if (history)
        source = {
          kind: 'contact',
          id: String(history.id),
          label: `Gleicher Kontakt wie Buchung ${history.document_number || history.id}`,
        };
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
      ...taxInput({}, undefined, isoDate(bank.booking_date)),
      tax_rate: null,
      document_number: '',
      amount,
      amount_eur: toEur(amount),
      entries: [],
      source: null,
      missing: 'keine_belastbare_grundlage',
    };
    if (!history) {
      fallback.document_number = receiptNumber;
      return fallback;
    }
    const taxFields = readTaxFields(history);
    // Ohne vollständige Steuerzuordnung ist die Historie keine Vorlage.
    if (
      taxFields.tax_category === null ||
      taxFields.tax_category.trim() === ''
    ) {
      fallback.document_number = receiptNumber;
      fallback.missing = 'historische_quelle_ohne_steuerfall';
      return fallback;
    }
    const proposal: SuggestShape = {
      bank_id: bankId,
      coa_id: history.coa_id === null ? null : String(history.coa_id),
      ...taxFields,
      document_number: receiptNumber || str(history.document_number),
      amount,
      amount_eur: toEur(amount),
      entries: [],
      source,
      missing: null,
    };
    if (history.parent_booking_id !== null) {
      const sibRes = await this.db.execute(
        sql`select * from bookings where parent_booking_id = ${String(history.parent_booking_id)} and tenant_id = ${tenantId()} and ${workflowRecordFilter('booking', sql`bookings.id`)} order by created_at asc`,
      );
      proposal.entries = (sibRes.rows as BookingRow[]).map((s) => {
        const a = minorOf(s.amount);
        return {
          coa_id: s.coa_id === null ? null : String(s.coa_id),
          ...readTaxFields(s),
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
      await assertWorkflowRecordActive(tx, 'document', documentId);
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
      const liabilityBefore = await liabilityBalances(tx, tenantId(), {
        documentIds: [documentId],
      });
      await tx.execute(
        sql`insert into booking_documents (booking_id, document_id, tenant_id) values (${bookingId}, ${documentId}, ${tenantId()})`,
      );
      assertLiabilityBalancesKept(
        liabilityBefore,
        await liabilityBalances(tx, tenantId(), { documentIds: [documentId] }),
        'link',
        bookingId,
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
      await assertWorkflowRecordActive(tx, 'booking', bookingId);
      await assertWorkflowRecordActive(tx, 'document', documentId);
      const existing = await tx.execute(
        sql`select 1 from booking_documents where booking_id = ${bookingId} and document_id = ${documentId} and tenant_id = ${tenantId()} limit 1`,
      );
      if (existing.rows.length === 0) {
        throw new NotFoundException({ error: 'not_found' });
      }
      // Beleg verbindet Verbindlichkeit und Ausgleich. Entknüpfen einer Seite
      // öffnete die Verbindlichkeit erneut, während 3300 im Soll bleibt.
      const id = bookingId.toLowerCase();
      for (const balance of await liabilityBalances(tx, tenantId(), {
        documentIds: [documentId],
      }))
        if (
          liabilitySettled(balance) &&
          balance.credit > 0 &&
          (balance.credit_ids.includes(id) || balance.payment_ids.includes(id))
        )
          throw liabilitySettledConflict(balance, 'unlink', id);
      await tx.execute(
        sql`delete from booking_documents where booking_id = ${bookingId} and document_id = ${documentId} and tenant_id = ${tenantId()}`,
      );
      return { ok: true as const };
    });
  }

  private async removalDetails(
    record: BookingShape,
    tx: DbExecutor,
  ): Promise<RetainedBookingShape> {
    const [retained] = await this.removalDetailsBatch([record], tx);
    return retained;
  }

  /** One removal-state statement for all heads and their nested entries. */
  private async removalDetailsBatch(
    records: BookingShape[],
    tx: DbExecutor,
  ): Promise<RetainedBookingShape[]> {
    const ids: string[] = [];
    const collect = (record: BookingShape): void => {
      ids.push(record.id);
      record.entries.forEach(collect);
    };
    records.forEach(collect);
    const removals = await readWorkflowRemovals(tx, 'booking', ids);
    const retain = (record: BookingShape): RetainedBookingShape => ({
      ...record,
      ...workflowRemovalOf(removals, record.id),
      entries: record.entries.map(retain),
    });
    return records.map(retain);
  }

  // -- internals ----------------------------------------------------------

  private async assertOrdinaryDraft(tx: DbExecutor, row: BookingRow) {
    const protectedChildren = await tx.execute(sql`select id from bookings
      where tenant_id=${tenantId()} and journal_draft_version='period-lock-v1'
      and (parent_booking_id=${row.id}::uuid or tax_source_booking_id=${row.id}::uuid)
      limit 1`);
    if (row.journal_draft_version != null || protectedChildren.rows.length)
      throw new ConflictException({ error: 'generated_draft_immutable' });
  }

  private async fetchHeader(
    id: string,
    exec: RawDb = this.db,
    lock = false,
  ): Promise<BookingRow | null> {
    // Every row-locking caller uses the same order as posting and DB guards.
    if (lock) {
      await exec.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      await assertWorkflowRecordActive(exec, 'booking', id);
    }
    const result = await exec.execute(
      sql`select bookings.*, ARRAY(select c.id from bookings c where c.tenant_id=bookings.tenant_id and c.tax_source_booking_id=bookings.id and ${workflowRecordFilter('booking', sql`c.id`)} order by c.id) as tax_component_ids, ${capitalDisplayProjection} from bookings where id = ${id} and tenant_id = ${tenantId()} ${lock ? sql`for update` : sql``}`,
    );
    await addBankLifecycles(exec, tenantId(), result.rows as BookingRow[]);
    return (result.rows as BookingRow[])[0] ?? null;
  }

  private async detail(id: string): Promise<RetainedBookingShape> {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      return this.detailInTransaction(tx, id);
    });
  }

  private async detailInTransaction(
    tx: DbExecutor,
    id: string,
  ): Promise<RetainedBookingShape> {
    const header = await this.fetchHeader(id, tx);
    if (!header) throw new NotFoundException({ error: 'not_found' });
    const childRes = await tx.execute(
      sql`select bookings.*, ARRAY(select c.id from bookings c where c.tenant_id=bookings.tenant_id and c.tax_source_booking_id=bookings.id and ${workflowRecordFilter('booking', sql`c.id`)} order by c.id) as tax_component_ids, ${capitalDisplayProjection} from bookings where parent_booking_id = ${id} and tenant_id = ${tenantId()} and ${workflowRecordFilter('booking', sql`bookings.id`)} order by created_at asc`,
    );
    await addBankLifecycles(tx, tenantId(), childRes.rows as BookingRow[]);
    const docRes = await tx.execute(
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
    validateCapitalDisplay([header, ...(childRes.rows as BookingRow[])]);
    return this.removalDetails(
      withChildren(mapBase(header), childRes.rows as BookingRow[], documents),
      tx,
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
        and ${workflowRecordFilter('booking', sql`b.id`)}
        and b.invoice_id is null and b.invoice_payment_id is null and b.invoice_correction_id is null
        and b.journal_draft_version is null and b.reversal_of is null and b.tax_source_booking_id is null
        and b.posting_kind not like 'invoice-%'
        and b.parent_booking_id is null and b.amount = ${amount} and b.amount <> 0 and b.currency = ${currency}
        and ((btrim(${iban}) <> '' and b.foreign_iban = ${iban}) or (${contact}::uuid is not null and b.contact_id = ${contact}::uuid))
        and (${iban} = '' or b.foreign_iban = '' or b.foreign_iban = ${iban})
        and (${contact}::uuid is null or b.contact_id is null or b.contact_id = ${contact}::uuid)
        and b.booking_date between (${date}::date - interval '3 days') and (${date}::date + interval '3 days')
        and not exists (select 1 from bookings c where c.tenant_id = b.tenant_id and c.parent_booking_id = b.id and ${workflowRecordFilter('booking', sql`c.id`)})
        and not exists (select 1 from invoice_payments p where p.tenant_id = b.tenant_id and p.booking_id = b.id)
      order by b.id limit 2 for update`);
    if (candidates.rows.length !== 1) return;
    const candidate = (candidates.rows[0] as { id: string }).id;
    const bankId = type === 'entry' ? candidate : id;
    const entryId = type === 'entry' ? id : candidate;
    // Implicit matching is best effort, but may not bypass explicit eligibility.
    const eligible = await bankEntryCandidates(tx, tenantId(), bankId);
    if (!eligible.items.some((item) => item.id === entryId)) return;
    await tx.execute(sql`update bookings set parent_booking_id = ${type === 'entry' ? candidate : id}, updated_at = now()
      where id = ${type === 'entry' ? id : candidate} and tenant_id = ${tenantId()} and status = 'draft'`);
  }
}
