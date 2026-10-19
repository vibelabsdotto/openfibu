import { isDeepStrictEqual } from 'node:util';
import { ApiError, connect, request, UsageError } from './client.mjs';
import { sameBookingId } from './booking-tax.mjs';

// Offene Verbindlichkeit ausgleichen: derselbe Kontierungsvertrag wie im Web
// (POST /v1/bookings/kontierung-preview und /v1/bookings/kontierung mit
// settles_document_id). Konten, Betrag und Steuer leitet der Server ab.
export const SETTLE_HELP = `Offene Verbindlichkeit ausgleichen (Zahlungsausgang an Eingangsrechnung).
booking settle list --id <umsatz-id> liest die offenen Verbindlichkeiten je Beleg (Haben 3300 bzw. Kreditorenkonto minus bereits ausgleichende Buchungen mit demselben Beleg), höchstens bis zum offenen Rest des Umsatzes. matches_remainder=true heißt: Betrag passt genau. Schreibfrei.
booking settle preview --id <umsatz-id> --document-id <beleg-id> prüft schreibfrei die Zahlungsbuchung Verbindlichkeit an Bank (posting_kind payment, kein Steuerfall, Steuer 0, derselbe Beleg). Liefert fingerprint, can_save, blocking_issues und settlement.
booking settle apply --id <umsatz-id> --document-id <beleg-id> --expected-fingerprint <hex> --idempotency-key <uuid> schreibt genau eine Zahlungsbuchung als Entwurf, verknüpft mit dem Umsatz und dem Beleg. Optional --rationale <herleitung> (bei preview und apply identisch übergeben) speichert die Herleitung am Entwurf. Danach liest die CLI Auftrag und Umsatz zurück. Festgeschrieben wird erst mit der Periodensperre.
booking settle status --idempotency-key <uuid> liest genau diesen Auftrag (null = nicht gespeichert oder noch unbekannt). Bei unklarem Ausgang nur diesen Befehl lesen, Schlüssel und Payload behalten, nicht mit neuem Schlüssel wiederholen.
Keine Steuerwirkung: Aufwand und Vorsteuer stehen bereits in der Buchung zum Beleg. Bereits früher ohne denselben Beleg erfasste Zahlungen erkennt der Server nicht; vor apply prüfen.`;

export const SETTLE_ROUTES = {
  'booking settle list': { path: '/v1/bookings/bank-transactions/:id/candidates' },
  'booking settle preview': { method: 'POST', path: '/v1/bookings/kontierung-preview', fields: ['document-id', 'rationale'], required: ['id', 'document-id'], extraFlags: ['id'], readOnly: true, permissions: { tokenScopes: ['write'], note: 'schreibfreie Vorschau; der API-Guard verlangt für jeden POST Token-Scope write' } },
  'booking settle apply': { method: 'POST', path: '/v1/bookings/kontierung', fields: ['document-id', 'rationale', 'expected-fingerprint', 'idempotency-key'], required: ['id', 'document-id', 'expected-fingerprint', 'idempotency-key'], extraFlags: ['id'] },
  'booking settle status': { path: '/v1/bookings/kontierung/:key', params: { key: 'idempotency-key' } },
};

const uuid = (value, flag) => {
  if (!sameBookingId(value, value)) throw new UsageError(`--${flag} erwartet eine UUID`);
  return value.toLowerCase();
};

export async function runSettle(command, args) {
  const { url, key } = connect(args.instance);
  const idempotencyKey = command === 'booking settle apply' || command === 'booking settle status' ? uuid(args['idempotency-key'], 'idempotency-key') : null;
  if (command === 'booking settle status') {
    const data = await request(url, { path: `/v1/bookings/kontierung/${encodeURIComponent(idempotencyKey)}`, token: key });
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  const bankId = uuid(args.id ?? args._positional?.[0], 'id');
  if (command === 'booking settle list') {
    const data = await request(url, { path: `/v1/bookings/bank-transactions/${encodeURIComponent(bankId)}/candidates`, token: key });
    if (!data || data.bank_id !== bankId || !Array.isArray(data.liabilities)) throw new ApiError('API lieferte keine Liste offener Verbindlichkeiten', undefined, { error: 'invalid_response' });
    process.stdout.write(`${JSON.stringify({ bank_id: data.bank_id, liabilities: data.liabilities }, null, 2)}\n`);
    return;
  }
  const documentId = uuid(args['document-id'], 'document-id');
  if (args.rationale !== undefined && typeof args.rationale !== 'string') throw new UsageError('--rationale erwartet Text');
  // Herleitung is stored on the draft; not part of the fingerprint, but of the replayed payload.
  const payload = { bank_id: bankId, settles_document_id: documentId, ...(args.rationale !== undefined ? { rationale: args.rationale } : {}) };
  if (command === 'booking settle preview') {
    const data = await request(url, { method: 'POST', path: '/v1/bookings/kontierung-preview', body: payload, token: key });
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  const fingerprint = args['expected-fingerprint'];
  if (typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint)) throw new UsageError('--expected-fingerprint erwartet exakt 64 kleine Hexzeichen aus booking settle preview');
  const recovery = `booking settle status --idempotency-key ${idempotencyKey} --instance ${url} --json lesen. Payload und Schlüssel behalten, nicht automatisch erneut schreiben.`;
  const fail = (detail) => { throw new ApiError(`${detail}. ${recovery}`, 409, { error: 'settlement_unconfirmed' }); };
  try {
    const written = await request(url, { method: 'POST', path: '/v1/bookings/kontierung', body: { ...payload, expected_fingerprint: fingerprint, idempotency_key: idempotencyKey }, token: key, timeoutMs: 60_000 });
    if (written?.saved !== true || !sameBookingId(written.id, written.id) || written.bank_id !== bankId) fail('Ausgleich nicht bestätigt');
    const status = await request(url, { path: `/v1/bookings/kontierung/${encodeURIComponent(idempotencyKey)}`, token: key });
    if (status?.saved !== true || !sameBookingId(status.id, written.id) || status.bank_id !== bankId) fail('Auftrag bei Rücklesung nicht bestätigt');
    const bank = await request(url, { path: `/v1/bookings/bank-transactions/${encodeURIComponent(bankId)}`, token: key });
    const entry = Array.isArray(bank?.entries) ? bank.entries.find((item) => sameBookingId(item.id, written.id)) : null;
    if (!entry || entry.parent_booking_id !== bankId || entry.posting_kind !== 'payment' || entry.lifecycle !== 'draft' ||
      !isDeepStrictEqual(entry.document_ids.map((id) => id.toLowerCase()), [documentId]) || entry.tax_amount !== 0 || entry.counter_coa_id !== bank.bank_coa_id)
      fail(`Zahlungsbuchung ${written.id} am Umsatz nicht bestätigt`);
    process.stdout.write(`${JSON.stringify({ ...written, entry, bank: { id: bank.id, allocation_status: bank.allocation_status, remainder: bank.remainder, remainder_eur: bank.remainder_eur, has_documents: bank.has_documents } }, null, 2)}\n`);
  } catch (error) {
    if (!(error instanceof UsageError) && !error.message.includes(recovery)) error.message += `\n${recovery}`;
    throw error;
  }
}
