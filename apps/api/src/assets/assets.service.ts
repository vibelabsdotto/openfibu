import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { assetCategories, assets } from '../db/assets_time';
import { toEur, toMinor } from '../money';
import { computeSchedule, type ScheduleRow } from './depreciation';

// DatabaseService existiert im Integrator-Slice; nie statisch importieren
// (Lane-Regel), sondern per Token/Name injizieren.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const DB_TOKEN: unknown = (() => {
  try {
    return require('../database/database.service').DatabaseService;
  } catch {
    return 'DatabaseService';
  }
})();

const METHODS = new Set(['linear', 'declining', 'gwg']);
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** 800 EUR netto in Minor Units (SCALE=4): GWG-Obergrenze. */
const GWG_MAX_MINOR = 8_000_000;

export interface CreateAssetInput {
  name: unknown;
  category_id?: unknown;
  acquired_at: unknown;
  cost_eur: unknown;
  method: unknown;
  useful_life_years?: unknown;
  parent_id?: unknown;
  booking_id?: unknown;
  notes?: unknown;
}

export interface UpdateAssetInput {
  name?: unknown;
  category_id?: unknown;
  acquired_at?: unknown;
  cost_eur?: unknown;
  method?: unknown;
  useful_life_years?: unknown;
  parent_id?: unknown;
  booking_id?: unknown;
  notes?: unknown;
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
}

export interface ScheduleDto {
  year: number;
  amount: number;
  amount_eur: string;
  book_value_start: number;
  book_value_start_eur: string;
  book_value_end: number;
  book_value_end_eur: string;
}

export function mapAsset(row: Record<string, any>): AssetDto {
  const cost = Number(row.cost);
  const life = row.usefulLifeYears;
  return {
    id: String(row.id),
    inventory_number: String(row.inventoryNumber ?? ''),
    name: String(row.name ?? ''),
    category_id: row.categoryId === null || row.categoryId === undefined ? null : String(row.categoryId),
    acquired_at: String(row.acquiredAt ?? '').slice(0, 10),
    cost,
    cost_eur: toEur(cost),
    method: String(row.method ?? 'linear'),
    useful_life_years: life === null || life === undefined || life === '' ? null : Number(life),
    parent_id: row.parentId === null || row.parentId === undefined ? null : String(row.parentId),
    booking_id: row.bookingId === null || row.bookingId === undefined ? null : String(row.bookingId),
    notes: String(row.notes ?? ''),
  };
}

export function mapScheduleRow(r: ScheduleRow): ScheduleDto {
  return {
    year: r.year,
    amount: r.amount,
    amount_eur: toEur(r.amount),
    book_value_start: r.bookValueStart,
    book_value_start_eur: toEur(r.bookValueStart),
    book_value_end: r.bookValueEnd,
    book_value_end_eur: toEur(r.bookValueEnd),
  };
}

function bad(): never {
  throw new BadRequestException({ error: 'bad_request' });
}

function assertMethod(value: unknown): string {
  const m = String(value ?? '');
  if (!METHODS.has(m)) bad();
  return m;
}

function assertDate(value: unknown): string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) bad();
  const y = Number(value.slice(0, 4));
  const mo = Number(value.slice(5, 7));
  const d = Number(value.slice(8, 10));
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    bad();
  }
  return value;
}

/** UUID-Format pruefen (400); leere Optionals -> null. */
function assertUuid(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const s = String(value);
  if (!UUID_RE.test(s)) bad();
  return s;
}

function parseCost(value: unknown): number {
  try {
    if (typeof value === 'number') return toMinor(value);
    if (typeof value === 'string') return toMinor(value);
    bad();
  } catch (e) {
    if (e instanceof BadRequestException) throw e;
    bad();
  }
  return 0;
}

function parseLife(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) bad();
  return n;
}

function extractMax(res: unknown): number {
  const rows = (res as { rows?: unknown })?.rows ?? res;
  const arr = Array.isArray(rows) ? rows : [];
  const first = (arr[0] ?? {}) as Record<string, unknown>;
  const v =
    first.max ?? first.coalesce ?? Object.values(first)[0] ?? 0;
  return Number(v) || 0;
}

@Injectable()
export class AssetsService {
  constructor(
    @Optional() @Inject(DB_TOKEN as never) private readonly database?: {
      db: unknown;
    },
  ) {}

  private get db(): any {
    const d = this.database as any;
    return d?.db ?? d;
  }

  private async findById(id: string): Promise<Record<string, any> | null> {
    const rows = (await this.db
      .select()
      .from(assets)
      .where(eq(assets.id, id))
      .limit(1)) as Record<string, any>[];
    return rows[0] ?? null;
  }

  private async categoryLife(categoryId: string | null): Promise<number | null> {
    if (!categoryId) return null;
    const rows = (await this.db
      .select()
      .from(assetCategories)
      .where(eq(assetCategories.id, categoryId))
      .limit(1)) as Record<string, any>[];
    const v = rows[0]?.usefulLifeYears;
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  private async buildSchedule(
    row: Record<string, any>,
  ): Promise<ScheduleDto[]> {
    const life =
      row.usefulLifeYears === null ||
      row.usefulLifeYears === undefined ||
      row.usefulLifeYears === ''
        ? await this.categoryLife(
            row.categoryId === null || row.categoryId === undefined
              ? null
              : String(row.categoryId),
          )
        : Number(row.usefulLifeYears);
    return computeSchedule({
      costMinor: Number(row.cost),
      acquiredAt: String(row.acquiredAt ?? '').slice(0, 10),
      usefulLifeYears: life,
      method: String(row.method ?? ''),
    }).map(mapScheduleRow);
  }

  async list(query: {
    method?: unknown;
    parent_id?: unknown;
  }): Promise<{ assets: AssetDto[] }> {
    const conds: SQL[] = [];
    if (query.method !== undefined && query.method !== null && query.method !== '') {
      conds.push(eq(assets.method, assertMethod(query.method)));
    }
    if (
      query.parent_id !== undefined &&
      query.parent_id !== null &&
      query.parent_id !== ''
    ) {
      conds.push(eq(assets.parentId, assertUuid(query.parent_id) as string));
    }
    let q = this.db.select().from(assets) as any;
    if (conds.length > 0) q = q.where(conds.length === 1 ? conds[0] : and(...conds));
    const rows = (await q.orderBy(desc(assets.acquiredAt))) as Record<string, any>[];
    return { assets: rows.map(mapAsset) };
  }

  async create(data: CreateAssetInput): Promise<AssetDto> {
    const name = String(data.name ?? '').trim();
    if (!name) bad();
    const method = assertMethod(data.method);
    const acquiredAt = assertDate(data.acquired_at);
    const cost = parseCost(data.cost_eur);
    const categoryId = assertUuid(data.category_id);
    const parentId = assertUuid(data.parent_id);
    const bookingId = assertUuid(data.booking_id);
    const lifeOverride = parseLife(data.useful_life_years);
    const notes = data.notes === undefined || data.notes === null ? '' : String(data.notes);

    if (method === 'gwg' && cost > GWG_MAX_MINOR) bad();
    if (parentId) {
      const parent = await this.findById(parentId);
      if (!parent) bad();
    }
    let life: number | null = lifeOverride;
    if (method !== 'gwg' && life === null) {
      life = await this.categoryLife(categoryId);
      if (life === null) bad();
    }

    const yy = acquiredAt.slice(2, 4);
    const pattern = `INV-${yy}-%`;
    const created = await this.db.transaction(async (tx: any) => {
      const res = await tx.execute(
        sql`SELECT COALESCE(MAX(CAST(SUBSTRING(inventory_number FROM 8) AS INTEGER)), 0) AS max FROM assets WHERE inventory_number LIKE ${pattern}`,
      );
      const inv = `INV-${yy}-${String(extractMax(res) + 1).padStart(3, '0')}`;
      const rows = (await tx
        .insert(assets)
        .values({
          id: randomUUID(),
          inventoryNumber: inv,
          name,
          categoryId,
          acquiredAt,
          cost,
          method,
          usefulLifeYears: life === null ? null : String(life),
          parentId,
          bookingId,
          notes,
        })
        .returning()) as Record<string, any>[];
      return rows[0];
    });
    return mapAsset(created);
  }

  async get(id: string): Promise<
    AssetDto & { schedule: ScheduleDto[]; children: { id: string; inventory_number: string; name: string }[] }
  > {
    const row = await this.findById(id);
    if (!row) throw new NotFoundException({ error: 'not_found' });
    const schedule = await this.buildSchedule(row);
    const kids = (await this.db
      .select()
      .from(assets)
      .where(eq(assets.parentId, id))) as Record<string, any>[];
    return {
      ...mapAsset(row),
      schedule,
      children: kids.map((k) => ({
        id: String(k.id),
        inventory_number: String(k.inventoryNumber ?? ''),
        name: String(k.name ?? ''),
      })),
    };
  }

  async schedule(id: string): Promise<{ schedule: ScheduleDto[] }> {
    const row = await this.findById(id);
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return { schedule: await this.buildSchedule(row) };
  }

  async update(id: string, data: UpdateAssetInput): Promise<AssetDto> {
    const row = await this.findById(id);
    if (!row) throw new NotFoundException({ error: 'not_found' });

    const name = data.name === undefined ? String(row.name ?? '') : String(data.name ?? '').trim();
    if (!name) bad();
    const method = data.method === undefined ? String(row.method ?? 'linear') : assertMethod(data.method);
    const acquiredAt = data.acquired_at === undefined ? String(row.acquiredAt ?? '').slice(0, 10) : assertDate(data.acquired_at);
    const cost = data.cost_eur === undefined ? Number(row.cost) : parseCost(data.cost_eur);
    const categoryId = data.category_id === undefined
      ? (row.categoryId ?? null)
      : assertUuid(data.category_id);
    const parentId = data.parent_id === undefined
      ? (row.parentId ?? null)
      : assertUuid(data.parent_id);
    const bookingId = data.booking_id === undefined
      ? (row.bookingId ?? null)
      : assertUuid(data.booking_id);
    const notes = data.notes === undefined ? String(row.notes ?? '') : String(data.notes ?? '');
    const lifeOverride = data.useful_life_years === undefined
      ? (row.usefulLifeYears === null || row.usefulLifeYears === undefined || row.usefulLifeYears === ''
          ? null
          : Number(row.usefulLifeYears))
      : parseLife(data.useful_life_years);

    if (method === 'gwg' && cost > GWG_MAX_MINOR) bad();
    if (parentId) {
      if (parentId === id) bad();
      const parent = await this.findById(parentId);
      if (!parent) bad();
    }
    let life: number | null = lifeOverride;
    if (method !== 'gwg' && life === null) {
      life = await this.categoryLife(categoryId ? String(categoryId) : null);
      if (life === null) bad();
    }

    const updated = (await this.db
      .update(assets)
      .set({
        name,
        categoryId,
        acquiredAt,
        cost,
        method,
        usefulLifeYears: life === null ? null : String(life),
        parentId,
        bookingId,
        notes,
      })
      .where(eq(assets.id, id))
      .returning()) as Record<string, any>[];
    if (!updated[0]) throw new NotFoundException({ error: 'not_found' });
    return mapAsset(updated[0]);
  }

  async remove(id: string): Promise<{ ok: boolean }> {
    const row = await this.findById(id);
    if (!row) throw new NotFoundException({ error: 'not_found' });
    await this.db.delete(assets).where(eq(assets.id, id));
    return { ok: true };
  }
}
