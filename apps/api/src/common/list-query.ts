import { BadRequestException } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { Pool } from 'pg';

/**
 * List-Query (CONTRACT §4): `?page&limit(≤100)&sort&order&search&filters`
 * (`filters` = JSON `[{field,op,value}]`, ops
 * `contains|is|is_not|is_empty|is_not_empty|gt|lt`).
 *
 * Field names are validated against an allowlist built from
 * `information_schema.columns` for the target table — identifiers are
 * never user-controlled; values are always parameterised via drizzle.
 */

export interface ListQuery {
  page?: string;
  limit?: string;
  sort?: string;
  order?: string;
  search?: string;
  filters?: string;
}

export type FilterOp =
  'contains' | 'is' | 'is_not' | 'is_empty' | 'is_not_empty' | 'gt' | 'lt';

export interface FilterSpec {
  field: string;
  op: string;
  value?: unknown;
}

const FILTER_OPS: ReadonlySet<string> = new Set([
  'contains',
  'is',
  'is_not',
  'is_empty',
  'is_not_empty',
  'gt',
  'lt',
]);

export function parseList(query: ListQuery): {
  page: number;
  limit: number;
  offset: number;
  order: 'asc' | 'desc';
  search: string;
} {
  const page = Math.max(1, parseInt(query.page ?? '1', 10) || 1);
  const limit = Math.min(
    100,
    Math.max(1, parseInt(query.limit ?? '25', 10) || 25),
  );
  const order =
    (query.order ?? 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
  return {
    page,
    limit,
    offset: (page - 1) * limit,
    order,
    search: (query.search ?? '').trim(),
  };
}

/**
 * Real column names of a Postgres table (from `information_schema`) —
 * the safe allowlist for sort/filter fields.
 */
export async function tableColumns(
  pool: Pool,
  table: string,
): Promise<Set<string>> {
  if (!/^[a-z_][a-z0-9_]*$/.test(table)) {
    throw new BadRequestException('bad_request');
  }
  const { rows } = await pool.query(
    'select column_name from information_schema.columns where table_schema = current_schema() and table_name = $1',
    [table],
  );
  return new Set(rows.map((r: { column_name: string }) => r.column_name));
}

/** Parse + validate the `filters` JSON param against the allowlist. */
export function parseFilters(
  cols: Set<string>,
  raw: string | undefined,
): FilterSpec[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: FilterSpec[] = [];
  for (const entry of parsed as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { field, op, value } = entry as {
      field?: unknown;
      op?: unknown;
      value?: unknown;
    };
    if (typeof field !== 'string' || !cols.has(field)) continue;
    if (typeof op !== 'string' || !FILTER_OPS.has(op)) continue;
    out.push({ field, op: op, value });
  }
  return out;
}

type ColumnOf = (field: string) => ReturnType<typeof sql.raw> | never;

/**
 * Build drizzle WHERE conditions from validated filter specs. `column`
 * maps an allowlisted field name to its drizzle column object.
 */

export function buildFilterConditions<TColumn = any>(
  specs: FilterSpec[],

  column: (field: string) => any,
): SQL[] {
  const conditions: SQL[] = [];
  for (const spec of specs) {
    const col = column(spec.field) as TColumn & {
      $type?: unknown;
    };
    const value = spec.value ?? '';
    switch (spec.op) {
      case 'contains':
        if (
          typeof value !== 'string' &&
          typeof value !== 'number' &&
          typeof value !== 'boolean'
        ) {
          throw new BadRequestException('bad_request');
        }
        conditions.push(ilike(col as never, `%${String(value)}%`));
        break;
      case 'is':
        conditions.push(eq(col as never, value as never));
        break;
      case 'is_not':
        conditions.push(
          or(isNull(col as never), ne(col as never, value as never)) as SQL,
        );
        break;
      case 'is_empty':
        conditions.push(
          or(isNull(col as never), eq(col as never, '' as never)) as SQL,
        );
        break;
      case 'is_not_empty':
        conditions.push(
          and(isNotNull(col as never), ne(col as never, '' as never)) as SQL,
        );
        break;
      case 'gt':
        conditions.push(gt(col as never, value as never));
        break;
      case 'lt':
        conditions.push(lt(col as never, value as never));
        break;
      default:
        break;
    }
  }
  return conditions;
}

/** Validate `sort` against the allowlist; falls back to `fallback`. */
export function resolveSort(
  cols: Set<string>,
  sort: string | undefined,
  fallback: string,
): string {
  if (typeof sort === 'string' && cols.has(sort)) return sort;
  return fallback;
}

/** drizzle order-by helper for a validated sort column object. */
export function orderByFor<T>(column: T, order: 'asc' | 'desc'): SQL {
  return order === 'asc' ? asc(column as never) : desc(column as never);
}

export type { ColumnOf };
