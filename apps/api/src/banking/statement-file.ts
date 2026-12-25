import { randomUUID } from 'node:crypto';
import { fail } from './banking.validation';
import { FintsError } from './fints/errors';
import { camtIbans, parseCamtBatch } from './fints/statements';
import type { FintsBalance, FintsSource } from './fints/types';

/** Marks the connection behind uploaded statements. It is never contacted. */
export const FILE_BANK_URL = 'file:camt';

const unreadable = (): never =>
  fail(
    'statement_unreadable',
    422,
    'Die Datei ist kein vollständiger Kontoauszug im Format CAMT.052 oder CAMT.053 (XML).',
  );

/** One CAMT.052 or CAMT.053 file of exactly one German account. */
export function parseStatementFile(bytes: Buffer | undefined) {
  if (!bytes?.length)
    fail('statement_missing', 422, 'Es wurde keine Datei hochgeladen.');
  if (bytes.subarray(0, 2).toString('latin1') === 'PK')
    fail(
      'statement_zipped',
      422,
      'Das ist eine ZIP-Datei. Entpacke sie und lade die XML-Dateien darin einzeln hoch.',
    );
  try {
    const ibans = camtIbans(bytes);
    if (ibans.length !== 1)
      fail(
        'statement_account_ambiguous',
        422,
        'Der Auszug muss genau ein Konto mit IBAN enthalten.',
      );
    const [iban] = ibans;
    if (!/^DE\d{20}$/.test(iban))
      fail(
        'statement_iban_unsupported',
        422,
        'Auszüge lassen sich bisher nur für Konten mit deutscher IBAN hochladen.',
      );
    const source: FintsSource = {
      source_key: `file:${randomUUID()}`,
      account_key: iban,
      format: 'camt',
      bytes,
    };
    const transactions = parseCamtBatch([source], {
      account_key: iban,
      account_number: '',
      sub_account: '',
      iban,
      bic: '',
      name: '',
      holder: '',
      currency: 'EUR',
      can_sync: false,
      can_balance: false,
    });
    const dates = transactions.map((t) => t.booking_date).sort();
    return {
      file: true as const,
      iban,
      from: dates[0],
      to: dates[dates.length - 1],
      transactions,
      sources: [source],
      balances: [] as FintsBalance[],
    };
  } catch (error) {
    if (error instanceof FintsError) return unreadable();
    throw error;
  }
}
export type StatementFile = ReturnType<typeof parseStatementFile>;
