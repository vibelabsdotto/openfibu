import { MigrationFailed } from './migration-lineage';

const UNREACHABLE = 'Die Datenbank ist nicht erreichbar';
/** SQLSTATE of PostgreSQL or error code of Node. */
const REASONS: Record<string, string> = {
  '28P01': 'Die Datenbank hat das Passwort abgelehnt',
  '28000': 'Die Datenbank hat die Anmeldung abgelehnt',
  '3D000': 'Diese Datenbank gibt es nicht',
  '42501': 'Dem Zugang fehlt ein Recht in der Datenbank',
  '53100': 'Der Speicherplatz der Datenbank ist voll',
  '57P03': 'Die Datenbank startet noch',
  EAI_AGAIN: UNREACHABLE,
  ECONNREFUSED: UNREACHABLE,
  ECONNRESET: UNREACHABLE,
  EHOSTUNREACH: UNREACHABLE,
  ENOTFOUND: UNREACHABLE,
  ETIMEDOUT: UNREACHABLE,
};
const OWN_REASONS: Record<string, string> = {
  database_migration_lineage_unrecognized:
    'Die Datenbank passt nicht zu dieser Version von OpenFibu, meist ist sie neuer',
  database_fresh_requires_empty_schema:
    'Die Datenbank ist nicht leer, gehört aber nicht zu OpenFibu',
};

/** Why the upgrade job stopped, for its log. Only own texts, own codes and
 * error codes: the text of a driver can carry connection data or rows. */
export function upgradeFailure(error: unknown): string {
  let code: string | undefined;
  for (
    let at = error as { code?: unknown; cause?: unknown } | undefined;
    at && !code;
    at = at.cause as typeof at
  )
    if (
      typeof at.code === 'string' &&
      /^(?:[0-9A-Z]{5}|E[A-Z_]+)$/.test(at.code)
    )
      code = at.code;
  const suffix = code ? ` (${code})` : '';
  if (error instanceof MigrationFailed)
    return `Die Migration ${error.migration} ist gescheitert${suffix}`;
  if (code)
    return `${REASONS[code] ?? 'Die Datenbank meldet einen Fehler'}${suffix}`;
  const message = error instanceof Error ? error.message : '';
  if (/^(?:[a-z_]+|unsafe_runtime_database_role: [a-z_]+)$/.test(message))
    return OWN_REASONS[message]
      ? `${OWN_REASONS[message]} (${message})`
      : message;
  return 'Unbekannter Fehler';
}
