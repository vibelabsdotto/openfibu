import { sql, type SQL } from 'drizzle-orm';

/**
 * Stabile Zeilenform für Fingerabdrücke über ganze Zeilen (`to_jsonb`).
 *
 * Später ergänzte, optionale Spalten erscheinen in der Zeile nur mit einem
 * gesetzten Wert. Steht der Spalten-Default drin, fehlt der Schlüssel wie vor
 * der Migration. So bleiben Snapshots und Hashes aus der Zeit davor gültig,
 * und ein tatsächlich gesetzter Wert zählt weiterhin zum Fingerabdruck.
 * Muster wie `journal_booking_json` (journal_draft_version/journal_group_id).
 *
 * Neue optionale Spalten an Tabellen, die in Fingerabdrücke eingehen, hier
 * mit ihrem Default eintragen. Bereits verwendete Einträge nie entfernen.
 */
const LATER_OPTIONAL_COLUMNS = {
  // Migration 0067
  bookings: { rationale: '' },
  documents: { counterparty: '', total_amount: null, currency: null },
  // Migration 0078
  asset_depreciations: { part: 0 },
} as const satisfies Record<string, Record<string, string | number | null>>;

type ShapedTable = keyof typeof LATER_OPTIONAL_COLUMNS;

/** SQL: `to_jsonb(<alias>)` ohne spätere optionale Spalten mit Default-Wert. */
export function rowJson(table: ShapedTable, alias: string): SQL {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error('invalid_sql_alias');
  const columns = Object.entries(LATER_OPTIONAL_COLUMNS[table]).map(
    ([column, fallback]) =>
      `case when ${alias}.${column} ${fallback === null ? 'is null' : typeof fallback === 'number' ? `= ${fallback}` : `= '${fallback}'`} then '${column}' end`,
  );
  return sql.raw(
    `(to_jsonb(${alias}) - array_remove(array[${columns.join(', ')}]::text[], null))`,
  );
}

/** Dasselbe für bereits gelesene Zeilen (z. B. aus SQL-Funktionen der Abschlussquelle). */
export function shapeRow<T extends object>(table: ShapedTable, row: T): T {
  const copy = { ...row } as Record<string, unknown>;
  for (const [column, fallback] of Object.entries(
    LATER_OPTIONAL_COLUMNS[table],
  ))
    if (column in copy && copy[column] === fallback) delete copy[column];
  return copy as T;
}

export function shapeRows<T extends object>(
  table: ShapedTable,
  rows: T[],
): T[] {
  return rows.map((row) => shapeRow(table, row));
}
