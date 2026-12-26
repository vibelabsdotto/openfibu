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
import {
  documentReady,
  MAX_FILE_BYTES,
  openStoredPath,
  recordFiles,
  storeFile,
} from '../documents/stored-files';
import { withoutFiles } from '../common/without-files';
import {
  positionOptions,
  positionSuggestions,
} from '../annual-accounts/taxonomy';
import { taxonomy, taxonomyFor } from '../annual-accounts/xbrl/official';
import { DatabaseService } from '../database/database.service';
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
import {
  cashClosingFacts,
  isCashClosing,
  type CashClosing,
} from '../annual-accounts/cash-closing';
import {
  ASSET_GROUPS,
  ENTRY_GROUPS,
  entriesFor,
} from '../annual-accounts/cash-profit';
import { sentElsewhere } from '../annual-accounts/packages';
import { ericSetup } from '../ebilanz/eric';
import { closingFacts, type AnnualClosing } from '../annual-accounts/closing';
import { writeAudit, type DbExecutor } from '../common/audit';
import { today } from '../legal-forms/legal-forms.service';
import { addDays, type FiscalYear } from '../legal-forms/profile';
import {
  closingDocuments,
  closingFile,
  type ClosingFile,
  type FileContent,
} from './annual-files';
import {
  annualLabels,
  AnnualService,
  assetIssues,
  type AnnualLoad,
  type ClosingKey,
} from './annual.service';
import { closingCaptureSources, closingLiveSources } from './closing-sources';
import { sourceFindings } from './source-findings';
import { readMonthlyTaxReport } from '../invoices/monthly-services/reporting';
import { shapeRow, shapeRows } from '../ustva/row-shape';
import {
  DECISION_KINDS,
  type ClosingDecisionDto,
  type ClosingEventDto,
  type ClosingInputDto,
  type ClosingItemDto,
  type ClosingSubmissionDto,
  type CreateClosingDto,
  type ListClosingsDto,
} from './dto';

const CALCULATOR_VERSION = 'skr04-pair-ledger-close-v4-tax-components';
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
/** Where a frozen version belongs. */
type Place = Pick<FiscalYear, 'year' | 'part'>;
const partOf = (place: Place): number => place.part ?? 0;
interface Blocker {
  code: string;
  action: string;
  ids?: string[];
}
interface Original {
  document_id: string;
  content_sha256: string;
  bytes: number;
  metadata: Record<string, unknown>;
}
interface Snapshot extends Record<string, unknown> {
  year: number;
  tenant_id: string;
  sources: Sources;
  decisions: ClosingDecisionDto[];
  blocking_issues: Blocker[];
  originals: Original[];
  /** Only in `annual-close`: the whole closing as it was frozen. */
  annual?: AnnualClosing | CashClosing;
}
export interface ClosingSubmission {
  id: string;
  closing_id: string;
  version: number;
  kind: string;
  recipient: string;
  submitted_on: string;
  document_id: string;
  reference: string;
  note: string;
  replaces_id: string | null;
  /** A later submission of the same package corrects this one. */
  replaced: boolean;
  files: Array<{ name: string; sha256: string; bytes: number }>;
  created_by: string;
  created_at: string;
}
interface FrozenFile {
  name: string;
  type: string;
  sha256: string;
  bytes: number;
  /** Only in submissions from before 0080; the hash covers it. */
  content_base64?: string;
}
export interface ClosingRecord {
  id: string;
  tenant_id: string;
  year: number;
  /** See `FiscalYear.part`. */
  part: number;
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
  documents: Original[];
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
interface OriginalRow {
  id: string;
  metadata: Record<string, unknown>;
  path: string;
  archived: boolean;
}

function keptOriginal(
  id: string,
  row: OriginalRow | undefined,
): Original | HttpException {
  if (!row) return new NotFoundException({ error: 'not_found' });
  if (row.archived)
    return new ConflictException({
      error: 'workflow_record_archived',
      delete_block_reason: 'archived',
      id,
    });
  const d = row.metadata;
  const bytes = Number(d.bytes);
  if (row.path && Number.isSafeInteger(bytes) && bytes > MAX_FILE_BYTES)
    return new HttpException({ error: 'payload_too_large' }, 413);
  if (
    !row.path ||
    typeof d.content_sha256 !== 'string' ||
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    !documentReady({ ...d, path: row.path })
  )
    return new ConflictException({ error: 'closing_evidence_invalid' });
  return {
    document_id: id,
    content_sha256: d.content_sha256,
    bytes,
    metadata: shapeRow('documents', d),
  };
}

const hash = (value: unknown) =>
  createHash('sha256').update(canonicalJson(value)).digest('hex');
const annualFacts = (annual: AnnualClosing | CashClosing) =>
  isCashClosing(annual) ? cashClosingFacts(annual) : closingFacts(annual);
/** A new wording of the guided part does not make a frozen version stale. The
 * work list and the packages follow from the facts and from what is
 * handled elsewhere. They must not keep an unchanged version from being signed. */
const comparable = (stored: Snapshot) => {
  const snapshot = withoutFiles(stored);
  const monthly = snapshot.monthly_services as
    Record<string, unknown> | undefined;
  return {
    ...snapshot,
    // Its own hash also covers the files of old versions.
    monthly_services: monthly && { ...monthly, snapshot_hash: undefined },
    ...(snapshot.annual
      ? {
          submission_ready: undefined,
          remaining_requirements: undefined,
          annual: annualFacts(snapshot.annual),
        }
      : {}),
  };
};
/** Who signs before anything is handed in; null: nobody has to. */
const signature = (annual: AnnualClosing | CashClosing) =>
  isCashClosing(annual)
    ? annual.signature
    : {
        label: 'Jahresabschluss',
        title: 'Unterschreiben und ablegen',
        text: 'Drucke den Jahresabschluss, unterschreibe ihn und lade ihn hoch.',
        document: 'jahresabschluss.pdf',
      };
/** The version may be handed in. */
const released = (closing: ClosingRecord) =>
  closing.status === 'approved_preparation' ||
  (closing.status === 'prepared' &&
    !!closing.snapshot.annual &&
    signature(closing.snapshot.annual) === null);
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
const isCalendarEnd = (p: { to: string }): boolean => p.to.endsWith('-12-31');
/** The fiscal year a stored version was made for. */
const keyOf = (closing: ClosingRecord): ClosingKey => ({
  year: closing.year,
  ...(closing.snapshot.annual
    ? { ends_on: closing.snapshot.annual.period.to }
    : {}),
});
@Injectable()
export class ClosingsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly annual: AnnualService,
  ) {}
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
    const submitted = await this.database.db.execute(
      sql`select 1 from closing_submissions where tenant_id=${tenantId()} and closing_id=${id} limit 1`,
    );
    if (submitted.rows.length)
      throw new ConflictException({
        error: 'closing_submitted',
        message:
          'Aus diesem Stand wurde schon etwas eingereicht. Er bleibt erhalten.',
      });
    return this.mutate(
      (tx) => removeWorkflowRecord(tx, 'closing', id, currentTenant().email),
      'Aus dem aktiven Abschlussworkflow entfernt; Originalstand bleibt erhalten.',
    );
  }
  async document(id: string, documentId: string) {
    await this.get(id);
    const result = await this.database.db.execute(
      sql`select c.content_sha256,d.path
        from closing_documents c join documents d on d.tenant_id=c.tenant_id and d.id=c.document_id
        where c.tenant_id=${tenantId()} and c.closing_id=${id} and c.document_id=${documentId}`,
    );
    const row = result.rows[0] as
      { content_sha256: string; path: string } | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    const content = await openStoredPath(
      row.path,
      row.content_sha256,
      () => new ConflictException({ error: 'closing_evidence_invalid' }),
    );
    return { content, hash: row.content_sha256 };
  }
  async create(dto: CreateClosingDto): Promise<ClosingRecord> {
    this.owner();
    return this.mutate(async (tx) => {
      await this.lock(tx, dto.year);
      const expected = await this.latest(tx, await this.annual.place(tx, dto));
      const loaded = await this.annual.load(
        tx,
        dto,
        (expected?.version ?? 0) + 1,
      );
      if (!loaded.supported && dto.ends_on)
        throw new ConflictException({
          error: loaded.code,
          message: loaded.message,
        });
      const place: Place = loaded.supported ? loaded.annual.period : dto;
      const latest = await this.latest(tx, place);
      // An archived predecessor is retained ancestry, not a workflow target.
      // Never filter or renumber the immutable version chain.
      const previous = dto.replaces_id
        ? await this.getFrom(tx, dto.replaces_id)
        : null;
      if (
        (latest && previous?.id !== latest.id) ||
        (!latest && previous) ||
        (previous &&
          (previous.year !== dto.year || previous.part !== partOf(place)))
      )
        throw new ConflictException({ error: 'closing_version_conflict' });
      const version = (previous?.version ?? 0) + 1;
      const result = await this.calculate(tx, dto, dto.decisions ?? [], loaded);
      // The work list says everything is settled, so nothing may be left that
      // would keep this version from being signed.
      if (loaded.supported && loaded.annual.accounts_ready) {
        const left = result.snapshot.blocking_issues;
        if (left.length)
          throw new ConflictException({
            error: 'closing_blocked',
            message: `Der Stand ließe sich nicht unterschreiben und ist deshalb nicht festgehalten. ${[...new Set(left.map((i) => i.action))].join(' ')}`,
            blocking_issues: left,
          });
      }
      const id = randomUUID();
      await tx.execute(sql`insert into closing_records(id,tenant_id,year,part,version,replaces_id,reason,created_by,snapshot,snapshot_hash,source_hash)
    values(${id},${tenantId()},${dto.year},${partOf(place)},${version},${previous?.id ?? null},${dto.reason},${currentTenant().email},${JSON.stringify(result.snapshot)}::jsonb,${hash(result.snapshot)},${result.sourceHash})`);
      if (result.snapshot.sources.bookings.length)
        await tx.execute(sql`insert into closing_sources(tenant_id,closing_id,booking_id)
    select ${tenantId()}::uuid,${id}::uuid,value::uuid from jsonb_array_elements_text(${JSON.stringify(result.snapshot.sources.bookings.map((b) => b.id))}::jsonb)`);
      await this.storeOriginals(tx, id, result.originals);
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
        await this.assertCurrent(tx, closing);
      }
      const original = await this.original(tx, dto.document_id);
      await this.storeOriginals(tx, id, [original]);
      await tx.execute(sql`insert into closing_events(id,tenant_id,closing_id,type,document_id,reference,note,created_by)
    values(${randomUUID()},${tenantId()},${id},${dto.type},${dto.document_id},${dto.reference},${dto.note},${currentTenant().email})`);
      return this.getFrom(tx, id);
    }, dto.note);
  }

  /** The version is the newest, the books still say the same and nothing is
   * open. */
  private async assertCurrent(tx: DbExecutor, closing: ClosingRecord) {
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
    if ((await this.latest(tx, closing))?.id !== closing.id)
      throw new ConflictException({ error: 'closing_stale' });
    const key = keyOf(closing);
    const current = await this.calculate(
      tx,
      key,
      closing.snapshot.decisions,
      // A stored preparation from before the guided closing stays one.
      closing.snapshot.annual === undefined
        ? null
        : await this.annual.load(tx, key, closing.version),
    );
    // `source_hash` needs no comparison: everything it covers is part of the
    // snapshot.
    if (
      hash(comparable(current.snapshot)) !== hash(comparable(closing.snapshot))
    )
      throw new ConflictException({ error: 'closing_stale' });
    if (current.snapshot.blocking_issues.length)
      throw new ConflictException({
        error: 'closing_blocked',
        blocking_issues: current.snapshot.blocking_issues,
      });
  }

  // -- guided closing of a fiscal year -------------------------------------

  /** Live state of a year with its frozen versions and submissions. */
  async year(wanted: ClosingKey | null) {
    return this.annual.read(async (tx) => {
      const key = wanted ?? { year: await this.annual.defaultYear(tx) };
      const { year } = key;
      const place = await this.annual.place(tx, key);
      const latest = await this.latestFrozen(tx, place);
      const loaded = await this.annual.load(tx, key, latest?.version ?? 1);
      if (!loaded.supported) return { year, ...loaded };
      const { annual } = loaded;
      const submissions = await this.submissions(tx, place);
      const sending = ericSetup().missing.length === 0;
      const reachable = (packages: AnnualClosing['packages']) =>
        sending ? packages : sentElsewhere(packages);
      const closing = latest && {
        id: latest.id,
        version: latest.version,
        status: latest.status,
        archived: latest.archived,
        created_at: latest.created_at,
        created_by: latest.created_by,
        reason: latest.reason,
        submission_ready:
          latest.snapshot.submission_ready === true && released(latest),
        blocking_issues: latest.snapshot.blocking_issues,
        packages: reachable(latest.snapshot.annual!.packages),
        documents: closingDocuments(latest.snapshot.annual!),
        /** The books still say what this version says, and it can be signed:
         * one frozen with open points stays as it is and needs a successor. */
        current:
          !(
            latest.status === 'prepared' &&
            (latest.snapshot.blocking_issues as unknown[]).length
          ) &&
          hash(annualFacts(latest.snapshot.annual!)) ===
            hash(annualFacts(annual)),
      };
      const over = annual.period.to < today();
      const common = {
        year,
        /** Last days to choose from, where two fiscal years end in the year. */
        choices: await this.annual.endsOn(tx, year),
        supported: true as const,
        over,
        labels: annualLabels(annual),
        /** Everything answered, frozen unchanged and signed. */
        submission_ready: !!closing?.current && closing.submission_ready,
        signature: signature(annual),
        documents: closingDocuments(annual),
        /** Taken from the previous year, to confirm as answers. */
        suggestions: await this.annual.suggestions(tx, annual),
        closing: closing ?? null,
        submissions,
        next: nextStep(annual, closing ?? null, submissions, over),
      };
      if (isCashClosing(annual)) {
        const { reports, taxes, ...rest } = annual;
        void reports;
        return {
          ...rest,
          // The company itself owes no income tax: only the trade tax counts.
          taxes:
            taxes && annual.rules.income_tax !== 'corporate'
              ? { trade: taxes.trade, missing: taxes.missing }
              : taxes,
          ...common,
          /** What can be entered beside the bookings. */
          entry_rules: annual.profit
            ? entriesFor(annual.rules.income_tax === 'corporate')
            : [],
          entry_groups: ENTRY_GROUPS,
          asset_group_options: ASSET_GROUPS,
        };
      }
      const version = taxonomyFor(annual.period.from, annual.period.to);
      const positions = version && taxonomy(version).positions;
      const { ebilanz, opening_ebilanz, ...rest } = annual;
      const summary = (e: AnnualClosing['ebilanz']) => ({
        taxonomy: e.taxonomy,
        positions: e.positions,
        issues: e.issues,
      });
      return {
        ...rest,
        ...common,
        packages: reachable(rest.packages),
        ebilanz: summary(ebilanz),
        opening_ebilanz: opening_ebilanz && summary(opening_ebilanz),
        /** The E-Bilanz can be sent from here. */
        ebilanz_sending: sending,
        /** Choices for accounts without a position of the E-Bilanz. */
        position_options: ebilanz.issues
          .filter((i) => i.code === 'account_without_position')
          .flatMap((i) => i.accounts ?? [])
          .map((a) => {
            const options = positionOptions(a.number).filter(
              (o) => !positions || positions.has(o.position),
            );
            return {
              number: a.number,
              name: a.name,
              suggestions: positionSuggestions(a.number, a.name, options),
              options,
            };
          }),
      };
    });
  }
  async saveInput(year: ClosingKey, dto: ClosingInputDto) {
    await this.annual.saveInput(year, dto);
    return this.year(year);
  }
  async saveItem(year: ClosingKey, dto: ClosingItemDto) {
    await this.annual.saveItem(year, dto);
    return this.year(year);
  }
  async yearFile(year: ClosingKey, name: string): Promise<FileContent> {
    const annual = await this.annual.read(
      async (tx) => (await this.annual.supported(tx, year)).annual,
    );
    return this.required(
      closingFile(annual, name, {
        draft: true,
        unsigned: true,
        created: new Date(),
      }),
    );
  }
  async file(id: string, name: string): Promise<FileContent> {
    const closing = await this.get(id);
    return this.required(this.frozenFile(closing, name));
  }
  private frozenFile(closing: ClosingRecord, name: string) {
    const { annual } = closing.snapshot;
    return annual
      ? closingFile(annual, name, {
          draft: false,
          unsigned: !released(closing),
          created: new Date(closing.created_at),
        })
      : Promise.resolve(null);
  }
  private async required(file: Promise<FileContent | null>) {
    const found = await file;
    if (!found) throw new NotFoundException({ error: 'not_found' });
    return found;
  }
  async submissionFile(id: string, name: string): Promise<FileContent> {
    const result = await this.database.db.execute(
      sql`select snapshot, snapshot_hash from closing_submissions
        where tenant_id=${tenantId()} and id=${id}`,
    );
    const row = result.rows[0] as
      { snapshot: { files: FrozenFile[] }; snapshot_hash: string } | undefined;
    const file = row?.snapshot.files.find((f) => f.name === name);
    if (!row || !file) throw new NotFoundException({ error: 'not_found' });
    if (hash(row.snapshot) !== row.snapshot_hash)
      throw new ConflictException({ error: 'closing_evidence_invalid' });
    return { name, type: file.type, content: await this.submitted(file) };
  }
  private async submitted(file: FrozenFile): Promise<Buffer> {
    if (file.content_base64 !== undefined)
      return Buffer.from(file.content_base64, 'base64');
    const found = await this.database.db.execute(
      sql`select path from stored_files where tenant_id=${tenantId()} and sha256=${file.sha256}`,
    );
    return openStoredPath(
      (found.rows[0] as { path: string } | undefined)?.path ?? null,
      file.sha256,
      () => new ConflictException({ error: 'closing_evidence_invalid' }),
    );
  }
  /** The frozen version and its package, if it may be handed in now. */
  private async submittable(
    tx: DbExecutor,
    id: string,
    key: string,
    submittedOn: string,
    /** Asked before a transmission, not after it. */
    sending = false,
  ) {
    const identity = await this.getFrom(tx, id);
    await this.lock(tx, identity.year);
    await assertWorkflowRecordActive(tx, 'closing', id);
    const closing = await this.getFrom(tx, id);
    const { annual } = closing.snapshot;
    const refuse = (error: string, message: string, extra = {}) => {
      throw new ConflictException({ error, message, ...extra });
    };
    // What already is at the tax office can be recorded, whatever happened to
    // the books or the versions since then.
    const arrived = !sending && (await this.transmitted(tx, closing, key));
    if (!arrived && (await this.latest(tx, closing))?.id !== id)
      refuse(
        'closing_stale',
        'Es gibt einen neueren Stand. Bitte dort eintragen.',
      );
    const pack = annual?.packages.find((p) => p.key === key);
    if (!annual || !pack) throw new NotFoundException({ error: 'not_found' });
    if (!released(closing))
      refuse(
        'closing_not_signed',
        `Zuerst: ${signature(annual)?.title ?? 'Stand neu festhalten'}.`,
      );
    // A signature was only possible on a complete, unchanged version. What is
    // about to be sent must still match the books today.
    if (!arrived && (sending || signature(annual) === null))
      await this.assertCurrent(tx, closing);
    if (!pack.ready)
      refuse(
        'closing_package_not_ready',
        pack.needed
          ? pack.missing.join(' ')
          : 'Diese Unterlage wird für das Jahr nicht gebraucht.',
        { missing: pack.missing },
      );
    if (submittedOn <= annual.period.to || submittedOn > today())
      throw new BadRequestException({
        error: 'closing_submission_date',
        message:
          'Das Datum muss nach dem Geschäftsjahr und darf nicht in der Zukunft liegen.',
      });
    const earlier = (await this.submissions(tx, closing)).filter(
      (s) => s.kind === pack.key && !s.replaced,
    );
    if (earlier.some((s) => s.closing_id === id))
      refuse(
        'closing_already_submitted',
        'Diese Unterlage ist schon eingereicht. Eine Korrektur braucht einen neuen Stand.',
      );
    return { closing, annual, pack, earlier };
  }
  /** This version went to the tax office from here: accepted, or the answer
   * got lost. */
  private async transmitted(
    tx: DbExecutor,
    closing: ClosingRecord,
    key: string,
  ) {
    const report = { ebilanz: 'annual', opening_ebilanz: 'opening' }[key];
    if (!report) return false;
    const found = await tx.execute(
      sql`select 1 from (select distinct on (data->>'id') data from closing_inputs
          where tenant_id=${tenantId()} and year=${closing.year} and part=${partOf(closing)}
            and kind='ebilanz_transmission'
          order by data->>'id', version desc) i
        where i.data->>'closing_id'=${closing.id} and i.data->>'report'=${report}
          and i.data->>'test'='false' and i.data->>'state' in ('accepted','unclear') limit 1`,
    );
    return found.rows.length > 0;
  }
  /** Same check as submit, before something is really sent. */
  async assertSubmittable(tx: DbExecutor, id: string, key: string) {
    this.owner();
    await this.submittable(tx, id, key, today(), true);
  }
  /** Records what was handed in. `sent`: files of an own transmission. */
  async submit(
    id: string,
    dto: ClosingSubmissionDto,
    sent: readonly FileContent[] = [],
  ) {
    this.owner();
    const key = await this.mutate(async (tx) => {
      const { closing, annual, pack, earlier } = await this.submittable(
        tx,
        id,
        dto.package,
        dto.submitted_on,
      );
      const original = await this.original(tx, dto.document_id);
      await this.storeOriginals(tx, id, [original]);
      const files: FrozenFile[] = [];
      const contents = [...sent];
      // The files for another program did not go out with it.
      for (const { name } of pack.files.filter(
        (f) => !sent.length || f.name.endsWith('.xbrl'),
      ))
        contents.push(await this.required(this.frozenFile(closing, name)));
      const uploads = contents.map((file) =>
        storeFile(file.content, file.type),
      );
      for (const file of contents)
        files.push({
          name: file.name,
          type: file.type,
          sha256: createHash('sha256').update(file.content).digest('hex'),
          bytes: file.content.length,
        });
      const snapshot = {
        closing_id: id,
        closing_version: closing.version,
        closing_snapshot_hash: closing.snapshot_hash,
        package: pack,
        form: annual.forms.find((f) => f.key === pack.key) ?? null,
        files,
      };
      const submission = randomUUID();
      const actor = currentTenant().email;
      const values = {
        recipient: pack.recipient,
        kind: pack.key,
        submitted_on: dto.submitted_on,
        document_id: dto.document_id,
        reference: dto.reference?.trim() ?? '',
        note: dto.note?.trim() ?? '',
        replaces_id: earlier.at(-1)?.id ?? null,
      };
      await tx.execute(sql`insert into closing_submissions(id,tenant_id,closing_id,recipient,kind,submitted_on,document_id,reference,note,snapshot,snapshot_hash,replaces_id,created_by)
        values(${submission},${tenantId()},${id},${values.recipient},${values.kind},${values.submitted_on},${values.document_id},${values.reference},${values.note},${JSON.stringify(snapshot)}::jsonb,${hash(snapshot)},${values.replaces_id},${actor})`);
      await recordFiles(tx, await Promise.all(uploads));
      await writeAudit(tx, {
        actor,
        action: 'closing.submission.record',
        entity: 'closing',
        entityId: id,
        reason: `Jahresabschluss ${closing.year}: ${pack.title}`,
        after: { id: submission, ...values, snapshot_hash: hash(snapshot) },
      });
      return keyOf(closing);
    }, dto.note || 'Einreichung festgehalten');
    return this.year(key);
  }
  private async submissions(
    tx: DbExecutor,
    place: Place,
  ): Promise<ClosingSubmission[]> {
    const result = await tx.execute(
      sql`select s.id, s.closing_id, c.version, s.kind, s.recipient,
          s.submitted_on::text as submitted_on, s.document_id, s.reference, s.note,
          s.replaces_id, s.created_by, s.created_at,
          exists(select 1 from closing_submissions n where n.tenant_id=s.tenant_id and n.replaces_id=s.id) as replaced,
          (select jsonb_agg(f - 'content_base64') from jsonb_array_elements(s.snapshot->'files') f) as files
        from closing_submissions s
        join closing_records c on c.tenant_id=s.tenant_id and c.id=s.closing_id
        where s.tenant_id=${tenantId()} and c.year=${place.year} and c.part=${partOf(place)}
        order by s.created_at, s.id`,
    );
    return (result.rows as ClosingSubmission[]).map((s) => ({
      ...s,
      files: s.files ?? [],
      created_at: new Date(s.created_at).toISOString(),
    }));
  }
  /** Newest version of the guided closing. */
  private async latestFrozen(tx: DbExecutor, place: Place) {
    const result = await tx.execute(
      sql`select c.id from closing_records c where c.tenant_id=${tenantId()} and c.year=${place.year} and c.part=${partOf(place)}
        and c.snapshot->>'artifact_type'='annual-close'
        order by c.version desc limit 1`,
    );
    const row = result.rows[0] as { id: string } | undefined;
    return row ? this.getFrom(tx, row.id) : null;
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
  private async latest(tx: DbExecutor, place: Place) {
    const result = await tx.execute(
      sql`select id, version from closing_records where tenant_id=${tenantId()} and year=${place.year} and part=${partOf(place)} order by version desc limit 1`,
    );
    return result.rows[0] as { id: string; version: number } | undefined;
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
    key: ClosingKey,
    decisions: ClosingDecisionDto[],
    loaded: AnnualLoad | null,
  ) {
    const annual = loaded?.supported ? loaded.annual : null;
    const adapter = new Proxy(this.database, {
      get(_target, key) {
        if (key === 'db') return tx;
        throw new Error('closing_calculator_requires_transaction_adapter');
      },
    });
    const calculator = new BilanzService(adapter);
    const { year } = key;
    const calendar = { year, from: `${year}-01-01`, to: `${year}-12-31` };
    // The founding year has always been stored from January on.
    const range: Omit<FiscalYear, 'short'> =
      annual && !(annual.period.founding_year && isCalendarEnd(annual.period))
        ? annual.period
        : calendar;
    const { from, to } = range;
    const opening = await calculator.trialBalance(addDays(from, -1));
    const trial = await calculator.trialBalance(to);
    const balance = await calculator.balanceSheet(to);
    const income = await calculator.incomeStatement(from, to);
    const reserve = await calculator.statutoryReserve(range);
    const assets = await calculator.assetRegister(annual?.period ?? year);
    const sourcesResult = await tx.execute(
      sql`select current_date::text as today`,
    );
    const { today: databaseDay } = sourcesResult.rows[0] as { today: string };
    const liveSources = await closingLiveSources<Sources>(tx, range);
    // Later optional columns count only with a set value (see ustva/row-shape).
    const sources: Sources = {
      ...liveSources,
      bookings: shapeRows('bookings', liveSources.bookings),
      drafts: shapeRows('bookings', liveSources.drafts),
      documents: shapeRows('documents', liveSources.documents),
      depreciations: shapeRows(
        'asset_depreciations',
        liveSources.depreciations,
      ),
    };
    const monthly = await readMonthlyTaxReport(
      tx,
      { tenant_id: tenantId(), actor: currentTenant().email },
      from,
      to,
      'soll',
    );
    const controls = await bookingControls(tx, tenantId(), to);
    const { findings, inherited } = await sourceFindings(
      tx,
      to,
      controls,
      monthly,
    );
    // The trial balance is cumulative. Prior-year unresolved sources and raw
    // bank captures remain relevant; future-only and foreign rows do not.
    const journalIds = new Set(
      [...sources.bookings, ...sources.drafts].map((b) => b.id),
    );
    const items = controls.items.filter(
      (item) => item.business_date <= to || journalIds.has(item.booking_id),
    );
    const relevantIds = new Set(items.map((item) => item.booking_id));
    const captureCodes = new Set(controls.blocking_issues.map((i) => i.code));
    const captureBlockers = findings.filter((f) => captureCodes.has(f.code));
    const captureWarnings = controls.warning_issues
      .map((issue) => ({
        ...issue,
        ids: issue.ids.filter((id) => relevantIds.has(id)),
      }))
      .filter((issue) => issue.ids.length > 0);
    const persistent = await closingCaptureSources<{
      bookings: SourceRow[];
      allocation_inputs?: SourceRow[];
      policies: SourceRow[];
      reviews: Array<SourceRow & { document_id: string; booking_id: string }>;
      approval_blocking_ids: string[];
    }>(tx, to);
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
        ...classifyAccount(c.number, Boolean(annual)),
      })),
    };
    const blockers: Blocker[] = [
      ...(annual ? assetIssues(assets) : assets.reconciliation.blocking_issues),
      ...captureBlockers,
      ...findings.filter((f) => !captureCodes.has(f.code)),
    ];
    const add = (code: string, action: string, ids?: string[]) =>
      blockers.push({ code, action, ...(ids?.length ? { ids } : {}) });
    if (to >= (annual ? today() : databaseDay))
      add(
        'fiscal_year_incomplete',
        'Erst nach dem tatsächlichen Geschäftsjahresende und vollständiger Erfassung freigeben.',
      );
    if (
      trial.totals.soll !== trial.totals.haben ||
      // The older balance sheet does not know the use of the result.
      (annual
        ? !isCashClosing(annual) &&
          annual.statements.issues.some((i) => i.code === 'balance_mismatch')
        : balance.aktiva.total !== balance.passiva.total)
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
    // The guided closing replaces the free decisions below by its work list,
    // knows every account and carries results forward by itself.
    for (const item of annual?.items ?? [])
      if (item.status === 'open' && item.key !== 'adopted')
        add(
          `closing_item_open:${item.key}`,
          [`${item.title}.`, ...item.missing].join(' '),
        );
    if (
      !annual &&
      trial.accounts.some((a) => a.kind === 'neutral' && a.balance !== 0)
    )
      add(
        'unclassified_balance',
        'Nicht zugeordnete Abschluss-/Statistikkonten fachlich abstimmen.',
      );
    if (
      !annual &&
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
    for (const kind of annual ? [] : DECISION_KINDS) {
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
    const keepOriginals = async (ids: Iterable<string>) => {
      const wanted = [...new Set(ids)].filter((id) => !originals.has(id));
      for (const [id, original] of await this.originals(tx, wanted)) {
        if (!(original instanceof HttpException)) originals.set(id, original);
        // `sourceFindings` names the others.
        else if (
          !(original instanceof ConflictException) &&
          !(original instanceof NotFoundException)
        )
          throw original;
      }
    };
    await keepOriginals([
      ...sources.document_links.map((d) => d.document_id),
      ...persistent.reviews.map((e) => e.document_id),
      ...monthly.sources.flatMap((source) =>
        [source.contract, ...source.events].map((row) =>
          String((row as unknown as { document_id: string }).document_id),
        ),
      ),
    ]);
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
        // Only where the entry has nothing of its own, so versions from before
        // stay the same.
        ...(documentIds.length || invoiceId || asset
          ? {}
          : { inherited: inherited.get(b.id) }),
      };
    });
    await keepOriginals(
      sourceEvidence.flatMap((evidence) => evidence.inherited?.documents ?? []),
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
      date: addDays(to, 1),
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
      artifact_type: annual ? 'annual-close' : 'annual-close-preparation',
      completed_hgb:
        !!annual?.accounts_ready && !isCashClosing(annual) && !blockers.length,
      submission_ready: !!annual?.submission_ready && !blockers.length,
      taxonomy:
        annual && !isCashClosing(annual) ? annual.ebilanz.taxonomy : null,
      ...(annual ? { annual } : {}),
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
      remaining_requirements: annual
        ? annual.packages
            .filter((p) => p.needed && !p.ready)
            .map((p) => `package:${p.key}`)
        : [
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
        ...(annual ? { annual } : {}),
      }),
    };
  }
  private async original(tx: DbExecutor, id: string): Promise<Original> {
    const original = (await this.originals(tx, [id])).get(id)!;
    if (original instanceof HttpException) throw original;
    return original;
  }
  /** Each document as it is kept with a closing, or why it cannot be. */
  private async originals(
    tx: DbExecutor,
    ids: readonly string[],
  ): Promise<Map<string, Original | HttpException>> {
    if (!ids.length) return new Map();
    const result = await tx.execute(
      sql`select d.id,to_jsonb(d)-'path' as metadata,d.path,
        va_workflow_is_removed(d.tenant_id,'document',d.id) as archived
        from documents d where d.tenant_id=${tenantId()}
          and d.id in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
        order by d.id for share of d`,
    );
    const rows = new Map(
      (result.rows as unknown as OriginalRow[]).map((row) => [row.id, row]),
    );
    return new Map(ids.map((id) => [id, keptOriginal(id, rows.get(id))]));
  }
  private async storeOriginals(
    tx: DbExecutor,
    id: string,
    originals: readonly Original[],
  ) {
    if (!originals.length) return;
    await tx.execute(sql`insert into closing_documents(tenant_id,closing_id,document_id,content_sha256,bytes,metadata)
   select ${tenantId()}::uuid,${id}::uuid,o.document_id,o.content_sha256,o.bytes,o.metadata
   from jsonb_to_recordset(${JSON.stringify(originals)}::jsonb)
     as o(document_id uuid,content_sha256 text,bytes bigint,metadata jsonb)
   on conflict(tenant_id,closing_id,document_id) do nothing`);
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

export interface NextStep {
  title: string;
  text: string;
  link: string;
  command: string;
}
/** The one thing to do now. */
export function nextStep(
  annual: AnnualClosing | CashClosing,
  closing: {
    id: string;
    status: ClosingRecord['status'];
    archived: boolean;
    current: boolean;
    packages: AnnualClosing['packages'];
  } | null,
  submissions: readonly ClosingSubmission[],
  over: boolean,
): NextStep | null {
  const y = annual.period.year;
  const at =
    annual.period.part === undefined ? '' : ` --ends-on ${annual.period.to}`;
  const page = '/bookkeeping?tab=closing';
  // Without the resolution the accounts can be signed, but not deposited.
  const open = annual.items.find((i) => i.status === 'open');
  if (open)
    return {
      title: open.title,
      text: open.missing[0] ?? '',
      link: open.link,
      command: open.command,
    };
  if (!over)
    return {
      title: 'Geschäftsjahr abwarten',
      text: `Der Abschluss geht erst nach dem ${annual.period.to.split('-').reverse().join('.')}.`,
      link: page,
      command: `openfibu closing year --year ${y}${at}`,
    };
  if (
    !closing ||
    !closing.current ||
    closing.archived ||
    closing.status === 'rejected'
  )
    return {
      title: 'Stand festhalten',
      text: closing
        ? 'Der letzte Stand gilt nicht mehr oder hatte offene Punkte. Halte einen neuen Stand fest.'
        : 'Alles ist geprüft. Halte den Abschluss jetzt fest.',
      link: page,
      command: closing
        ? `openfibu closing add --year ${y}${at} --replaces-id ${closing.id} --reason "<grund>"`
        : `openfibu closing add --year ${y}${at} --reason "Jahresabschluss ${y}"`,
    };
  const sign = signature(annual);
  if (sign && closing.status !== 'approved_preparation')
    return {
      title: sign.title,
      text: sign.text,
      link: page,
      command: `openfibu closing event add ${closing.id} --type approved_preparation --document-id <beleg> --reference "<zeichen>" --note "<text>"`,
    };
  const done = new Set(
    submissions.filter((s) => s.closing_id === closing.id).map((s) => s.kind),
  );
  const pack = closing.packages.find((p) => p.needed && !done.has(p.key));
  if (pack)
    return {
      title: `Einreichen: ${pack.title}`,
      text: pack.ready ? pack.steps[0] : pack.missing[0],
      link: page,
      command:
        pack.ready && pack.place === 'OpenFibu'
          ? `openfibu closing ebilanz --year ${y}${at}${pack.key === 'ebilanz' ? '' : ' --report opening'}`
          : `openfibu closing submit ${closing.id} --package ${pack.key} --submitted-on <datum> --document-id <protokoll>`,
    };
  return null;
}
export type { ClosingFile };
