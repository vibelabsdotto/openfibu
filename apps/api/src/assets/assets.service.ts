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
import { scheduleFrom, type ScheduleRow } from './depreciation';
import { DatabaseService } from '../database/database.service';
import { tenantId } from '../common/tenant';


const METHODS = new Set(['linear', 'declining', 'gwg']);
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** 800 EUR netto in Minor Units (SCALE=4): GWG-Obergrenze. */
const GWG_MAX_MINOR = 8_000_000;
/**
 * SKR04-Standardkonten fuer die AfA-Buchung (P1-12, dokumentierte
 * Defaults aus src/seed/chart_of_accounts_skr04.json): Aufwandkonto
 * "Abschreibungen auf Sachanlagen" (6220) an Anlagekonto 500.
 */
export const AFA_EXPENSE_ACCOUNT = '6220';
export const AFA_FIXED_ASSET_ACCOUNT = '500';
/** Obergrenze des degressiven Satzes: 3x linear (§7 Abs. 5 EStG). */
const DECLINING_MAX_LINEAR_FACTOR = 3;

export interface CreateAssetInput {
  name: unknown;
  category_id?: unknown;
  acquired_at: unknown;
  cost_eur: unknown;
  method: unknown;
  useful_life_years?: unknown;
  /** Degressiver Satz in Prozent (nur method='declining'). */
  declining_rate_pct?: unknown;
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
  declining_rate_pct?: unknown;
  parent_id?: unknown;
  booking_id?: unknown;
  notes?: unknown;
}

export interface DisposeAssetInput {
  disposal_year?: unknown;
  note?: unknown;
}

export interface DisposeResult {
  id: string;
  disposal_year: number;
  disposal_residual: number;
  disposal_residual_eur: string;
  note: string;
}

export interface RunDepreciationResult {
  posted: boolean;
  /** Abgeschreibter Betrag des Jahres (Minor Units), nur bei posted. */
  amount?: number;
  amount_eur?: string;
  booking_id?: string;
  /** Grund, wenn nicht gebucht wurde (missing_accounts | no_depreciation | already_posted). */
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

/**
 * Degressiven Satz an der Grenze validieren (P1-12): Prozentzahl > 0,
 * gekappt bei 3x linear wird ABGELEHNT (400) statt still angepasst.
 * Nicht gesetzt -> null (Default 25 % greift in computeSchedule).
 */
function parseDecliningRate(value: unknown, life: number | null): number | null {
  if (value === undefined || value === null || value === '') return null;
  const r = Number(value);
  if (!Number.isFinite(r) || r <= 0) bad();
  if (life !== null && life > 0) {
    const cap = (100 / life) * DECLINING_MAX_LINEAR_FACTOR;
    if (r > cap) bad();
  }
  return r;
}

/** Eingefrorene Basis eines Asset-Rows (Fallback: Kosten/Anschaffungsjahr). */
function frozenBasisOf(row: Record<string, any>): {
  basisAmountMinor: number;
  basisYear: number;
  acquiredAt: string;
  usefulLifeYears: number | null;
  method: string;
  decliningRatePct: number | null;
} {
  const acquiredAt = String(row.acquiredAt ?? '').slice(0, 10);
  const lifeRaw = row.usefulLifeYears;
  const life =
    lifeRaw === null || lifeRaw === undefined || lifeRaw === ''
      ? null
      : Number(lifeRaw);
  const rateRaw = row.decliningRatePct;
  return {
    basisAmountMinor: Number(row.basisAmount ?? row.cost ?? 0),
    basisYear: Number(
      row.basisYear ?? (acquiredAt ? acquiredAt.slice(0, 4) : 0),
    ),
    acquiredAt,
    usefulLifeYears: Number.isFinite(life) ? life : null,
    method: String(row.method ?? ''),
    decliningRatePct:
      rateRaw === null || rateRaw === undefined || rateRaw === ''
        ? null
        : Number(rateRaw),
  };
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
  constructor(private readonly database: DatabaseService) {}

  private get db(): any {
    return (this.database as any)?.db ?? this.database;
  }

  private async findById(id: string): Promise<Record<string, any> | null> {
    const rows = (await this.db
      .select()
      .from(assets)
      .where(and(eq(assets.id, id), eq(assets.tenantId, tenantId())))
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
    const basis = frozenBasisOf(row);
    if (
      basis.usefulLifeYears === null &&
      String(row.method ?? '') !== 'gwg'
    ) {
      basis.usefulLifeYears = await this.categoryLife(
        row.categoryId === null || row.categoryId === undefined
          ? null
          : String(row.categoryId),
      );
    }
    const plan = scheduleFrom(basis, {
      planVersion: Number(row.planVersion) || 1,
      disposalYear: row.disposalYear ?? null,
    });
    return plan.rows.map(mapScheduleRow);
  }

  async list(query: {
    method?: unknown;
    parent_id?: unknown;
  }): Promise<{ assets: AssetDto[] }> {
    const conds: SQL[] = [eq(assets.tenantId, tenantId())];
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
    const tid = tenantId();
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
    // Degressiver Satz: Grenzen werden hier abgelehnt (400), nicht gekappt.
    const decliningRatePct =
      method === 'declining' ? parseDecliningRate(data.declining_rate_pct, life) : null;

    const yy = acquiredAt.slice(2, 4);
    const pattern = `INV-${yy}-%`;
    const created = await this.db.transaction(async (tx: any) => {
      const res = await tx.execute(
        sql`SELECT COALESCE(MAX(CAST(SUBSTRING(inventory_number FROM 8) AS INTEGER)), 0) AS max FROM assets WHERE inventory_number LIKE ${pattern} and tenant_id = ${tid}`,
      );
      const inv = `INV-${yy}-${String(extractMax(res) + 1).padStart(3, '0')}`;
      // P1-12: Basis beim Anlegen einfrieren (Plan nie aus veränderbaren
      // Stammdaten rückwirkend neu berechnet).
      const values: Record<string, unknown> = {
        id: randomUUID(),
        tenantId: tid,
        inventoryNumber: inv,
        name,
        categoryId,
        acquiredAt,
        cost,
        method,
        usefulLifeYears: life === null ? null : String(life),
        decliningRatePct: decliningRatePct === null ? null : String(decliningRatePct),
        basisAmount: cost,
        basisYear: Number(acquiredAt.slice(0, 4)),
        planVersion: 1,
        parentId,
        bookingId,
        notes,
      };
      const rows = (await tx
        .insert(assets)
        .values(values as any)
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
      .where(and(eq(assets.parentId, id), eq(assets.tenantId, tenantId())))) as unknown as Record<string, any>[];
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
    const decliningRatePct =
      method === 'declining'
        ? parseDecliningRate(
            data.declining_rate_pct === undefined
              ? (row.decliningRatePct ?? null)
              : data.declining_rate_pct,
            life,
          )
        : null;

    // P1-12: Planrelevante Stammdaten-Änderung erzeugt eine neue
    // Planversion (bestehende Plaene bleiben historisch erhalten);
    // die Basis wird auf die neuen Werte neu eingefroren.
    const planRelevantChange =
      data.cost_eur !== undefined ||
      data.method !== undefined ||
      data.useful_life_years !== undefined ||
      data.acquired_at !== undefined ||
      data.category_id !== undefined ||
      data.declining_rate_pct !== undefined;
    const nextPlanVersion = planRelevantChange
      ? (Number(row.planVersion) || 1) + 1
      : Number(row.planVersion) || 1;

    const updated = (await this.db
      .update(assets)
      .set({
        name,
        categoryId,
        acquiredAt,
        cost,
        method,
        usefulLifeYears: life === null ? null : String(life),
        decliningRatePct: decliningRatePct === null ? null : String(decliningRatePct),
        ...(planRelevantChange
          ? {
              basisAmount: cost,
              basisYear: Number(String(acquiredAt).slice(0, 4)),
              planVersion: nextPlanVersion,
            }
          : {}),
        parentId,
        bookingId,
        notes,
      } as any)
      .where(and(eq(assets.id, id), eq(assets.tenantId, tenantId())))
      .returning()) as Record<string, any>[];
    if (!updated[0]) throw new NotFoundException({ error: 'not_found' });
    return mapAsset(updated[0]);
  }

  async remove(id: string): Promise<{ ok: boolean }> {
    const row = await this.findById(id);
    if (!row) throw new NotFoundException({ error: 'not_found' });
    await this.db.delete(assets).where(and(eq(assets.id, id), eq(assets.tenantId, tenantId())));
    return { ok: true };
  }

  /**
   * AfA-Jahreslauf (P1-12): bucht die AfA des Jahres als echte
   * Journal-Buchung (Abschreibungsaufwand 6220 an Anlagekonto 500)
   * und speichert die Planzeile in asset_depreciations. Lookup-only:
   * Fehlen die SKR-Konten im Kontenplan, wird NICHT erfunden
   * (posted: false, reason: 'missing_accounts'). Idempotent via
   * asset_depreciations (asset_id, year).
   */
  async runDepreciation(id: string, year: number): Promise<RunDepreciationResult> {
    const y = Number(year);
    if (!Number.isInteger(y) || y < 2000 || y > 2200) bad();
    const row = await this.findById(id);
    if (!row) throw new NotFoundException({ error: 'not_found' });
    const tid = tenantId();

    // Plan aus der eingefrorenen Basis, Zeile des Zieljahres.
    const plan = scheduleFrom(frozenBasisOf(row), {
      planVersion: Number(row.planVersion) || 1,
      disposalYear: row.disposalYear ?? null,
    });
    const planRow = plan.rows.find((r) => r.year === y);
    const amount = planRow ? Math.trunc(planRow.amount) : 0;
    if (!planRow || amount <= 0) {
      return { posted: false, reason: 'no_depreciation' };
    }

    // SKR-Konten nachschlagen (nie erfinden): Anlagekonto, dann Aufwandkonto.
    const fixedRes = await this.db.execute(
      sql`select id from chart_of_accounts where tenant_id = ${tid} and number = ${AFA_FIXED_ASSET_ACCOUNT} limit 1`,
    );
    const expenseRes = await this.db.execute(
      sql`select id from chart_of_accounts where tenant_id = ${tid} and number = ${AFA_EXPENSE_ACCOUNT} limit 1`,
    );
    const pickId = (res: unknown): string | null => {
      const rows = (Array.isArray(res) ? res : (res as { rows?: unknown[] })?.rows ?? []) as Array<{ id?: unknown }>;
      const v = rows[0]?.id;
      return v === null || v === undefined ? null : String(v);
    };
    const fixedAccountId = pickId(fixedRes);
    const expenseAccountId = pickId(expenseRes);
    if (!fixedAccountId || !expenseAccountId) {
      return { posted: false, reason: 'missing_accounts' };
    }

    // Idempotenz: bereits gebuchte AfA-Jahre nicht doppelt verbuchen.
    const existing = await this.db.execute(
      sql`select amount from asset_depreciations where asset_id = ${id} and year = ${y} and tenant_id = ${tid}`,
    );
    const existingRows = (
      Array.isArray(existing) ? existing : (existing as { rows?: unknown[] })?.rows ?? []
    ) as Array<{ amount?: unknown }>;
    if (Number(existingRows[0]?.amount ?? 0) > 0) {
      return { posted: false, reason: 'already_posted' };
    }

    const bookingId = randomUUID();
    const bookingDate = `${y}-12-31`;
    const notes = `AfA ${y} ${String(row.inventoryNumber ?? row.id)}`;
    await this.db.transaction(async (tx: any) => {
      await tx.execute(
        sql`insert into bookings (id, tenant_id, type, booking_date, coa_id, counter_coa_id, amount, tax_rate, tax_amount, currency, document_number, notes, tax_category, posting_kind, status, posted_at)
          values (${bookingId}, ${tid}, 'entry', ${bookingDate}, ${expenseAccountId}, ${fixedAccountId},
            ${amount}, '0', 0, 'EUR', '', ${notes}, 'exempt-review', 'manual', 'posted', now())`,
      );
      await tx.execute(
        sql`insert into asset_depreciations (asset_id, tenant_id, year, amount, book_value_start, book_value_end)
          values (${id}, ${tid}, ${y}, ${amount}, ${Math.trunc(planRow.bookValueStart)}, ${Math.trunc(planRow.bookValueEnd)})
          on conflict (asset_id, year) do update set amount = excluded.amount,
            book_value_start = excluded.book_value_start,
            book_value_end = excluded.book_value_end`,
      );
    });
    return { posted: true, amount, amount_eur: toEur(amount), booking_id: bookingId };
  }

  /**
   * Abgang (P1-12): friert Abgangsjahr und Restbuchwert ein. Der
   * Restbuchwert folgt dem Plan aus der eingefrorenen Basis; ein
   * Abgang vor dem Basisjahr wird abgelehnt (400).
   */
  async dispose(id: string, input: DisposeAssetInput): Promise<DisposeResult> {
    const row = await this.findById(id);
    if (!row) throw new NotFoundException({ error: 'not_found' });
    const basis = frozenBasisOf(row);
    const dy = Number(input.disposal_year);
    if (!Number.isInteger(dy) || dy < 2000 || dy > 2200) bad();
    if (basis.basisYear && dy < basis.basisYear) bad();
    const note =
      input.note === undefined || input.note === null ? '' : String(input.note);

    const plan = scheduleFrom(basis, {
      planVersion: Number(row.planVersion) || 1,
      disposalYear: dy,
    });
    const residual = Math.max(0, Math.trunc(plan.disposal_residual ?? 0));

    await this.db
      .update(assets)
      .set({
        disposalYear: dy,
        disposalResidual: residual,
      } as any)
      .where(and(eq(assets.id, id), eq(assets.tenantId, tenantId())));

    return {
      id,
      disposal_year: dy,
      disposal_residual: residual,
      disposal_residual_eur: toEur(residual),
      note,
    };
  }
}
