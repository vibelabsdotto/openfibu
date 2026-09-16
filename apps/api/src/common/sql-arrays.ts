import { sql, type SQL } from 'drizzle-orm';

/**
 * Baut ein `text[]`-Literal für Drizzle-`sql`-Templates.
 *
 * Nackte JS-Arrays werden von Drizzle als Row-Konstruktor inlined
 * (`($1, $2)`), nicht als PostgreSQL-Array. Für `text[]`-Spalten deshalb
 * immer `ARRAY[...]::text[]` senden; leer als `ARRAY[]::text[]`.
 */
export function textArray(values: readonly string[]): SQL {
  if (values.length === 0) return sql`ARRAY[]::text[]`;
  return sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;
}
