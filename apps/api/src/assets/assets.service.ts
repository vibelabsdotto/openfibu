import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import type { Asset } from '../db/assets_time';
import { formatDe, toEur, toMinor } from '../money';
import {
  computeSchedule,
  currentPlan,
  disposalValues,
  normalizeDecliningRate,
  parseAcquiredAt,
  rowEnd,
  yearKey,
  type ScheduleRow,
} from './depreciation';
import { fiscalYearAt, fiscalYears } from '../legal-forms/profile';
import { readYearFacts } from '../legal-forms/year-facts';
import { DatabaseService } from '../database/database.service';
import { currentTenant, tenantId } from '../common/tenant';
import {
  assertWorkflowRecordActive,
  readWorkflowRemoval,
  removeWorkflowRecord,
  workflowRecordFilter,
} from '../common/workflow-removal';
import { writeAudit, type DbExecutor } from '../common/audit';
import { assertPeriodOpen } from '../common/periods';
import {
  TAX_MODEL_VERSION,
  taxCaseIssues,
  taxRuleVersionFor,
} from '../common/tax-cases';
import { BilanzService } from '../bilanz/bilanz.service';
import { validatedFrozenPlan } from './frozen-plan';
import { isAcquisitionSql } from './acquisition-sql';
import {
  accountMappingMatches,
  accountRef,
  acquisitionDocuments,
  acquisitionEntries,
  acquisitionCost,
  acquisitionProblem,
  extraAcquisitions,
  protectedJournalDraft,
  assetAccounts,
  documentRef,
  withExtraAcquisitions,
  type AccountRef,
  type DocumentRef,
} from './asset-relations';
import {
  disposalEvidence,
  readDisposal,
  type DisposeAssetInput,
  type DisposalDto,
} from './disposal';
export type { DisposeAssetInput } from './disposal';
export type DisposeResult = DisposalDto;

// These are supported SKR04 mappings, not fallback accounts. Callers select
// exact IDs; framework, tenant and mapping are checked inside the transaction.
export const AFA_EXPENSE_ACCOUNT = '6220';
export const AFA_FIXED_ASSET_ACCOUNT = '500';
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const METHODS = new Set(['linear', 'declining', 'gwg']);

function assertAssetTaxComponent(
  kind: string,
  day: string,
  amount: number,
  assetId: string,
  disposalId?: string,
): void {
  const issues = taxCaseIssues(
    {
      tax_category: null,
      tax_subcase: null,
      tax_rate_status: 'not-applicable',
      tax_rate: null,
      input_tax_deduction: 'not-applicable',
      input_tax_deduction_percent: null,
      input_tax_deduction_basis: null,
      input_tax_deduction_reason: null,
      tax_context: {},
      tax_model_version: TAX_MODEL_VERSION,
      tax_rule_version: taxRuleVersionFor({}, day),
      type: 'entry',
      posting_kind: kind,
      currency: 'EUR',
      amount,
      tax_amount: 0,
      booking_date: day,
      tax_date: day,
      asset_id: assetId,
      asset_disposal_id: disposalId ?? null,
    },
    'posting',
  );
  if (issues.length)
    throw new BadRequestException({ error: 'asset_tax_case_invalid', issues });
}

type AssetRow = Asset;
export interface CreateAssetInput {
  name: unknown;
  category_id?: unknown;
  acquired_at: unknown;
  cost_eur: unknown;
  method: unknown;
  useful_life_years?: unknown;
  declining_rate_pct?: unknown;
  parent_id?: unknown;
  booking_id?: unknown;
  extra_booking_ids?: unknown;
  fixed_asset_coa_id?: unknown;
  depreciation_coa_id?: unknown;
  movable_asset?: unknown;
  independently_usable?: unknown;
  notes?: unknown;
  expected_fingerprint?: unknown;
}
export type UpdateAssetInput = Partial<CreateAssetInput>;
export interface RunDepreciationResult {
  posted: boolean;
  pending?: boolean;
  journal_draft_version?: string | null;
  journal_group_id?: string | null;
  amount?: number;
  amount_eur?: string;
  booking_id?: string;
  reason?: string;
}
export interface AssetDto {
  id: string;
  inventory_number: string;
  name: string;
  category_id: string | null;
  acquired_at: string;
  cost: number;
  cost_eur: string;
  method: string;
  useful_life_years: number | null;
  parent_id: string | null;
  booking_id: string | null;
  /** Further bookings of the same acquisition, e.g. shipping. */
  extra_booking_ids: string[];
  notes: string;
  fixed_asset_coa_id: string | null;
  depreciation_coa_id: string | null;
  declining_rate_pct: number | null;
  plan_version: number;
  schedule_status: 'frozen' | 'review_required';
}
export interface ScheduleDto {
  year: number;
  /** End of the fiscal year, unless it is the 31 December. */
  to?: string;
  amount: number;
  amount_eur: string;
  book_value_start: number;
  book_value_start_eur: string;
  book_value_end: number;
  book_value_end_eur: string;
  booking_id?: string | null;
  posted?: boolean;
  pending?: boolean;
  journal_draft_version?: string | null;
  journal_group_id?: string | null;
}
export interface AssetReferences {
  documents: DocumentRef[];
  fixed_asset_account: AccountRef | null;
  depreciation_account: AccountRef | null;
}
type AssetView = AssetDto & Awaited<ReturnType<typeof readWorkflowRemoval>>;
export interface AssetRegisterRow extends AssetView, AssetReferences {
  category_name: string | null;
  asset_status: 'active' | 'depreciated' | 'disposed';
  planned_depreciation: number | null;
  posted_depreciation: number;
  book_value: number | null;
  book_value_start: number | null;
  reconciliation_status: 'reconciled' | 'review_required';
  pending_depreciation_years: number[];
  pending_journal_depreciation_years: number[];
  acquisition_pending: boolean;
  disposal_pending: boolean;
  disposed_at: string | null;
}
export interface Acquisition {
  id: string;
  pending: boolean;
  journal_draft_version: string | null;
  journal_group_id: string | null;
  booking_date: string;
  amount: number;
  amount_eur: string;
  currency: string;
  document_number: string;
  notes: string;
  fixed_asset_account: AccountRef;
  depreciation_account: AccountRef;
  allowed_methods: ('linear' | 'declining' | 'gwg')[];
  documents: DocumentRef[];
}
export function mapAsset(row: AssetRow): AssetDto {
  return {
    id: row.id,
    inventory_number: row.inventoryNumber,
    name: row.name,
    category_id: row.categoryId,
    acquired_at: row.acquiredAt,
    cost: Number(row.cost),
    cost_eur: toEur(Number(row.cost)),
    method: row.method,
    useful_life_years:
      row.usefulLifeYears == null ? null : Number(row.usefulLifeYears),
    parent_id: row.parentId,
    booking_id: row.bookingId,
    extra_booking_ids: extraAcquisitions(row.planSnapshot),
    notes: row.notes,
    fixed_asset_coa_id: row.fixedAssetCoaId ?? null,
    depreciation_coa_id: row.depreciationCoaId ?? null,
    declining_rate_pct:
      row.decliningRatePct == null ? null : Number(row.decliningRatePct),
    plan_version: row.planVersion ?? 1,
    schedule_status: Array.isArray(row.planSnapshot)
      ? 'frozen'
      : 'review_required',
  };
}
export function mapScheduleRow(row: ScheduleRow): ScheduleDto {
  return {
    year: row.year,
    ...(row.to ? { to: row.to } : {}),
    amount: row.amount,
    amount_eur: toEur(row.amount),
    book_value_start: row.bookValueStart,
    book_value_start_eur: toEur(row.bookValueStart),
    book_value_end: row.bookValueEnd,
    book_value_end_eur: toEur(row.bookValueEnd),
  };
}
function bad(error = 'bad_request'): never {
  throw new BadRequestException({ error });
}
function conflict(error: string): never {
  throw new ConflictException({ error });
}
function text(value: unknown): string {
  if (value == null) return '';
  if (typeof value !== 'string') bad();
  return value;
}
function uuid(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'string' || !UUID_RE.test(value)) bad();
  return value;
}
function bookingIds(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 50) bad();
  const ids = value.map((id) => uuid(id)?.toLowerCase() ?? bad());
  if (new Set(ids).size !== ids.length) bad();
  return ids;
}
/** Last day of the fiscal year a day belongs to. */
const yearEnd = (
  facts: Awaited<ReturnType<typeof readYearFacts>>,
  day: string,
): string => fiscalYearAt(facts, day)?.to ?? `${day.slice(0, 4)}-12-31`;
function money(value: unknown): number {
  if (typeof value !== 'string' && typeof value !== 'number') bad();
  try {
    const amount = toMinor(value);
    if (amount <= 0) bad();
    return amount;
  } catch {
    return bad();
  }
}
function lifeOf(value: unknown): number | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') bad();
  const life = Number(value);
  if (!Number.isSafeInteger(life * 12) || life <= 0 || life > 100) bad();
  return life;
}
function pageValue(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) bad();
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > max) bad();
  return parsed;
}
function paging(query: Record<string, unknown>) {
  const page = pageValue(query.page, 1, Number.MAX_SAFE_INTEGER);
  const limit = pageValue(query.limit, 25, 100);
  if (!Number.isSafeInteger((page - 1) * limit)) bad();
  return { page, limit, offset: (page - 1) * limit };
}
function searchText(value: unknown): string {
  const search = text(value).trim().toLocaleLowerCase('de-DE');
  if (search.length > 500) bad();
  return search;
}
function searchedAmount(search: string): number | null {
  if (!search) return null;
  try {
    return toMinor(search);
  } catch {
    return null;
  }
}

// Explicit SQL aliases also expose nullable legacy migration fields. No
// TypeScript-only intersection can make Drizzle persist an undeclared column.
const projection = sql`a.id, a.tenant_id as "tenantId", a.inventory_number as "inventoryNumber", a.name,
  a.category_id as "categoryId", a.acquired_at::text as "acquiredAt", a.cost, a.method,
  a.useful_life_years as "usefulLifeYears", a.parent_id as "parentId", a.booking_id as "bookingId", a.notes,
  a.basis_amount as "basisAmount", a.basis_year as "basisYear", a.plan_version as "planVersion",
  a.declining_rate_pct as "decliningRatePct", a.fixed_asset_coa_id as "fixedAssetCoaId",
  a.depreciation_coa_id as "depreciationCoaId", a.plan_snapshot as "planSnapshot",
  a.disposal_year as "disposalYear", a.disposal_residual as "disposalResidual"`;
interface PostedRow {
  year: number;
  part: number;
  amount: string;
  book_value_start: string;
  book_value_end: string;
  booking_id: string | null;
  status: string | null;
  journal_draft_version: string | null;
  journal_group_id: string | null;
  posted_at: unknown;
  journal_amount: string | null;
  coa_id: string | null;
  counter_coa_id: string | null;
}

@Injectable()
export class AssetsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly bilanz: BilanzService,
  ) {}
  private get db(): DatabaseService['db'] {
    return this.database.db;
  }

  private async findById(
    id: string,
    exec: DbExecutor = this.db,
    lock = false,
  ): Promise<AssetRow> {
    uuid(id);
    if (lock) await assertWorkflowRecordActive(exec, 'asset', id);
    const result = await exec.execute(
      sql`select ${projection} from assets a where a.id=${id} and a.tenant_id=${tenantId()} ${lock ? sql`for update` : sql``}`,
    );
    const row = result.rows[0] as AssetRow | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return row;
  }
  private async postedRows(id: string, exec: DbExecutor): Promise<PostedRow[]> {
    const result =
      await exec.execute(sql`select d.year,d.part,d.amount,d.book_value_start,d.book_value_end,d.booking_id,
      b.status,b.journal_draft_version,b.journal_group_id,b.posted_at,b.amount as journal_amount,b.coa_id,b.counter_coa_id
      from asset_depreciations d left join bookings b on b.id=d.booking_id and b.tenant_id=d.tenant_id
      where d.asset_id=${id} and d.tenant_id=${tenantId()} order by d.year,d.part`);
    return result.rows as PostedRow[];
  }
  /** The stored plan over the fiscal years as they are now. */
  private async plan(row: AssetRow, exec: DbExecutor) {
    const stored = validatedFrozenPlan(row);
    if (!stored) conflict('asset_plan_review_required');
    const facts = await readYearFacts(exec);
    const yearsOf = (year: number) => fiscalYears(facts, year);
    const basis = {
      costMinor: Number(row.cost),
      acquiredAt: row.acquiredAt,
      usefulLifeYears: row.usefulLifeYears as number | null,
      method: row.method,
      decliningRatePct: row.decliningRatePct as number | null,
    };
    const plan = currentPlan(stored, basis, yearsOf);
    return { plan, stored, basis, yearsOf, facts };
  }
  private reconcile(
    row: AssetRow,
    plan: ScheduleRow[],
    posted: PostedRow[],
  ): void {
    for (const posting of posted) {
      const expected = plan.find((item) => yearKey(item) === yearKey(posting));
      if (
        !expected ||
        !posting.booking_id ||
        (posting.status !== 'posted' &&
          !protectedJournalDraft({ ...posting })) ||
        Number(posting.amount) !== expected.amount ||
        Number(posting.journal_amount) !== expected.amount ||
        Number(posting.book_value_start) !== expected.bookValueStart ||
        Number(posting.book_value_end) !== expected.bookValueEnd ||
        posting.coa_id !== row.depreciationCoaId ||
        posting.counter_coa_id !== row.fixedAssetCoaId
      )
        conflict('asset_journal_reconciliation_required');
    }
  }
  private async buildSchedule(
    row: AssetRow,
    exec: DbExecutor = this.db,
  ): Promise<ScheduleDto[]> {
    const posted = await this.postedRows(row.id, exec);
    if (!Array.isArray(row.planSnapshot)) {
      // Keep historical recorded amounts visible, but do not invent a fresh
      // plan from mutable categories or an unreviewed legal regime.
      return posted.map((item) => ({
        ...mapScheduleRow({
          year: item.year,
          part: item.part,
          amount: Number(item.amount),
          bookValueStart: Number(item.book_value_start),
          bookValueEnd: Number(item.book_value_end),
        }),
        booking_id: item.booking_id,
        posted: item.status === 'posted',
        pending: protectedJournalDraft({ ...item }),
        journal_draft_version: item.journal_draft_version,
        journal_group_id: item.journal_group_id,
      }));
    }
    const { plan, facts } = await this.plan(row, exec);
    this.reconcile(row, plan, posted);
    const postedFor = (item: ScheduleRow) =>
      posted.find((p) => yearKey(p) === yearKey(item));
    const disposal = await readDisposal(exec, row.id);
    if (disposal) {
      const last = fiscalYearAt(facts, disposal.disposed_at) ?? {
        year: Number(disposal.disposed_at.slice(0, 4)),
      };
      return [
        ...plan
          .filter((item) => yearKey(item) < yearKey(last))
          .map((item) => ({
            ...mapScheduleRow(item),
            booking_id: postedFor(item)?.booking_id ?? null,
            ...this.scheduleJournalState(postedFor(item)),
          })),
        {
          ...mapScheduleRow({
            year: last.year,
            amount: disposal.depreciation_amount,
            bookValueStart: disposal.book_value_start,
            bookValueEnd: disposal.residual_book_value,
          }),
          booking_id: disposal.depreciation_booking_id,
          posted: disposal.posted,
          pending: disposal.pending,
          journal_draft_version: disposal.journal_draft_version,
          journal_group_id: disposal.journal_group_id,
        },
      ];
    }
    return plan.map((item) => ({
      ...mapScheduleRow(item),
      booking_id: postedFor(item)?.booking_id ?? null,
      ...this.scheduleJournalState(postedFor(item)),
    }));
  }
  private scheduleJournalState(row: PostedRow | undefined) {
    return {
      posted: row?.status === 'posted',
      pending: !!row && protectedJournalDraft({ ...row }),
      journal_draft_version: row?.journal_draft_version ?? null,
      journal_group_id: row?.journal_group_id ?? null,
    };
  }
  async list(query: {
    archived?: unknown;
    method?: unknown;
    parent_id?: unknown;
  }): Promise<{ assets: AssetView[] }> {
    const method =
      query.method == null || query.method === '' ? null : text(query.method);
    if (method !== null && !METHODS.has(method)) bad();
    const parent =
      query.parent_id == null || query.parent_id === ''
        ? null
        : uuid(query.parent_id);
    const result = await this.db.execute(
      sql`select ${projection} from assets a where a.tenant_id=${tenantId()} and ${workflowRecordFilter('asset', sql`a.id`, query.archived === 'true')} ${method ? sql`and a.method=${method}` : sql``} ${parent ? sql`and a.parent_id=${parent}` : sql``} order by a.acquired_at desc, a.id`,
    );
    return {
      assets: await Promise.all(
        (result.rows as unknown as AssetRow[]).map(async (row) => ({
          ...mapAsset(row),
          ...(await readWorkflowRemoval(this.db, 'asset', row.id)),
        })),
      ),
    };
  }

  async register(query: Record<string, unknown>) {
    const { page, limit, offset } = paging(query);
    const search = searchText(query.search);
    if (typeof query.year !== 'string' || !/^[1-9]\d{3}$/.test(query.year))
      bad('bad_year');
    const year = Number(query.year);
    const status =
      query.status === undefined || query.status === ''
        ? null
        : text(query.status);
    if (status && !['active', 'depreciated', 'disposed'].includes(status))
      bad();
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read, read only`,
      );
      const report = await this.bilanz.assetRegister(year, tx);
      const raw = await tx.execute(sql`select ${projection} from assets a
        where a.tenant_id=${tenantId()} and a.acquired_at<=${`${year}-12-31`}
        and ${workflowRecordFilter('asset', sql`a.id`, query.archived === 'true')}
        order by a.acquired_at desc,a.id`);
      const rows = raw.rows as AssetRow[];
      const references = await this.references(rows, tx);
      const annual = new Map(report.assets.map((row) => [String(row.id), row]));
      const items: AssetRegisterRow[] = [];
      for (const row of rows) {
        const values = annual.get(row.id);
        if (!values) throw new Error('asset_register_row_missing');
        const item: AssetRegisterRow = {
          ...mapAsset(row),
          ...(await readWorkflowRemoval(tx, 'asset', row.id)),
          ...references.get(row.id)!,
          category_name:
            typeof values.category_name === 'string'
              ? values.category_name
              : null,
          asset_status: values.asset_status,
          planned_depreciation: values.planned_depreciation,
          posted_depreciation: values.posted_depreciation,
          book_value: values.verified_book_value,
          book_value_start: values.verified_book_value_start,
          reconciliation_status: values.reconciliation_status,
          pending_depreciation_years: values.pending_depreciation_years,
          pending_journal_depreciation_years:
            values.pending_journal_depreciation_years,
          acquisition_pending: values.acquisition_pending,
          disposal_pending: values.disposal_pending,
          disposed_at: values.disposed_at,
        };
        if (status && item.asset_status !== status) continue;
        if (
          search &&
          ![
            item.name,
            item.inventory_number,
            item.notes,
            item.category_name,
            item.acquired_at,
            ...item.documents.flatMap((d) => [d.number, d.filename]),
          ]
            .join(' ')
            .toLocaleLowerCase('de-DE')
            .includes(search)
        )
          continue;
        items.push(item);
      }
      const yearRows =
        await tx.execute(sql`select extract(year from min(acquired_at))::int as first,
        greatest(extract(year from max(acquired_at))::int,extract(year from current_date)::int,${year}::int) as last
        from assets where tenant_id=${tenantId()} and ${workflowRecordFilter('asset', sql`assets.id`, query.archived === 'true')}`);
      const available = yearRows.rows[0] as {
        first: number | null;
        last: number;
      };
      const years: number[] = [];
      for (
        let y = available.last;
        y >= Math.min(available.first ?? year, year);
        y--
      )
        years.push(y);
      const issues = [
        ...new Map(
          report.reconciliation.blocking_issues.map((issue) => [
            issue.code,
            { code: issue.code, message: issue.action },
          ]),
        ).values(),
      ];
      return {
        items: items.slice(offset, offset + limit),
        total: items.length,
        page,
        page_size: limit,
        year,
        years,
        issues,
      };
    });
  }

  private async references(
    rows: AssetRow[],
    exec: DbExecutor,
  ): Promise<Map<string, AssetReferences>> {
    const bookingsOf = (row: AssetRow) => [
      ...(row.bookingId ? [row.bookingId] : []),
      ...extraAcquisitions(row.planSnapshot),
    ];
    const documents = await acquisitionDocuments(exec, [
      ...new Set(rows.flatMap(bookingsOf)),
    ]);
    const accounts = await assetAccounts(exec, [
      ...new Set(
        rows.flatMap((row) =>
          [row.fixedAssetCoaId, row.depreciationCoaId].filter(
            (id): id is string => !!id,
          ),
        ),
      ),
    ]);
    return new Map(
      rows.map((row) => [
        row.id,
        {
          documents: [
            ...new Map(
              bookingsOf(row)
                .flatMap((id) => documents.get(id) ?? [])
                .map((d) => [d.id, documentRef(d)]),
            ).values(),
          ],
          fixed_asset_account: accountRef(
            accounts.get(row.fixedAssetCoaId ?? ''),
          ),
          depreciation_account: accountRef(
            accounts.get(row.depreciationCoaId ?? ''),
          ),
        },
      ]),
    );
  }

  async acquisitions(query: Record<string, unknown>) {
    const { page, limit, offset } = paging(query);
    const search = searchText(query.search);
    const searchAmount = searchedAmount(search);
    const documentId =
      query.document_id === undefined ? null : uuid(query.document_id);
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read, read only`,
      );
      const found = await tx.execute(sql`select b.id from bookings b
        join chart_of_accounts c on c.tenant_id=b.tenant_id and c.id=b.coa_id and c.number in ('470','500','670')
        where b.tenant_id=${tenantId()} and b.type='entry' and (b.status='posted' or (b.status='draft' and b.journal_draft_version='period-lock-v1' and b.journal_group_id is not null and b.posted_at is null)) and b.amount>0
          and ${workflowRecordFilter('booking', sql`b.id`)}
          and not exists(select 1 from assets a where a.tenant_id=b.tenant_id and ${isAcquisitionSql('a', sql`b.id`)})
        order by b.booking_date desc,b.id`);
      const rows = (await acquisitionEntries(
        tx,
        (found.rows as Array<{ id: string }>).map((r) => r.id),
      )) as Array<
        Record<string, unknown> & {
          id: string;
          booking_date: string;
          coa_id: string;
        }
      >;
      const facts = await readYearFacts(tx);
      const closed = await tx.execute(
        sql`select period from accounting_periods where tenant_id=${tenantId()} and locked`,
      );
      const locked = new Set(
        (closed.rows as Array<{ period: string }>).map((r) => r.period),
      );
      const accounts = await assetAccounts(tx, undefined, true);
      const candidates = rows.filter((row) => {
        const fixed = accounts.get(row.coa_id);
        return (
          !!fixed &&
          !locked.has(yearEnd(facts, row.booking_date).slice(0, 7)) &&
          acquisitionProblem([row], {
            ids: [row.id],
            fixed,
            cost: acquisitionCost(row) ?? -1,
            acquired_at: row.booking_date,
            same_year: () => true,
          }) === null &&
          ['linear', 'gwg'].some((method) =>
            [...accounts.values()].some((expense) =>
              accountMappingMatches(fixed, expense, method),
            ),
          )
        );
      });
      const documents = await acquisitionDocuments(
        tx,
        candidates.map((row) => row.id),
        true,
      );
      const items: Acquisition[] = [];
      for (const row of candidates) {
        const cost = acquisitionCost(row);
        if (cost === null) continue;
        const fixed = accounts.get(row.coa_id);
        if (!fixed) continue;
        const refs = documents.get(row.id) ?? [];
        if (
          !refs.some((d) => d.has_original) ||
          (documentId && !refs.some((d) => d.id === documentId))
        )
          continue;
        const methods: Acquisition['allowed_methods'] = [];
        let depreciation: AccountRef | null = null;
        for (const method of ['linear', 'declining', 'gwg'] as const) {
          const expense = [...accounts.values()].find((account) =>
            accountMappingMatches(fixed, account, method),
          );
          if (
            !expense ||
            !computeSchedule({
              costMinor: cost,
              acquiredAt: row.booking_date,
              usefulLifeYears: 1,
              method,
            }).length
          )
            continue;
          methods.push(method);
          depreciation = accountRef(expense);
        }
        if (!methods.length || !depreciation) continue;
        const item: Acquisition = {
          id: row.id,
          pending: protectedJournalDraft(row),
          journal_draft_version: row.journal_draft_version as string | null,
          journal_group_id: row.journal_group_id as string | null,
          booking_date: row.booking_date,
          amount: cost,
          amount_eur: toEur(cost),
          currency: String(row.currency),
          document_number: String(row.document_number),
          notes: String(row.notes),
          fixed_asset_account: accountRef(fixed)!,
          depreciation_account: depreciation,
          allowed_methods: methods,
          documents: refs.map(documentRef),
        };
        if (
          search &&
          cost !== searchAmount &&
          ![
            item.document_number,
            item.notes,
            item.booking_date,
            item.booking_date.split('-').reverse().join('.'),
            item.amount_eur,
            item.amount_eur.replace('.', ','),
            String(item.amount),
            ...item.documents.flatMap((d) => [d.number, d.filename]),
          ]
            .join(' ')
            .toLocaleLowerCase('de-DE')
            .includes(search)
        )
          continue;
        items.push(item);
      }
      return {
        items: items.slice(offset, offset + limit),
        total: items.length,
        page,
        page_size: limit,
      };
    });
  }

  private async checkAccounts(
    exec: DbExecutor,
    fixed: string | null,
    expense: string | null,
    method: string,
    lock = true,
  ) {
    if (!fixed || !expense || fixed === expense) bad('asset_accounts_invalid');
    if (lock) {
      await assertWorkflowRecordActive(exec, 'skr', fixed);
      await assertWorkflowRecordActive(exec, 'skr', expense);
    }
    const result = await exec.execute(
      sql`select id,framework,number,name from chart_of_accounts where tenant_id=${tenantId()} and id in (${fixed},${expense}) and ${workflowRecordFilter('skr', sql`chart_of_accounts.id`)} order by id ${lock ? sql`for share` : sql``}`,
    );
    const rows = result.rows as Array<{
      id: string;
      framework: string;
      number: string;
      name: string;
    }>;
    const asset = rows.find((row) => row.id === fixed);
    const depreciation = rows.find((row) => row.id === expense);
    if (!accountMappingMatches(asset, depreciation, method))
      bad('asset_accounts_invalid');
    return { fixed: asset!, expense: depreciation! };
  }
  private async checkAcquisition(
    exec: DbExecutor,
    ids: string[],
    fixed: AccountRef,
    cost: number,
    acquiredAt: string,
    facts: Awaited<ReturnType<typeof readYearFacts>>,
    lock = true,
  ) {
    if (lock)
      for (const id of ids)
        await assertWorkflowRecordActive(exec, 'booking', id);
    const entries = await acquisitionEntries(exec, ids, lock);
    const end = yearEnd(facts, acquiredAt);
    const problem = acquisitionProblem(entries, {
      ids,
      fixed,
      cost,
      acquired_at: acquiredAt,
      same_year: (day) => yearEnd(facts, day) === end,
    });
    if (problem)
      throw new BadRequestException({
        error: 'asset_acquisition_mismatch',
        ...problem,
      });
    return entries;
  }
  private async prepareCreate(
    exec: DbExecutor,
    data: CreateAssetInput,
    lock: boolean,
  ) {
    const name = text(data.name).trim();
    const method = text(data.method);
    const acquiredAt = text(data.acquired_at);
    const acquired = parseAcquiredAt(acquiredAt);
    const cost = money(data.cost_eur);
    const category = uuid(data.category_id);
    const parent = uuid(data.parent_id);
    const bookingId = uuid(data.booking_id);
    const fixed = uuid(data.fixed_asset_coa_id);
    const expense = uuid(data.depreciation_coa_id);
    let life = lifeOf(data.useful_life_years);
    if (!name || name.length > 255 || !METHODS.has(method) || !acquired) bad();
    if (method === 'gwg' && cost > 8_000_000)
      throw new BadRequestException({
        error: 'asset_gwg_limit',
        message: `${formatDe(cost)} € sind mehr als 800 € netto. Damit ist es kein geringwertiges Wirtschaftsgut (§ 6 Abs. 2 EStG). Buche den Kauf auf 500 und schreibe ihn über die Nutzungsdauer ab.`,
      });
    if (!bookingId) bad('asset_acquisition_required');
    const extras = bookingIds(data.extra_booking_ids);
    if (extras.includes(bookingId)) bad('asset_acquisition_already_linked');
    if (
      data.movable_asset !== true ||
      (method === 'gwg' && (data.independently_usable !== true || parent))
    )
      bad('asset_eligibility_required');
    if (method !== 'declining' && data.declining_rate_pct != null) bad();
    if (
      data.declining_rate_pct != null &&
      typeof data.declining_rate_pct !== 'string' &&
      typeof data.declining_rate_pct !== 'number'
    )
      bad();
    const notes = text(data.notes);
    const expected = data.expected_fingerprint;
    if (
      expected !== undefined &&
      (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected))
    )
      bad();
    const tid = tenantId();
    const facts = await readYearFacts(exec);
    // The entry changes nothing in the month of the purchase. It must not be
    // added once the last month of the year is locked: depreciation goes there.
    const lastDay = yearEnd(facts, acquiredAt);
    await assertPeriodOpen(exec, lastDay);
    if (lock) {
      // Inventory and duplicate checks remain serialized by the writer.
      await exec.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`asset-inventory:${tid}:${acquired.year}`},0))`,
      );
    }
    if (category) {
      const cat = (
        await exec.execute(
          sql`select useful_life_years from asset_categories where id=${category} ${lock ? sql`for share` : sql``}`,
        )
      ).rows[0] as { useful_life_years: string | null } | undefined;
      if (!cat) bad('asset_category_invalid');
      if (life === null) life = lifeOf(cat.useful_life_years);
    }
    const parentRow = parent ? await this.findById(parent, exec, lock) : null;
    if (
      parentRow &&
      (await readWorkflowRemoval(exec, 'asset', parentRow.id)).archived
    )
      conflict('workflow_record_archived');
    if (parentRow && (await readDisposal(exec, parentRow.id)))
      conflict('asset_already_disposed');
    const accounts = await this.checkAccounts(
      exec,
      fixed,
      expense,
      method,
      lock,
    );
    const all = [bookingId, ...extras];
    const acquisition = await this.checkAcquisition(
      exec,
      all,
      accounts.fixed,
      cost,
      acquiredAt,
      facts,
      lock,
    );
    const duplicate = await exec.execute(
      sql`select a.id from assets a where a.tenant_id=${tid} and (${sql.join(
        all.map((id) => isAcquisitionSql('a', sql`${id}::uuid`)),
        sql` or `,
      )})`,
    );
    if (duplicate.rows.length) conflict('asset_acquisition_already_linked');
    const evidence = await acquisitionDocuments(exec, all, true);
    if (all.some((id) => !(evidence.get(id) ?? []).some((d) => d.has_original)))
      bad('asset_acquisition_evidence_required');
    const documents = all.flatMap((id) => evidence.get(id) ?? []);
    if (lock)
      for (const document of documents)
        await assertWorkflowRecordActive(exec, 'document', document.id);
    const rate =
      method === 'declining'
        ? normalizeDecliningRate(
            data.declining_rate_pct == null
              ? null
              : Number(data.declining_rate_pct),
            life,
          )
        : null;
    const plan = withExtraAcquisitions(
      computeSchedule(
        {
          costMinor: cost,
          acquiredAt,
          usefulLifeYears: life,
          method,
          decliningRatePct: rate,
        },
        (year) => fiscalYears(facts, year),
      ),
      extras,
    );
    if ((method === 'declining' && rate === null) || !plan.length)
      bad('asset_depreciation_unsupported');
    const normalized = {
      name,
      method,
      acquiredAt,
      cost,
      category,
      parent,
      bookingId,
      fixed,
      expense,
      life,
      notes,
      rate,
      independentlyUsable: data.independently_usable === true,
    };
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          version: 'asset-preview-v2',
          tenant: tid,
          input: normalized,
          accounts,
          acquisition,
          documents,
          parent: parentRow,
          period: { date: lastDay, locked: false },
          plan,
        }),
      )
      .digest('hex');
    return { ...normalized, acquired, plan, fingerprint };
  }

  async preview(
    data: CreateAssetInput,
  ): Promise<{ schedule: ScheduleDto[]; fingerprint: string }> {
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read, read only`,
      );
      const prepared = await this.prepareCreate(tx, data, false);
      return {
        schedule: prepared.plan.map((row) => ({
          ...mapScheduleRow(row),
          posted: false,
          booking_id: null,
        })),
        fingerprint: prepared.fingerprint,
      };
    });
  }

  async create(data: CreateAssetInput): Promise<AssetDto> {
    return this.database.transaction(async (tx) => {
      const tid = tenantId();
      await tx.execute(sql`select journal_lock_tenant(${tid}::uuid)`);
      const prepared = await this.prepareCreate(tx, data, true).catch(
        (error: unknown) => {
          if (
            data.expected_fingerprint !== undefined &&
            error instanceof HttpException
          ) {
            const response = error.getResponse();
            const code =
              typeof response === 'object' &&
              response !== null &&
              'error' in response
                ? String(response.error)
                : '';
            if (
              [
                'period_locked',
                'asset_category_invalid',
                'asset_accounts_invalid',
                'asset_acquisition_mismatch',
                'asset_acquisition_evidence_required',
                'asset_depreciation_unsupported',
                'asset_already_disposed',
                'not_found',
              ].includes(code)
            )
              conflict('asset_preview_changed');
          }
          throw error;
        },
      );
      if (
        data.expected_fingerprint !== undefined &&
        data.expected_fingerprint !== prepared.fingerprint
      )
        conflict('asset_preview_changed');
      const {
        name,
        method,
        acquiredAt,
        cost,
        category,
        parent,
        bookingId,
        fixed,
        expense,
        life,
        notes,
        rate,
        plan,
      } = prepared;
      const yy = acquiredAt.slice(2, 4);
      const prefix = `INV-${yy}-`;
      const res = await tx.execute(
        sql`select coalesce(max(substring(inventory_number from 8)::integer),0) as max from assets where tenant_id=${tid} and inventory_number ~ ${`^${prefix}[0-9]+$`}`,
      );
      const inventory = `${prefix}${String(Number((res.rows[0] as { max: number }).max) + 1).padStart(3, '0')}`;
      const id = randomUUID();
      await tx.execute(sql`insert into assets(id,tenant_id,inventory_number,name,category_id,acquired_at,cost,method,useful_life_years,parent_id,booking_id,notes,basis_amount,basis_year,plan_version,declining_rate_pct,fixed_asset_coa_id,depreciation_coa_id,plan_snapshot,disposal_year,disposal_residual)
        values(${id},${tid},${inventory},${name},${category},${acquiredAt},${cost},${method},${life},${parent},${bookingId},${notes},${cost},${plan[0].year},1,${rate},${fixed},${expense},${JSON.stringify(plan)}::jsonb,null,null)`);
      const row = await this.findById(id, tx);
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'asset.create',
        entity: 'asset',
        entityId: id,
        after: {
          ...row,
          movable_asset: true,
          independently_usable: data.independently_usable === true,
          legal_rule:
            method === 'declining'
              ? 'EStG-7-2-2025-07'
              : method === 'gwg'
                ? 'EStG-6-2'
                : 'EStG-7-1',
        },
      });
      return mapAsset(row);
    });
  }
  async get(id: string): Promise<
    AssetView &
      AssetReferences & {
        schedule: ScheduleDto[];
        children: { id: string; inventory_number: string; name: string }[];
        disposal: DisposalDto | null;
      }
  > {
    const row = await this.findById(id);
    const children = await this.db.execute(
      sql`select id,inventory_number,name from assets where parent_id=${id} and tenant_id=${tenantId()} order by inventory_number`,
    );
    return {
      ...mapAsset(row),
      ...(await readWorkflowRemoval(this.db, 'asset', id)),
      ...(await this.references([row], this.db)).get(row.id)!,
      schedule: await this.buildSchedule(row),
      disposal: await readDisposal(this.db, id),
      children: children.rows as {
        id: string;
        inventory_number: string;
        name: string;
      }[],
    };
  }
  async schedule(id: string): Promise<{ schedule: ScheduleDto[] }> {
    return { schedule: await this.buildSchedule(await this.findById(id)) };
  }
  async update(id: string, data: UpdateAssetInput): Promise<AssetDto> {
    return this.database.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      const row = await this.findById(id, tx, true);
      if (
        Object.entries(data).some(
          ([key, value]) =>
            value !== undefined && key !== 'name' && key !== 'notes',
        )
      )
        conflict('asset_financial_history_immutable');
      const name = data.name === undefined ? row.name : text(data.name).trim();
      const notes = data.notes === undefined ? row.notes : text(data.notes);
      if (!name || name.length > 255) bad();
      await tx.execute(
        sql`update assets set name=${name},notes=${notes} where id=${id} and tenant_id=${tenantId()}`,
      );
      const after = await this.findById(id, tx);
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'asset.metadata',
        entity: 'asset',
        entityId: id,
        before: row,
        after,
      });
      return mapAsset(after);
    });
  }
  async remove(id: string) {
    uuid(id);
    return this.database.transaction((tx) =>
      removeWorkflowRecord(tx, 'asset', id, currentTenant().email),
    );
  }
  async runDepreciation(
    id: string,
    year: number,
  ): Promise<RunDepreciationResult> {
    if (!Number.isInteger(year) || year < 2000 || year > 2200) bad();
    return this.database.transaction(async (tx) => {
      // Match the journal's lock order before acquiring any row lock. A
      // concurrent period lock/reversal must not deadlock with an AfA run.
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      const row = await this.findById(id, tx, true);
      if (await readDisposal(tx, id)) conflict('asset_already_disposed');
      const { plan, stored, facts } = await this.plan(row, tx);
      const posted = await this.postedRows(id, tx);
      this.reconcile(row, plan, posted);
      const isPosted = (item: ScheduleRow) =>
        posted.some((p) => yearKey(p) === yearKey(item));
      // Two fiscal years can end in one calendar year: the open one is next.
      const inYear = plan.filter((item) => item.year === year);
      const target =
        inYear.find((item) => item.amount > 0 && !isPosted(item)) ??
        inYear.at(-1);
      const existing =
        target && posted.find((p) => yearKey(p) === yearKey(target));
      if (existing)
        return {
          posted: false,
          reason:
            existing.status === 'posted' ? 'already_posted' : 'already_pending',
          pending: protectedJournalDraft({ ...existing }),
          journal_draft_version: existing.journal_draft_version,
          journal_group_id: existing.journal_group_id,
          booking_id: existing.booking_id!,
        };
      if (!target || target.amount === 0)
        return { posted: false, reason: 'no_depreciation' };
      if (
        plan.some(
          (item) =>
            yearKey(item) < yearKey(target) &&
            item.amount > 0 &&
            !isPosted(item),
        )
      )
        conflict('asset_prior_depreciation_missing');
      const date = rowEnd(target);
      await assertPeriodOpen(tx, date);
      const accounts = await this.checkAccounts(
        tx,
        row.fixedAssetCoaId ?? null,
        row.depreciationCoaId ?? null,
        row.method,
      );
      if (!row.bookingId || !row.fixedAssetCoaId)
        conflict('asset_acquisition_required');
      await this.checkAcquisition(
        tx,
        [row.bookingId, ...extraAcquisitions(row.planSnapshot)],
        accounts.fixed,
        Number(row.cost),
        row.acquiredAt,
        facts,
      );
      const bookingId = randomUUID();
      const journalGroupId = randomUUID();
      assertAssetTaxComponent('asset-depreciation', date, target.amount, id);
      await tx.execute(sql`insert into bookings(id,tenant_id,type,booking_date,tax_date,coa_id,counter_coa_id,amount,tax_rate,tax_amount,currency,document_number,notes,tax_category,posting_kind,status,posted_at,journal_draft_version,journal_group_id,
        tax_subcase,tax_rate_status,input_tax_deduction,input_tax_deduction_percent,input_tax_deduction_basis,input_tax_deduction_reason,tax_context,tax_model_version,tax_rule_version)
        values(${bookingId},${tenantId()},'entry',${date},${date},${row.depreciationCoaId},${row.fixedAssetCoaId},${target.amount},null,0,'EUR',${row.inventoryNumber},${`AfA ${year} ${row.inventoryNumber}`},null,'asset-depreciation','draft',null,'period-lock-v1',${journalGroupId},
        null,'not-applicable','not-applicable',null,null,null,'{}'::jsonb,${TAX_MODEL_VERSION},${taxRuleVersionFor({}, date)})`);
      if (plan !== stored) {
        // The fiscal year moved: posted years stay, the open ones follow it.
        await tx.execute(
          sql`update assets set plan_snapshot=${JSON.stringify(withExtraAcquisitions(plan, extraAcquisitions(stored)))}::jsonb,
            basis_year=${plan[0].year}, plan_version=plan_version+1
            where tenant_id=${tenantId()} and id=${id}`,
        );
        await writeAudit(tx, {
          actor: currentTenant().email,
          action: 'asset.plan.fiscal_year',
          entity: 'asset',
          entityId: id,
          before: { plan: stored, plan_version: row.planVersion },
          after: { plan },
        });
      }
      // Never upsert a historical amount. Row locking serializes retry runs;
      // the primary key rejects anything outside this writer's discipline.
      await tx.execute(sql`insert into asset_depreciations(asset_id,tenant_id,year,part,amount,book_value_start,book_value_end,booking_id)
        values(${id},${tenantId()},${year},${target.part ?? 0},${target.amount},${target.bookValueStart},${target.bookValueEnd},${bookingId})`);
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'asset.depreciate',
        entity: 'asset',
        entityId: id,
        after: {
          ...target,
          booking_id: bookingId,
          plan_version: row.planVersion,
          pending: true,
          journal_draft_version: 'period-lock-v1',
          journal_group_id: journalGroupId,
        },
      });
      return {
        posted: false,
        pending: true,
        journal_draft_version: 'period-lock-v1',
        journal_group_id: journalGroupId,
        amount: target.amount,
        amount_eur: toEur(target.amount),
        booking_id: bookingId,
      };
    });
  }
  async dispose(id: string, input: DisposeAssetInput): Promise<DisposalDto> {
    if (currentTenant().role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
    if (
      !input.disposed_at ||
      input.disposal_year !== undefined ||
      input.note !== undefined
    )
      bad('asset_disposal_dated_evidence_required');
    const day = text(input.disposed_at);
    if (!parseAcquiredAt(day)) bad('asset_disposal_date_invalid');
    const reason = text(input.reason).trim();
    const kind = text(input.kind);
    const document = uuid(input.document_id);
    const residualCoa = uuid(input.residual_coa_id);
    const invoice = uuid(input.sale_invoice_id);
    const revenue = uuid(input.sale_revenue_booking_id);
    if (!reason || reason.length > 2000 || !document || !residualCoa)
      bad('asset_disposal_dated_evidence_required');
    if (!['scrapping', 'invoiced-sale'].includes(kind))
      bad('asset_disposal_special_case_unsupported');
    if (
      (kind === 'scrapping' && (invoice || revenue)) ||
      (kind === 'invoiced-sale' && (!invoice || !revenue))
    )
      bad('asset_disposal_sale_evidence_required');
    try {
      return await this.database.transaction(
        async (tx) => {
          const tid = tenantId();
          await tx.execute(sql`set local lock_timeout='5s'`);
          await tx.execute(sql`select journal_lock_tenant(${tid}::uuid)`);
          const row = await this.findById(id, tx, true);
          if (await readDisposal(tx, id)) conflict('asset_already_disposed');
          const { plan, basis, yearsOf, facts } = await this.plan(row, tx);
          const posted = await this.postedRows(id, tx);
          this.reconcile(row, plan, posted);
          if (day < row.acquiredAt) bad('asset_disposal_date_invalid');
          await assertPeriodOpen(tx, day);
          const last = yearKey(
            fiscalYearAt(facts, day) ?? { year: Number(day.slice(0, 4)) },
          );
          if (posted.some((p) => yearKey(p) >= last))
            conflict('asset_disposal_depreciation_conflict');
          if (
            plan.some(
              (p) =>
                yearKey(p) < last &&
                p.amount > 0 &&
                !posted.some((d) => yearKey(d) === yearKey(p)),
            )
          )
            conflict('asset_prior_depreciation_missing');
          const accounts = await this.checkAccounts(
            tx,
            row.fixedAssetCoaId,
            row.depreciationCoaId,
            row.method,
          );
          await this.checkAcquisition(
            tx,
            [row.bookingId!, ...extraAcquisitions(row.planSnapshot)],
            accounts.fixed,
            Number(row.cost),
            row.acquiredAt,
            facts,
          );
          const evidence = await disposalEvidence(tx, document);
          await assertWorkflowRecordActive(tx, 'skr', residualCoa);
          if (invoice) await assertWorkflowRecordActive(tx, 'invoice', invoice);
          if (revenue) await assertWorkflowRecordActive(tx, 'booking', revenue);
          // Lock external sources before computing the immutable snapshot. Raw
          // invoice cancellation/reversal uses the same tenant journal lock.
          await tx.execute(
            sql`select id from chart_of_accounts where tenant_id=${tid} and id=${residualCoa} for share`,
          );
          if (invoice)
            await tx.execute(
              sql`select id from invoices where tenant_id=${tid} and id=${invoice} for update`,
            );
          if (revenue)
            await tx.execute(
              sql`select id from bookings where tenant_id=${tid} and id=${revenue} for update`,
            );
          const calendar = plan.every(
            (p) => p.to === undefined && p.part === undefined,
          );
          const value = calendar
            ? (
                (
                  await tx.execute(
                    sql`select asset_disposal_values(a,${day}::date) as values from assets a where tenant_id=${tid} and id=${id}`,
                  )
                ).rows[0] as { values: ReturnType<typeof disposalValues> }
              ).values
            : disposalValues(plan, basis, day, yearsOf);
          const disposalId = randomUUID();
          const journalGroupId = randomUUID();
          const afaBooking =
            value.depreciation_amount > 0 ? randomUUID() : null;
          const residualBooking =
            value.residual_book_value > 0 ? randomUUID() : null;
          for (const leg of [
            {
              id: afaBooking,
              amount: value.depreciation_amount,
              coa: row.depreciationCoaId,
              kind: 'asset-disposal-depreciation',
            },
            {
              id: residualBooking,
              amount: value.residual_book_value,
              coa: residualCoa,
              kind: 'asset-disposal-residual',
            },
          ]) {
            if (!leg.id) continue;
            assertAssetTaxComponent(leg.kind, day, leg.amount, id, disposalId);
            await tx.execute(sql`insert into bookings(id,tenant_id,type,booking_date,tax_date,coa_id,counter_coa_id,amount,tax_rate,tax_amount,currency,document_number,notes,tax_category,posting_kind,status,posted_at,journal_draft_version,journal_group_id,
            tax_subcase,tax_rate_status,input_tax_deduction,input_tax_deduction_percent,input_tax_deduction_basis,input_tax_deduction_reason,tax_context,tax_model_version,tax_rule_version)
            values(${leg.id},${tid},'entry',${day},${day},${leg.coa},${row.fixedAssetCoaId},${leg.amount},null,0,'EUR',${row.inventoryNumber},${reason},null,${leg.kind},'draft',null,'period-lock-v1',${journalGroupId},
            null,'not-applicable','not-applicable',null,null,null,'{}'::jsonb,${TAX_MODEL_VERSION},${taxRuleVersionFor({}, day)})`);
            await tx.execute(
              sql`insert into booking_documents(tenant_id,booking_id,document_id) values(${tid},${leg.id},${document})`,
            );
          }
          await tx.execute(sql`insert into asset_disposals(id,tenant_id,asset_id,disposed_at,kind,reason,document_id,document_sha256,document_bytes,residual_coa_id,sale_invoice_id,sale_revenue_booking_id,book_value_start,depreciation_amount,residual_book_value,depreciation_booking_id,residual_booking_id,snapshot,created_by)
          values(${disposalId},${tid},${id},${day},${kind},${reason},${document},${evidence.hash},${evidence.bytes},${residualCoa},${invoice},${revenue},${value.book_value_start},${value.depreciation_amount},${value.residual_book_value},${afaBooking},${residualBooking},asset_disposal_snapshot(${tid}::uuid,${id}::uuid,${document}::uuid,${invoice}::uuid),${currentTenant().email})`);
          const result = (await readDisposal(tx, id))!;
          await writeAudit(tx, {
            actor: currentTenant().email,
            action: 'asset.dispose',
            entity: 'asset',
            entityId: id,
            reason,
            after: result,
          });
          return result;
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
        if (pg.code === '23505') conflict('asset_disposal_duplicate');
        if (pg.code === '23503') conflict('asset_disposal_reference_invalid');
        if (
          pg.code === '23514' &&
          (pg.message?.startsWith('asset_') || pg.message === 'period_locked')
        )
          conflict(pg.message);
        if (['55P03', '40P01', '40001'].includes(pg.code ?? ''))
          conflict('asset_disposal_busy');
        if (pg.cause === cause) break;
        cause = pg.cause;
      }
      throw error;
    }
  }
}
