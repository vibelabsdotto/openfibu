import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { Asset } from '../db/assets_time';
import { toEur, toMinor } from '../money';
import {
  computeSchedule,
  normalizeDecliningRate,
  parseAcquiredAt,
  type ScheduleRow,
} from './depreciation';
import { DatabaseService } from '../database/database.service';
import { currentTenant, tenantId } from '../common/tenant';
import { writeAudit, type DbExecutor } from '../common/audit';
import { assertPeriodOpen } from '../common/periods';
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
  fixed_asset_coa_id?: unknown;
  depreciation_coa_id?: unknown;
  movable_asset?: unknown;
  independently_usable?: unknown;
  notes?: unknown;
}
export type UpdateAssetInput = Partial<CreateAssetInput>;
export interface RunDepreciationResult {
  posted: boolean;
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
  notes: string;
  fixed_asset_coa_id: string | null;
  depreciation_coa_id: string | null;
  declining_rate_pct: number | null;
  plan_version: number;
  schedule_status: 'frozen' | 'review_required';
}
export interface ScheduleDto {
  year: number;
  amount: number;
  amount_eur: string;
  book_value_start: number;
  book_value_start_eur: string;
  book_value_end: number;
  book_value_end_eur: string;
  booking_id?: string | null;
  posted?: boolean;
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
  amount: string;
  book_value_start: string;
  book_value_end: string;
  booking_id: string | null;
  status: string | null;
  journal_amount: string | null;
  coa_id: string | null;
  counter_coa_id: string | null;
}

@Injectable()
export class AssetsService {
  constructor(private readonly database: DatabaseService) {}
  private get db(): DatabaseService['db'] {
    return this.database.db;
  }

  private async findById(
    id: string,
    exec: DbExecutor = this.db,
    lock = false,
  ): Promise<AssetRow> {
    uuid(id);
    const result = await exec.execute(
      sql`select ${projection} from assets a where a.id=${id} and a.tenant_id=${tenantId()} ${lock ? sql`for update` : sql``}`,
    );
    const row = result.rows[0] as AssetRow | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return row;
  }
  private async postedRows(id: string, exec: DbExecutor): Promise<PostedRow[]> {
    const result =
      await exec.execute(sql`select d.year,d.amount,d.book_value_start,d.book_value_end,d.booking_id,
      b.status,b.amount as journal_amount,b.coa_id,b.counter_coa_id
      from asset_depreciations d left join bookings b on b.id=d.booking_id and b.tenant_id=d.tenant_id
      where d.asset_id=${id} and d.tenant_id=${tenantId()} order by d.year`);
    return result.rows as PostedRow[];
  }
  private frozenPlan(row: AssetRow): ScheduleRow[] {
    const plan = row.planSnapshot;
    if (!Array.isArray(plan) || !plan.length || row.disposalYear != null)
      conflict('asset_plan_review_required');
    let value = Number(row.basisAmount);
    if (
      !Number.isSafeInteger(value) ||
      value <= 0 ||
      value !== Number(row.cost)
    )
      conflict('asset_plan_review_required');
    let year = Number(row.basisYear);
    for (const item of plan) {
      if (
        !Number.isInteger(item.year) ||
        item.year !== year ||
        !Number.isSafeInteger(item.amount) ||
        item.amount < 0 ||
        item.bookValueStart !== value ||
        item.bookValueEnd !== value - item.amount ||
        item.bookValueEnd < 0
      )
        conflict('asset_plan_review_required');
      value = item.bookValueEnd;
      year++;
    }
    if (value !== 0) conflict('asset_plan_review_required');
    return plan;
  }
  private reconcile(
    row: AssetRow,
    plan: ScheduleRow[],
    posted: PostedRow[],
  ): void {
    for (const posting of posted) {
      const expected = plan.find((item) => item.year === posting.year);
      if (
        !expected ||
        !posting.booking_id ||
        posting.status !== 'posted' ||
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
          amount: Number(item.amount),
          bookValueStart: Number(item.book_value_start),
          bookValueEnd: Number(item.book_value_end),
        }),
        booking_id: item.booking_id,
        posted: item.status === 'posted',
      }));
    }
    const plan = this.frozenPlan(row);
    this.reconcile(row, plan, posted);
    const disposal = await readDisposal(exec, row.id);
    if (disposal) {
      const year = Number(disposal.disposed_at.slice(0, 4));
      return [
        ...plan
          .filter((item) => item.year < year)
          .map((item) => ({
            ...mapScheduleRow(item),
            booking_id:
              posted.find((p) => p.year === item.year)?.booking_id ?? null,
            posted: posted.some((p) => p.year === item.year),
          })),
        {
          ...mapScheduleRow({
            year,
            amount: disposal.depreciation_amount,
            bookValueStart: disposal.book_value_start,
            bookValueEnd: disposal.residual_book_value,
          }),
          booking_id: disposal.depreciation_booking_id,
          posted: true,
        },
      ];
    }
    return plan.map((item) => ({
      ...mapScheduleRow(item),
      booking_id: posted.find((p) => p.year === item.year)?.booking_id ?? null,
      posted: posted.some((p) => p.year === item.year),
    }));
  }
  async list(query: {
    method?: unknown;
    parent_id?: unknown;
  }): Promise<{ assets: AssetDto[] }> {
    const method =
      query.method == null || query.method === '' ? null : text(query.method);
    if (method !== null && !METHODS.has(method)) bad();
    const parent =
      query.parent_id == null || query.parent_id === ''
        ? null
        : uuid(query.parent_id);
    const result = await this.db.execute(
      sql`select ${projection} from assets a where a.tenant_id=${tenantId()} ${method ? sql`and a.method=${method}` : sql``} ${parent ? sql`and a.parent_id=${parent}` : sql``} order by a.acquired_at desc, a.id`,
    );
    return { assets: (result.rows as unknown as AssetRow[]).map(mapAsset) };
  }

  private async checkAccounts(
    exec: DbExecutor,
    fixed: string | null,
    expense: string | null,
    method: string,
  ): Promise<void> {
    if (!fixed || !expense || fixed === expense) bad('asset_accounts_invalid');
    const result = await exec.execute(
      sql`select id,framework,number from chart_of_accounts where tenant_id=${tenantId()} and id in (${fixed},${expense}) for share`,
    );
    const rows = result.rows as Array<{
      id: string;
      framework: string;
      number: string;
    }>;
    const asset = rows.find((row) => row.id === fixed);
    const depreciation = rows.find((row) => row.id === expense);
    // Only these reviewed SKR04 seed mappings are supported. Vehicles,
    // buildings, financial assets and pooled assets need separate workflows.
    const allowedFixed = method === 'gwg' ? ['670'] : ['470', '500'];
    if (
      asset?.framework !== '04' ||
      depreciation?.framework !== '04' ||
      !allowedFixed.includes(asset.number) ||
      depreciation.number !== (method === 'gwg' ? '6260' : AFA_EXPENSE_ACCOUNT)
    )
      bad('asset_accounts_invalid');
  }
  private async checkAcquisition(
    exec: DbExecutor,
    bookingId: string,
    fixed: string,
    cost: number,
    acquiredAt: string,
  ): Promise<void> {
    const result = await exec.execute(
      sql`select type,booking_date::text,coa_id,counter_coa_id,amount,tax_amount,currency,status,posting_kind,reversal_of from bookings where id=${bookingId} and tenant_id=${tenantId()} for update`,
    );
    const entry = result.rows[0] as Record<string, unknown> | undefined;
    // This slice accepts a separately posted net acquisition leg only. It
    // does not guess VAT, opening balances, allocations, or import direction.
    if (
      !entry ||
      entry.type !== 'entry' ||
      entry.status !== 'posted' ||
      entry.currency !== 'EUR' ||
      entry.coa_id !== fixed ||
      !entry.counter_coa_id ||
      entry.counter_coa_id === fixed ||
      Number(entry.amount) !== cost ||
      Number(entry.tax_amount) !== 0 ||
      entry.booking_date !== acquiredAt ||
      entry.reversal_of ||
      entry.posting_kind === 'import'
    )
      bad('asset_acquisition_mismatch');
  }
  async create(data: CreateAssetInput): Promise<AssetDto> {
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
    if (method === 'gwg' && cost > 8_000_000) bad();
    if (!bookingId) bad('asset_acquisition_required');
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
    return this.database.transaction(async (tx) => {
      const tid = tenantId();
      await tx.execute(sql`select journal_lock_tenant(${tid}::uuid)`);
      await assertPeriodOpen(tx, acquiredAt);
      // Same tenant/year lock covers allocation and duplicate linking checks.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`asset-inventory:${tid}:${acquired.year}`},0))`,
      );
      if (category) {
        const cat = (
          await tx.execute(
            sql`select useful_life_years from asset_categories where id=${category} for share`,
          )
        ).rows[0] as { useful_life_years: string | null } | undefined;
        if (!cat) bad('asset_category_invalid');
        if (life === null) life = lifeOf(cat.useful_life_years);
      }
      if (parent) await this.findById(parent, tx, true);
      await this.checkAccounts(tx, fixed, expense, method);
      await this.checkAcquisition(tx, bookingId, fixed!, cost, acquiredAt);
      const duplicate = await tx.execute(
        sql`select id from assets where booking_id=${bookingId} and tenant_id=${tid}`,
      );
      if (duplicate.rows.length) conflict('asset_acquisition_already_linked');
      const rate =
        method === 'declining'
          ? normalizeDecliningRate(
              data.declining_rate_pct == null
                ? null
                : Number(data.declining_rate_pct),
              life,
            )
          : null;
      const plan = computeSchedule({
        costMinor: cost,
        acquiredAt,
        usefulLifeYears: life,
        method,
        decliningRatePct: rate,
      });
      if ((method === 'declining' && rate === null) || !plan.length)
        bad('asset_depreciation_unsupported');
      const yy = acquiredAt.slice(2, 4);
      const prefix = `INV-${yy}-`;
      const res = await tx.execute(
        sql`select coalesce(max(substring(inventory_number from 8)::integer),0) as max from assets where tenant_id=${tid} and inventory_number ~ ${`^${prefix}[0-9]+$`}`,
      );
      const inventory = `${prefix}${String(Number((res.rows[0] as { max: number }).max) + 1).padStart(3, '0')}`;
      const id = randomUUID();
      await tx.execute(sql`insert into assets(id,tenant_id,inventory_number,name,category_id,acquired_at,cost,method,useful_life_years,parent_id,booking_id,notes,basis_amount,basis_year,plan_version,declining_rate_pct,fixed_asset_coa_id,depreciation_coa_id,plan_snapshot,disposal_year,disposal_residual)
        values(${id},${tid},${inventory},${name},${category},${acquiredAt},${cost},${method},${life},${parent},${bookingId},${notes},${cost},${acquired.year},1,${rate},${fixed},${expense},${JSON.stringify(plan)}::jsonb,null,null)`);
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
    AssetDto & {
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
  async remove(id: string): Promise<{ ok: boolean }> {
    await this.findById(id);
    return conflict('asset_history_retained');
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
      const plan = this.frozenPlan(row);
      const posted = await this.postedRows(id, tx);
      this.reconcile(row, plan, posted);
      const existing = posted.find((item) => item.year === year);
      if (existing)
        return {
          posted: false,
          reason: 'already_posted',
          booking_id: existing.booking_id!,
        };
      const target = plan.find((item) => item.year === year);
      if (!target || target.amount === 0)
        return { posted: false, reason: 'no_depreciation' };
      if (
        plan.some(
          (item) =>
            item.year < year &&
            item.amount > 0 &&
            !posted.some((p) => p.year === item.year),
        )
      )
        conflict('asset_prior_depreciation_missing');
      await assertPeriodOpen(tx, `${year}-12-31`);
      await this.checkAccounts(
        tx,
        row.fixedAssetCoaId ?? null,
        row.depreciationCoaId ?? null,
        row.method,
      );
      if (!row.bookingId || !row.fixedAssetCoaId)
        conflict('asset_acquisition_required');
      await this.checkAcquisition(
        tx,
        row.bookingId,
        row.fixedAssetCoaId,
        Number(row.cost),
        row.acquiredAt,
      );
      const bookingId = randomUUID();
      const date = `${year}-12-31`;
      await tx.execute(sql`insert into bookings(id,tenant_id,type,booking_date,tax_date,coa_id,counter_coa_id,amount,tax_rate,tax_amount,currency,document_number,notes,tax_category,posting_kind,status,posted_at)
        values(${bookingId},${tenantId()},'entry',${date},${date},${row.depreciationCoaId},${row.fixedAssetCoaId},${target.amount},0,0,'EUR',${row.inventoryNumber},${`AfA ${year} ${row.inventoryNumber}`},'exempt-review','asset-depreciation','posted',now())`);
      // Never upsert a historical amount. Row locking serializes retry runs;
      // the primary key rejects anything outside this writer's discipline.
      await tx.execute(sql`insert into asset_depreciations(asset_id,tenant_id,year,amount,book_value_start,book_value_end,booking_id)
        values(${id},${tenantId()},${year},${target.amount},${target.bookValueStart},${target.bookValueEnd},${bookingId})`);
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'asset.depreciate',
        entity: 'asset',
        entityId: id,
        after: {
          ...target,
          booking_id: bookingId,
          plan_version: row.planVersion,
        },
      });
      return {
        posted: true,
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
          const plan = this.frozenPlan(row);
          const posted = await this.postedRows(id, tx);
          this.reconcile(row, plan, posted);
          if (day < row.acquiredAt) bad('asset_disposal_date_invalid');
          await assertPeriodOpen(tx, day);
          const year = Number(day.slice(0, 4));
          if (posted.some((p) => p.year >= year))
            conflict('asset_disposal_depreciation_conflict');
          if (
            plan.some(
              (p) =>
                p.year < year &&
                p.amount > 0 &&
                !posted.some((d) => d.year === p.year),
            )
          )
            conflict('asset_prior_depreciation_missing');
          await this.checkAccounts(
            tx,
            row.fixedAssetCoaId,
            row.depreciationCoaId,
            row.method,
          );
          await this.checkAcquisition(
            tx,
            row.bookingId!,
            row.fixedAssetCoaId!,
            Number(row.cost),
            row.acquiredAt,
          );
          const evidence = await disposalEvidence(tx, document);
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
          const amounts = (
            await tx.execute(
              sql`select asset_disposal_values(a,${day}::date) as values from assets a where tenant_id=${tid} and id=${id}`,
            )
          ).rows[0] as {
            values: {
              book_value_start: number;
              depreciation_amount: number;
              residual_book_value: number;
            };
          };
          const value = amounts.values;
          const disposalId = randomUUID();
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
            await tx.execute(sql`insert into bookings(id,tenant_id,type,booking_date,tax_date,coa_id,counter_coa_id,amount,tax_rate,tax_amount,currency,document_number,notes,tax_category,posting_kind,status,posted_at)
            values(${leg.id},${tid},'entry',${day},${day},${leg.coa},${row.fixedAssetCoaId},${leg.amount},0,0,'EUR',${row.inventoryNumber},${reason},'exempt-review',${leg.kind},'posted',now())`);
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
