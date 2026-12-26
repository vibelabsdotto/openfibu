import { isDeepStrictEqual } from 'node:util';
import { ApiError, connect, request, UsageError } from './client.mjs';
import { sameBookingId } from './booking-tax.mjs';

export const PERIOD_HELP = `period preview --period YYYY-MM liest ausschließlich die Sperrvorschau. Sie enthält alle aktiven Entwürfe mit Buchungsmonat ODER effektivem Steuermonat in der Periode, auch Buchungen anderer Monate, genaue IDs, beide Daten, Blocker und Warnungen. fraction_of_cent nennt Entwürfe mit Bruchteilen eines Cents, booking cents stellt sie um. possible_duplicate_booking und invoice_draft_maybe_booked nennen mögliche Doppel, related ist der andere Vorgang; sie sperren nicht.
period lock verlangt --expected-fingerprint mit exakt dem geprüften Fingerprint und --idempotency-key UUID. Vollständigen Auftrag mit version period-lock-v1, Periode, Fingerprint, Schlüssel und optionaler Notiz vor dem Schreiben aufbewahren. Kein automatisches Preview+Commit, kein automatischer Retry.
period lock-command --period YYYY-MM --idempotency-key UUID liest genau diesen Auftrag und seine Journalzeilen. null beweist keinen fehlgeschlagenen laufenden Auftrag. Bei unklarem Ausgang nur diesen Befehl auf derselben Instanz lesen, Schlüssel und Payload behalten.
committed bezeichnet den historischen Auftrag; locked den aktuellen Zustand. Nach Entsperren bleibt committed wahr und locked falsch. Ein Replay sperrt nicht erneut. Neue Ergänzungen benötigen neue Vorschau und neuen Schlüssel. Entsperren ändert keine alten Journalzeilen.
Alle neuen Journalbuchungen bleiben bis zur Periodensperre draft. Generierte Quellbuchungen bleiben geschützte Entwürfe, nicht frei editierbar. Historische Antworten und Versionen bleiben unverändert. Periodensperre ist kein Jahresabschluss oder Nachweis rechtlicher Vollständigkeit.`;
const permissions = (scope) => ({ role: 'owner', tokenScopes: [scope, 'admin'] });
export const PERIOD_ROUTES = {
  'period preview': { path: '/v1/periods/:period/lock-preview', permissions: permissions('read') },
  'period lock': { method: 'POST', path: '/v1/periods/:period/lock-commit', fields: ['expected-fingerprint', 'idempotency-key', 'note'], required: ['expected-fingerprint', 'idempotency-key'], permissions: permissions('write') },
  'period lock-command': { path: '/v1/periods/:period/lock-commands/:key', params: { key: 'idempotency-key' }, permissions: permissions('read') },
};
const version = 'period-lock-v1';
const validIds = (ids) => Array.isArray(ids) && ids.every((id) => sameBookingId(id, id)) && new Set(ids.map((id) => id.toLowerCase())).size === ids.length;
const sameIds = (a, b) => validIds(a) && validIds(b) && isDeepStrictEqual(a.map((id) => id.toLowerCase()).sort(), b.map((id) => id.toLowerCase()).sort());

export async function runPeriod(command, args) {
  const period = args.period;
  if (typeof period !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new UsageError('--period erwartet YYYY-MM');
  const base = `/v1/periods/${encodeURIComponent(period)}`;
  const preview = command === 'period preview';
  const commit = command === 'period lock';
  const idempotencyKey = args['idempotency-key'];
  if (!preview && !sameBookingId(idempotencyKey, idempotencyKey)) throw new UsageError('--idempotency-key erwartet eine UUID, unverändert aus dem aufbewahrten Auftrag');
  let body;
  if (commit) {
    if (typeof args['expected-fingerprint'] !== 'string' || !/^[0-9a-f]{64}$/.test(args['expected-fingerprint'])) throw new UsageError('--expected-fingerprint erwartet exakt 64 kleine Hexzeichen aus period preview');
    if (args.note !== undefined && (typeof args.note !== 'string' || args.note.length > 500)) throw new UsageError('--note erwartet höchstens 500 Zeichen');
    body = { version, expected_fingerprint: args['expected-fingerprint'], idempotency_key: idempotencyKey, ...(args.note === undefined ? {} : { note: args.note }) };
  }
  const { url, key } = connect(args.instance);
  const recovery = `period lock-command --period ${period} --idempotency-key ${idempotencyKey} --instance ${url} --json lesen. Payload und Schlüssel behalten, nicht automatisch erneut schreiben.`;
  const fail = (detail) => { throw new ApiError(`${detail}. ${recovery}`, 409, { error: 'period_lock_changed' }); };
  const validate = (data) => {
    if (data?.version !== version || data.period !== period || data.committed !== true || typeof data.replayed !== 'boolean' || !validIds(data.ids) || typeof data.locked !== 'boolean' || data.period_state?.period !== period || data.period_state.locked !== data.locked || data.unlock_mode !== 'additions_only') fail('Periodenauftrag nicht bestätigt');
  };
  let data;
  try {
    if (preview) {
      data = await request(url, { path: `${base}/lock-preview`, token: key });
    } else {
      const path = `${base}/lock-commands/${encodeURIComponent(idempotencyKey)}`;
      let written;
      if (commit) {
        written = await request(url, { method: 'POST', path: `${base}/lock-commit`, body, token: key });
        validate(written);
      }
      data = await request(url, { path, token: key });
      if (data === null) {
        if (commit) fail('Auftrag bei Rücklesung noch nicht bestätigt');
      } else {
        validate(data);
        if (data.replayed !== true || (written && !sameIds(data.ids, written.ids))) fail('Auftrags-IDs stimmen nicht überein');
        const states = await request(url, { path: '/v1/periods', token: key });
        const statesForPeriod = Array.isArray(states) ? states.filter((state) => state.period === period) : [];
        if (statesForPeriod.length !== 1 || !isDeepStrictEqual(statesForPeriod[0], data.period_state)) fail('Aktueller Sperrzustand stimmt nicht mit Auftragsrücklesung überein');
        for (const id of data.ids) {
          const row = await request(url, { path: `/v1/bookings/journal/${encodeURIComponent(id)}`, token: key });
          if (!sameBookingId(row?.id, id) || !['posted', 'reversed'].includes(row.lifecycle)) fail(`Journalzeile ${id} nicht bestätigt`);
        }
      }
    }
  } catch (error) {
    if (!preview) error.message += `\n${recovery}`;
    throw error;
  }
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}
