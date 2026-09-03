import {
  Inject,
  Injectable,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assetCategories } from '../db/assets_time';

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

export interface AssetCategoryDto {
  id: string;
  code: string;
  name: string;
  useful_life_years: number | null;
  depreciation_method: string;
  notes: string;
}

export function mapAssetCategory(row: Record<string, unknown>): AssetCategoryDto {
  const life = row.usefulLifeYears;
  return {
    id: String(row.id),
    code: (row.code as string) ?? '',
    name: (row.name as string) ?? '',
    useful_life_years:
      life === null || life === undefined || life === ''
        ? null
        : Number(life),
    depreciation_method: (row.depreciationMethod as string) ?? 'both',
    notes: (row.notes as string) ?? '',
  };
}

/** Loest `apps/api/src/seed/asset_categories.json` ueber Layouts hinweg auf. */
function resolveSeedFile(): string | null {
  const candidates = [
    join(__dirname, '..', 'seed', 'asset_categories.json'),
    join(__dirname, '..', '..', 'src', 'seed', 'asset_categories.json'),
    join(process.cwd(), 'src', 'seed', 'asset_categories.json'),
    join(process.cwd(), 'apps', 'api', 'src', 'seed', 'asset_categories.json'),
  ];
  return candidates.find((f) => existsSync(f)) ?? null;
}

@Injectable()
export class AssetCategoriesService implements OnModuleInit {
  constructor(
    @Optional() @Inject(DB_TOKEN as never) private readonly database?: {
      db: unknown;
    },
  ) {}

  private get db(): any {
    const d = this.database as any;
    return d?.db ?? d;
  }

  async onModuleInit(): Promise<void> {
    if (!this.db) return;
    let existing: unknown[];
    try {
      existing = await this.db.select().from(assetCategories).limit(1);
    } catch {
      return;
    }
    if (Array.isArray(existing) && existing.length > 0) return;
    const file = resolveSeedFile();
    if (!file) return;
    let entries: unknown;
    try {
      entries = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return;
    }
    if (!Array.isArray(entries)) return;
    for (let i = 0; i < entries.length; i++) {
      const e = (entries[i] ?? {}) as Record<string, unknown>;
      const v = e.useful_life_years;
      await this.db.insert(assetCategories).values({
        id: randomUUID(),
        code: String(i + 1).padStart(2, '0'),
        name: String(e.name ?? ''),
        usefulLifeYears: String(v ?? ''),
        depreciationMethod: String(e.depreciation_method ?? 'both'),
        notes: String(e.notes ?? ''),
      });
    }
  }

  async list(): Promise<{ categories: AssetCategoryDto[] }> {
    const rows = await this.db
      .select()
      .from(assetCategories)
      .orderBy(asc(assetCategories.name));
    return { categories: (rows as Record<string, unknown>[]).map(mapAssetCategory) };
  }

  async get(id: string): Promise<AssetCategoryDto> {
    const rows = (await this.db
      .select()
      .from(assetCategories)
      .where(eq(assetCategories.id, id))
      .limit(1)) as Record<string, unknown>[];
    if (!rows[0]) throw new NotFoundException({ error: 'not_found' });
    return mapAssetCategory(rows[0]);
  }
}
