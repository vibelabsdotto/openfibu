import { getTableColumns, sql, type SQL } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';

/** All columns of a table but the named ones, for reads that never want the
 * file copies older versions put into the rows. */
export function columnsExcept(
  table: PgTable,
  names: readonly string[],
  alias?: string,
): SQL {
  return sql.join(
    Object.values(getTableColumns(table))
      .map((column) => column.name)
      .filter((name) => !names.includes(name))
      .map((name) =>
        alias
          ? sql`${sql.identifier(alias)}.${sql.identifier(name)}`
          : sql.identifier(name),
      ),
    sql`, `,
  );
}
