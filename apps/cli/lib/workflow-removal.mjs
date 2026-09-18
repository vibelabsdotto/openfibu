import { ApiError, UsageError, request } from './client.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sameId = (a, b) => typeof a === 'string' && typeof b === 'string' && uuid.test(a) && uuid.test(b) && a.toLowerCase() === b.toLowerCase();

export const WORKFLOW_REMOVAL_HELP = `Löschen:
  rm/delete löscht den Datensatz tatsächlich. Es gibt keinen Archivierungsmodus.
  can_delete und delete_block_reason kommen aus derselben Prüfung wie DELETE.
  Festgeschriebene Buchungen, ausgestellte Originale und geschützte Verwendungen
  bleiben gesperrt. Historische Auditzeilen und verbrauchte Nummern bleiben erhalten.
  Genau ein DELETE, anschließend GET auf dieselbe ID. Erst 404 bestätigt die Löschung.
  Bei Antwortverlust nur den angegebenen GET prüfen, nicht blind erneut löschen.`;

/** One explicit final DELETE, confirmed by a 404 readback. Never retry DELETE. */
export async function removeWorkflowRecord(instance, { path, id, token, label = "Datensatz" }) {
  if (typeof id !== 'string' || !uuid.test(id)) {
    throw new UsageError(`Endgültiges Löschen benötigt die vollständige unveränderte UUID des ${label}.`);
  }
  const readHelp = `Auf derselben Instanz GET ${path} prüfen; keinen weiteren DELETE automatisch senden.`;
  try {
    const result = await request(instance, { method: 'DELETE', path, token });
    if (result?.ok !== true || !sameId(result?.id, id) || result?.deleted !== true || result?.archived === true) {
      throw new ApiError(`Löschantwort passt nicht zum Auftrag. ${readHelp}`, 0, { error: 'delete_response_mismatch', id });
    }
  } catch (error) {
    if (!(error instanceof ApiError) || error.body?.error === 'delete_response_mismatch') throw error;
    if (error.status > 0 && error.status < 500 && error.body?.error !== 'invalid_response') {
      if (error.body?.error === 'workflow_delete_blocked') {
        throw new ApiError(`Der ${label} ist nicht löschbar (${error.body?.delete_block_reason ?? 'geschützt'}).`, error.status, error.body);
      }
      throw error;
    }
  }

  try {
    await request(instance, { path, token });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404 && error.body?.error === 'not_found') return { ok: true, id, deleted: true };
    throw new ApiError(`Löschung noch nicht bestätigt. ${readHelp}`, 0, { error: 'delete_unconfirmed', id });
  }
  throw new ApiError(`Der ${label} ist nach dem Löschauftrag noch lesbar. ${readHelp}`, 0, { error: 'delete_unconfirmed', id });
}
