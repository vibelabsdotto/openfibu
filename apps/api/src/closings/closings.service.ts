import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { readDocumentOriginal } from '../documents/document-storage';
import { DatabaseService } from '../database/database.service';
import type { DbExecutor } from '../common/audit';
import { currentTenant, tenantId } from '../common/tenant';
import {
  assertWorkflowRecordActive,
  readWorkflowRemoval,
  removeWorkflowRecord,
  workflowRecordFilter,
} from '../common/workflow-removal';
import { classifyAccount } from '../common/account-class';
import { bookingControls } from '../common/booking-evidence';
import {
  ordinaryAdvanceEvidence,
  validInvoiceOriginal,
} from '../common/invoice-source-evidence';
import {
  TAX_MODEL_VERSION,
  taxRuleVersionForRows,
  taxRuleVersionSetSupported,
} from '../common/tax-cases';
import { BilanzService } from '../bilanz/bilanz.service';
import { readMonthlyTaxReport } from '../invoices/monthly-services/reporting';
import { shapeRow, shapeRows } from '../ustva/row-shape';
import {
  DECISION_KINDS,
  type ClosingDecisionDto,
  type ClosingEventDto,
  type CreateClosingDto,
  type ListClosingsDto,
} from './dto';

const CALCULATOR_VERSION = 'skr04-pair-ledger-close-v4-tax-components';
const MAX_BYTES = 25 * 1024 * 1024;
interface SourceRow extends Record<string, unknown> {
  id: string;
}
interface Sources {
  bookings: SourceRow[];
  drafts: SourceRow[];
  accounts: Array<
    SourceRow & { number: string; name: string; framework: string }
  >;
  invoices: SourceRow[];
  invoice_items: SourceRow[];
  invoice_corrections: SourceRow[];
  asset_disposals: SourceRow[];
  assets: SourceRow[];
  depreciations: Record<string, unknown>[];
  asset_categories: SourceRow[];
  document_links: Array<{
    booking_id: string;
    document_id: string;
    tenant_id: string;
  }>;
  documents: SourceRow[];
}
interface Blocker {
  code: string;
  action: string;
  ids?: string[];
}
interface Original {
  document_id: string;
  content_sha256: string;
  bytes: number;
  content_base64: string;
  metadata: Record<string, unknown>;
}
interface Snapshot extends Record<string, unknown> {
  year: number;
  tenant_id: string;
  sources: Sources;
  decisions: ClosingDecisionDto[];
  blocking_issues: Blocker[];
  originals: Array<Omit<Original, 'content_base64'>>;
}
export interface ClosingRecord {
  id: string;
  tenant_id: string;
  year: number;
  version: number;
  replaces_id: string | null;
  reason: string;
  created_by: string;
  created_at: string;
  snapshot: Snapshot;
  snapshot_hash: string;
  source_hash: string;
  source_booking_ids: string[];
  status: 'prepared' | 'approved_preparation' | 'rejected';
  documents: Array<Omit<Original, 'content_base64'>>;
  events: Array<{
    id: string;
    type: 'approved_preparation' | 'rejected';
    document_id: string;
    created_at: string;
    reference: string;
    note: string;
    created_by: string;
  }>;
}
const projection = sql`c.*,
 coalesce((select jsonb_agg(to_jsonb(e) order by e.created_at,e.id) from closing_events e where e.tenant_id=c.tenant_id and e.closing_id=c.id),'[]'::jsonb) as events,
 coalesce((select jsonb_agg(to_jsonb(d)-'content_base64' order by d.document_id) from closing_documents d where d.tenant_id=c.tenant_id and d.closing_id=c.id),'[]'::jsonb) as documents,
 coalesce((select array_agg(s.booking_id order by s.booking_id) from closing_sources s where s.tenant_id=c.tenant_id and s.closing_id=c.id),array[]::uuid[]) as source_booking_ids`;
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value))
    return '[' + value.map(canonicalJson).join(',') + ']';
  const row = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(row)
      .sort()
      .filter((k) => row[k] !== undefined)
      .map((k) => JSON.stringify(k) + ':' + canonicalJson(row[k]))
      .join(',') +
    '}'
  );
}
const hash = (value: unknown) =>
  createHash('sha256').update(canonicalJson(value)).digest('hex');
const safe = (n: number) => {
  if (!Number.isSafeInteger(n)) throw new RangeError('unsafe_money_amount');
  return n;
};
function record(row: ClosingRecord): ClosingRecord {
  return {
    ...row,
    created_at: new Date(row.created_at).toISOString(),
    status: row.events.at(-1)?.type ?? 'prepared',
  };
}
@Injectable()
export class ClosingsService {
  constructor(private readonly database: DatabaseService) {}
  async list(query: ListClosingsDto) {
    const { page = 1, limit = 25 } = query;
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset))
      throw new BadRequestException({ error: 'bad_request' });
    const where = [
      sql`c.tenant_id=${tenantId()}`,
      workflowRecordFilter('closing', sql`c.id`, query.archived === 'true'),
    ];
    if (query.year !== undefined) where.push(sql`c.year=${query.year}`);
    const result = await this.database.db
      .execute(sql`with matching as (select ${projection} from closing_records c where ${sql.join(where, sql` and `)}),
   page_rows as (select * from matching order by created_at desc,id desc limit ${limit} offset ${offset})
   select (select count(*) from matching) as total,coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at desc,p.id desc) from page_rows p),'[]'::jsonb) as data`);
    const row = result.rows[0] as { total: string; data: ClosingRecord[] };
    return {
      data: await Promise.all(
        row.data.map(async (item) => ({
          ...record(item),
          ...(await readWorkflowRemoval(this.database.db, 'closing', item.id)),
        })),
      ),
      total: Number(row.total),
      page,
      limit,
    };
  }
  get(id: string) {
    return this.getFrom(this.database.db, id);
  }
  async remove(id: string) {
    this.owner();
    return this.mutate(
      (tx) => removeWorkflowRecord(tx, 'closing', id, currentTenant().email),
      'Aus dem aktiven Abschlussworkflow entfernt; Originalstand bleibt erhalten.',
    );
  }
  async document(id: string, documentId: string) {
    await this.get(id);
    const result = await this.database.db.execute(
      sql`select content_base64,content_sha256,bytes from closing_documents where tenant_id=${tenantId()} and closing_id=${id} and document_id=${documentId}`,
    );
    const row = result.rows[0] as
      Pick<Original, 'content_base64' | 'content_sha256' | 'bytes'> | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    const content = Buffer.from(row.content_base64, 'base64');
    if (
      content.length !== row.bytes ||
      createHash('sha256').update(content).digest('hex') !== row.content_sha256
    )
      throw new ConflictException({ error: 'closing_evidence_invalid' });
    return { content, hash: row.content_sha256 };
  }
  async create(dto: CreateClosingDto): Promise<ClosingRecord> {
    this.owner();
    return this.mutate(async (tx) => {
      await this.lock(tx, dto.year);
      const latest = await this.latest(tx, dto.year);
      // An archived predecessor is retained ancestry, not a workflow target.
      // Never filter or renumber the immutable version chain.
      const previous = dto.replaces_id
        ? await this.getFrom(tx, dto.replaces_id)
        : null;
      if (
        (latest && previous?.id !== latest.id) ||
        (!latest && previous) ||
        (previous && previous.year !== dto.year)
      )
        throw new ConflictException({ error: 'closing_version_conflict' });
      const result = await this.calculate(tx, dto.year, dto.decisions ?? []);
      const id = randomUUID();
      await tx.execute(sql`insert into closing_records(id,tenant_id,year,version,replaces_id,reason,created_by,snapshot,snapshot_hash,source_hash)
    values(${id},${tenantId()},${dto.year},${(previous?.version ?? 0) + 1},${previous?.id ?? null},${dto.reason},${currentTenant().email},${JSON.stringify(result.snapshot)}::jsonb,${hash(result.snapshot)},${result.sourceHash})`);
      if (result.snapshot.sources.bookings.length)
        await tx.execute(sql`insert into closing_sources(tenant_id,closing_id,booking_id)
    select ${tenantId()}::uuid,${id}::uuid,value::uuid from jsonb_array_elements_text(${JSON.stringify(result.snapshot.sources.bookings.map((b) => b.id))}::jsonb)`);
      for (const original of result.originals)
        await this.storeOriginal(tx, id, original);
      return this.getFrom(tx, id);
    }, dto.reason);
  }
  async addEvent(id: string, dto: ClosingEventDto): Promise<ClosingRecord> {
    this.owner();
    return this.mutate(async (tx) => {
      const identity = await this.getFrom(tx, id);
      await this.lock(tx, identity.year);
      await assertWorkflowRecordActive(tx, 'closing', id);
      const closing = await this.getFrom(tx, id);
      if (closing.events.length)
        throw new ConflictException({ error: 'closing_event_conflict' });
      if (dto.type === 'approved_preparation') {
        const capture = closing.snapshot.booking_capture as
          | {
              lifecycle_version?: unknown;
              bookings?: unknown;
              approval_blocking_ids?: unknown;
            }
          | undefined;
        if (
          capture?.lifecycle_version !== 'bank-source-v2' ||
          closing.snapshot.calculator_version !== CALCULATOR_VERSION ||
          closing.snapshot.tax_model_version !== TAX_MODEL_VERSION ||
          !taxRuleVersionSetSupported(closing.snapshot.tax_rule_version)
        )
          throw new ConflictException({ error: 'closing_stale' });
        if (
          !Array.isArray(capture?.bookings) ||
          !Array.isArray(capture?.approval_blocking_ids)
        )
          throw new ConflictException({
            error: 'closing_capture_unverifiable',
          });
        if ((await this.latest(tx, closing.year))?.id !== id)
          throw new ConflictException({ error: 'closing_stale' });
        const current = await this.calculate(
          tx,
          closing.year,
          closing.snapshot.decisions,
        );
        if (
          current.sourceHash !== closing.source_hash ||
          hash(current.snapshot) !== closing.snapshot_hash
        )
          throw new ConflictException({ error: 'closing_stale' });
        if (current.snapshot.blocking_issues.length)
          throw new ConflictException({
            error: 'closing_blocked',
            blocking_issues: current.snapshot.blocking_issues,
          });
      }
      const original = await this.original(tx, dto.document_id);
      await this.storeOriginal(tx, id, original);
      await tx.execute(sql`insert into closing_events(id,tenant_id,closing_id,type,document_id,reference,note,created_by)
    values(${randomUUID()},${tenantId()},${id},${dto.type},${dto.document_id},${dto.reference},${dto.note},${currentTenant().email})`);
      return this.getFrom(tx, id);
    }, dto.note);
  }
  private owner() {
    if (currentTenant().role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
  }
  private async getFrom(tx: DbExecutor, id: string) {
    const result = await tx.execute(
      sql`select ${projection} from closing_records c where c.tenant_id=${tenantId()} and c.id=${id}`,
    );
    const row = result.rows[0] as ClosingRecord | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return {
      ...record(row),
      ...(await readWorkflowRemoval(tx, 'closing', id)),
    };
  }
  private async latest(tx: DbExecutor, year: number) {
    const result = await tx.execute(
      sql`select id from closing_records where tenant_id=${tenantId()} and year=${year} order by version desc limit 1`,
    );
    return result.rows[0] as { id: string } | undefined;
  }
  private async lock(tx: DbExecutor, year: number) {
    // Relation locks protect joined mutable catalogs and newly inserted rows,
    // including raw SQL writers. Acquire before the chain lock; never upgrade.
    await tx.execute(sql`select closing_lock_sources()`);
    await tx.execute(
      sql`lock table invoice_service_contracts, invoice_service_events, invoice_payments in share mode`,
    );
    await tx.execute(sql`select closing_lock(${tenantId()}::uuid,${year})`);
  }
  private async calculate(
    tx: DbExecutor,
    year: number,
    decisions: ClosingDecisionDto[],
  ) {
    const adapter = new Proxy(this.database, {
      get(_target, key) {
        if (key === 'db') return tx;
        throw new Error('closing_calculator_requires_transaction_adapter');
      },
    });
    const calculator = new BilanzService(adapter);
    const from = `${year}-01-01`,
      to = `${year}-12-31`;
    const opening = await calculator.trialBalance(`${year - 1}-12-31`);
    const trial = await calculator.trialBalance(to);
    const balance = await calculator.balanceSheet(to);
    const income = await calculator.incomeStatement(from, to);
    const reserve = await calculator.statutoryReserve(year);
    const assets = await calculator.assetRegister(year);
    const sourcesResult = await tx.execute(
      sql`select closing_live_sources(${tenantId()}::uuid,${year}) as sources, current_date::text as today`,
    );
    const { sources: liveSources, today } = sourcesResult.rows[0] as {
      sources: Sources;
      today: string;
    };
    // Later optional columns count only with a set value (see ustva/row-shape).
    const sources: Sources = {
      ...liveSources,
      bookings: shapeRows('bookings', liveSources.bookings),
      drafts: shapeRows('bookings', liveSources.drafts),
      documents: shapeRows('documents', liveSources.documents),
    };
    const monthly = await readMonthlyTaxReport(
      tx,
      { tenant_id: tenantId(), actor: currentTenant().email },
      from,
      to,
      'soll',
    );
    const controls = await bookingControls(tx, tenantId(), to);
    // The trial balance is cumulative. Prior-year unresolved sources and raw
    // bank captures remain relevant; future-only and foreign rows do not.
    const journalIds = new Set(
      [...sources.bookings, ...sources.drafts].map((b) => b.id),
    );
    const items = controls.items.filter(
      (item) => item.business_date <= to || journalIds.has(item.booking_id),
    );
    const relevantIds = new Set(items.map((item) => item.booking_id));
    const captureBlockers = controls.blocking_issues
      .map((issue) => ({
        ...issue,
        ids: issue.ids.filter((id) => relevantIds.has(id)),
      }))
      .filter((issue) => issue.ids.length > 0);
    const captureWarnings = controls.warning_issues
      .map((issue) => ({
        ...issue,
        ids: issue.ids.filter((id) => relevantIds.has(id)),
      }))
      .filter((issue) => issue.ids.length > 0);
    const captureSources = await tx.execute(
      sql`select closing_capture_sources(${tenantId()}::uuid,${year}) as capture`,
    );
    const { capture: persistent } = captureSources.rows[0] as {
      capture: {
        bookings: SourceRow[];
        allocation_inputs?: SourceRow[];
        policies: SourceRow[];
        reviews: Array<SourceRow & { document_id: string; booking_id: string }>;
        approval_blocking_ids: string[];
      };
    };
    persistent.bookings = shapeRows('bookings', persistent.bookings);
    if (Array.isArray(persistent.allocation_inputs))
      persistent.allocation_inputs = shapeRows(
        'bookings',
        persistent.allocation_inputs,
      );
    const advanceEvidence = await ordinaryAdvanceEvidence(tx, tenantId());
    // The retained SQL reader predates ordinary advances. Replace only its
    // missing-evidence verdict for proven, already posted technical legs.
    // Draft and bank-allocation deficiencies remain blockers.
    persistent.approval_blocking_ids = persistent.approval_blocking_ids.filter(
      (id) =>
        !advanceEvidence.has(id) ||
        !sources.bookings.some(
          (booking) =>
            booking.id === id &&
            booking.type === 'entry' &&
            ['posted', 'reversed'].includes(String(booking.status)),
        ),
    );
    // Only genuine deficiencies block approval. Retain a fail-closed diagnostic
    // if SQL finds a source the application did not classify.
    const explainedIds = new Set(captureBlockers.flatMap((issue) => issue.ids));
    const unexplainedIds = persistent.approval_blocking_ids.filter(
      (id) => !explainedIds.has(id),
    );
    if (unexplainedIds.length)
      captureBlockers.push({
        code: 'booking_source_unresolved',
        action:
          'Originalnachweis und tatsächliche Journalzuordnung der Quelle klären.',
        ids: unexplainedIds,
      });
    // Never fingerprint the evaluation clock. Warning dates and retained history
    // stay visible; no policy or per-source owner justification is required.
    const bookingCapture = {
      policy: persistent.policies.at(-1) ?? null,
      items,
      total: items.length,
      blocking_issues: captureBlockers,
      warning_issues: captureWarnings,
      ...persistent,
    };
    const mapping = {
      version: CALCULATOR_VERSION,
      framework: '04',
      taxonomy: null,
      accounts: sources.accounts.map((c) => ({
        id: c.id,
        number: c.number,
        name: c.name,
        framework: c.framework,
        ...classifyAccount(c.number),
      })),
    };
    const blockers: Blocker[] = [
      ...assets.reconciliation.blocking_issues,
      ...captureBlockers,
      ...monthly.blocking_issues.map((issue) => ({
        code: issue.reason,
        action:
          'Leistungsabschluss und Originalnachweise der Monatsrechnung klären.',
        ids: [issue.invoice_id, ...(issue.item_id ? [issue.item_id] : [])],
      })),
    ];
    const add = (code: string, action: string, ids?: string[]) =>
      blockers.push({ code, action, ...(ids?.length ? { ids } : {}) });
    if (to >= today)
      add(
        'fiscal_year_incomplete',
        'Erst nach dem tatsächlichen Geschäftsjahresende und vollständiger Erfassung freigeben.',
      );
    if (
      trial.totals.soll !== trial.totals.haben ||
      balance.aktiva.total !== balance.passiva.total
    )
      add(
        'journal_difference',
        'Fehlende oder falsche Journalpaare anhand der Originale berichtigen.',
      );
    if (trial.skipped_foreign)
      add(
        'foreign_currency_unconverted',
        'Belegte EUR-Bewertung buchen; Fremdwährung wird nicht als EUR angenommen.',
      );
    if (sources.drafts.length)
      add(
        'unposted_sources',
        'Offene Entwürfe prüfen und tatsächlich buchen oder begründet verwerfen.',
        sources.drafts.map((b) => b.id),
      );
    if (
      sources.accounts.some((c) => c.framework !== '04') ||
      new Set(sources.accounts.map((c) => c.number)).size !==
        sources.accounts.length
    )
      add(
        'mapping_review_required',
        'Ein eindeutiger SKR04-Kontenrahmen ist erforderlich.',
      );
    if (trial.accounts.some((a) => a.kind === 'neutral' && a.balance !== 0))
      add(
        'unclassified_balance',
        'Nicht zugeordnete Abschluss-/Statistikkonten fachlich abstimmen.',
      );
    if (
      opening.accounts.some(
        (a) => (a.kind === 'ertrag' || a.kind === 'aufwand') && a.balance !== 0,
      )
    )
      add(
        'opening_pnl_not_closed',
        'Vorjahres-Erfolgskonten und tatsächliche Abschluss-/Vortragsbuchungen prüfen; keine doppelte Übernahme erzeugen.',
      );
    const originals = new Map<string, Original>();
    const sortedDecisions = [...decisions].sort((a, b) =>
      a.kind.localeCompare(b.kind),
    );
    for (const d of sortedDecisions)
      if (!originals.has(d.document_id))
        originals.set(d.document_id, await this.original(tx, d.document_id));
    const expected: Record<string, number> = {
      opening: opening.totals.soll,
      carryforward: balance.aktiva.total,
      result: income.ergebnis,
      reserve: reserve.zufuehrung,
    };
    for (const kind of DECISION_KINDS) {
      const decision = sortedDecisions.find((d) => d.kind === kind);
      if (!decision)
        add(
          `decision_missing:${kind}`,
          `Zuständige Person muss ${kind} anhand eines archivierten Originals dokumentieren und eine neue Version vorbereiten.`,
        );
      else if (
        expected[kind] !== undefined &&
        decision.amount !== expected[kind]
      )
        add(
          `decision_amount_mismatch:${kind}`,
          `Betrag der Entscheidung mit dem berechneten Stand abstimmen: ${expected[kind]} Minor Units.`,
        );
    }
    for (const id of [
      ...new Set([
        ...sources.document_links.map((d) => d.document_id),
        ...persistent.reviews.map((e) => e.document_id),
        ...monthly.sources.flatMap((source) =>
          [source.contract, ...source.events].map((row) =>
            String((row as unknown as { document_id: string }).document_id),
          ),
        ),
      ]),
    ].sort()) {
      if (originals.has(id)) continue;
      try {
        originals.set(id, await this.original(tx, id));
      } catch (error) {
        if (
          error instanceof ConflictException ||
          error instanceof NotFoundException
        )
          add(
            'source_original_invalid',
            'Fehlendes, quarantänisiertes oder verändertes Original im Archiv klären.',
            [id],
          );
        else throw error;
      }
    }
    const validInvoiceOriginals = new Set<string>();
    for (const invoice of [
      ...sources.invoices,
      ...sources.invoice_corrections,
      ...monthly.sources.map((source) => source.invoice as SourceRow),
    ]) {
      const original = invoice.original_invoice_id
        ? sources.invoices.find(
            (source) =>
              source.id === invoice.original_invoice_id &&
              source.tenant_id === invoice.tenant_id,
          )
        : invoice;
      if (
        original &&
        validInvoiceOriginal(invoice, original) &&
        (original === invoice || validInvoiceOriginal(original))
      )
        validInvoiceOriginals.add(invoice.id);
      else
        add(
          'invoice_original_invalid',
          'Gespeicherte Rechnungs-/Korrekturoriginale und deren Hashes prüfen.',
          [invoice.id],
        );
    }
    const directDocuments = (booking: string) =>
      sources.document_links
        .filter((d) => d.booking_id === booking && originals.has(d.document_id))
        .map((d) => d.document_id);
    const componentResult =
      await tx.execute(sql`select b.id,b.tax_source_booking_id from bookings b
      join bookings source on source.tenant_id=b.tenant_id and source.id=b.tax_source_booking_id
      where b.tenant_id=${tenantId()} and b.type='entry' and b.status in ('posted','reversed')
        and b.booking_date<=${to}::date and b.posting_kind='manual-tax'
        and booking_tax_components_valid(source)`);
    const componentSources = new Map(
      (
        componentResult.rows as Array<{
          id: string;
          tax_source_booking_id: string;
        }>
      ).map((row) => [row.id, row.tax_source_booking_id]),
    );
    const sourceEvidence = sources.bookings.map((b) => {
      const taxSourceId = componentSources.get(b.id);
      const documentIds = [
        ...new Set([
          ...directDocuments(b.id),
          ...(taxSourceId ? directDocuments(taxSourceId) : []),
        ]),
      ];
      const invoiceId =
        (['invoice-revenue', 'invoice-vat'].includes(String(b.posting_kind)) ||
          advanceEvidence.has(b.id)) &&
        validInvoiceOriginals.has(String(b.invoice_id)) &&
        (!b.invoice_correction_id ||
          (typeof b.invoice_correction_id === 'string' &&
            validInvoiceOriginals.has(b.invoice_correction_id)))
          ? String(b.invoice_correction_id ?? b.invoice_id)
          : null;
      const depreciation = sources.depreciations.find(
        (d) => d.booking_id === b.id,
      );
      const asset = depreciation
        ? sources.assets.find(
            (a) =>
              a.id === depreciation.asset_id &&
              Array.isArray(a.plan_snapshot) &&
              directDocuments(String(a.booking_id)).length > 0,
          )
        : undefined;
      return {
        booking_id: b.id,
        tax_source_booking_id: taxSourceId ?? null,
        evidence_status:
          items.find((item) => item.booking_id === b.id)?.evidence_status ??
          'missing',
        evidence_review_ids: persistent.reviews
          .filter((review) => review.booking_id === b.id)
          .map((review) => review.id),
        document_ids: documentIds,
        invoice_original_id: invoiceId,
        ...(advanceEvidence.has(b.id)
          ? {
              invoice_payment_id: advanceEvidence.get(b.id)!.invoice_payment_id,
            }
          : {}),
        asset_plan_id: asset?.id ?? null,
      };
    });
    const missing = sourceEvidence
      .filter(
        (e) =>
          !e.document_ids.length && !e.invoice_original_id && !e.asset_plan_id,
      )
      .map((e) => e.booking_id);
    if (missing.length)
      add(
        'source_original_missing',
        'Jede Journalquelle braucht ein tatsächlich archiviertes Original oder einen nachvollziehbaren Eigenbeleg.',
        missing,
      );
    const frozenOriginals = [...originals.values()].sort((a, b) =>
      a.document_id.localeCompare(b.document_id),
    );
    const manifest = frozenOriginals.map((o) => ({
      document_id: o.document_id,
      content_sha256: o.content_sha256,
      bytes: o.bytes,
      metadata: o.metadata,
    }));
    const carryforward = {
      status: 'unposted_proposal',
      date: `${year + 1}-01-01`,
      accounts: trial.accounts
        .filter((a) => a.kind === 'aktiva' || a.kind === 'passiva')
        .map((a) => ({ number: a.number, balance: a.balance })),
      current_year_result: income.ergebnis,
      reserve_proposal: reserve.zufuehrung,
      retained_result_proposal: safe(income.ergebnis - reserve.zufuehrung),
      instruction:
        'Kein automatischer Vortrag in das kumulative Journal. Zuständige Person muss Abschluss und tatsächliche Eröffnungsbuchungen abstimmen.',
    };
    const snapshot: Snapshot = {
      artifact_type: 'annual-close-preparation',
      completed_hgb: false,
      submission_ready: false,
      taxonomy: null,
      tenant_id: tenantId(),
      year,
      calculator_version: CALCULATOR_VERSION,
      tax_model_version: TAX_MODEL_VERSION,
      tax_rule_version: taxRuleVersionForRows(sources.bookings),
      opening_trial_balance: opening,
      trial_balance: trial,
      balance_sheet: balance,
      income_statement: income,
      reserve,
      asset_register: assets,
      carryforward,
      mapping,
      sources,
      source_evidence: sourceEvidence,
      monthly_services: monthly,
      booking_capture: bookingCapture,
      decisions: sortedDecisions,
      originals: manifest,
      blocking_issues: blockers,
      remaining_requirements: [
        'actual_fiscal_and_opening_evidence',
        'statutory_hgb_presentation_and_approval',
        'actual_closing_opening_and_appropriation_postings',
        'structured_tax_reconciliation',
        'official_versioned_taxonomy_and_validation',
        'disclosure_artifacts',
      ],
    };
    return {
      snapshot,
      originals: frozenOriginals,
      sourceHash: hash({
        tenant_id: tenantId(),
        year,
        calculator_version: CALCULATOR_VERSION,
        tax_model_version: TAX_MODEL_VERSION,
        tax_rule_version: taxRuleVersionForRows(sources.bookings),
        mapping,
        sources,
        monthly_services: monthly,
        booking_capture: bookingCapture,
      }),
    };
  }
  private async original(tx: DbExecutor, id: string): Promise<Original> {
    await assertWorkflowRecordActive(tx, 'document', id);
    const result = await tx.execute(
      sql`select to_jsonb(d)-'path' as metadata,path from documents d where tenant_id=${tenantId()} and id=${id} for share`,
    );
    const row = result.rows[0] as
      { metadata: Record<string, unknown>; path: string } | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    const invalid = () =>
      new ConflictException({ error: 'closing_evidence_invalid' });
    const d = row.metadata,
      expected = Number(d.bytes);
    if (
      !row.path ||
      typeof d.content_sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(d.content_sha256) ||
      !Number.isSafeInteger(expected) ||
      expected < 1
    )
      throw invalid();
    if (expected > MAX_BYTES)
      throw new HttpException({ error: 'payload_too_large' }, 413);
    const content = await readDocumentOriginal(
      row.path,
      tenantId(),
      MAX_BYTES,
    ).catch(() => {
      throw invalid();
    });
    const digest = createHash('sha256').update(content).digest('hex');
    if (content.length !== expected || digest !== d.content_sha256)
      throw invalid();
    return {
      document_id: id,
      content_base64: content.toString('base64'),
      content_sha256: digest,
      bytes: content.length,
      metadata: shapeRow('documents', d),
    };
  }
  private async storeOriginal(tx: DbExecutor, id: string, o: Original) {
    await tx.execute(sql`insert into closing_documents(tenant_id,closing_id,document_id,content_base64,content_sha256,bytes,metadata)
   values(${tenantId()},${id},${o.document_id},${o.content_base64},${o.content_sha256},${o.bytes},${JSON.stringify(o.metadata)}::jsonb) on conflict(tenant_id,closing_id,document_id) do nothing`);
  }
  private async mutate<T>(
    fn: (tx: DbExecutor) => Promise<T>,
    reason: string,
  ): Promise<T> {
    try {
      return await this.database.transaction(
        async (tx) => {
          await tx.execute(sql`set local lock_timeout='5s'`);
          await tx.execute(
            sql`select journal_lock_tenant(${tenantId()}::uuid)`,
          );
          return fn(tx);
        },
        { actor: currentTenant().email, reason },
      );
    } catch (error) {
      let cause: unknown = error;
      while (cause && typeof cause === 'object') {
        const pg = cause as {
          code?: string;
          message?: string;
          cause?: unknown;
        };
        if (['55P03', '40P01', '40001'].includes(pg.code ?? ''))
          throw new ConflictException({ error: 'closing_busy' });
        if (pg.code === '23505')
          throw new ConflictException({ error: 'closing_version_conflict' });
        if (
          pg.code === '23514' &&
          [
            'closing_version_conflict',
            'closing_event_conflict',
            'closing_stale',
            'closing_capture_unverifiable',
            'closing_blocked',
            'closing_evidence_invalid',
          ].includes(pg.message ?? '')
        )
          throw new ConflictException({ error: pg.message });
        if (pg.cause === cause) break;
        cause = pg.cause;
      }
      throw error;
    }
  }
}
