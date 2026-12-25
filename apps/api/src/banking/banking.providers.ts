import type { ConfigService } from '@nestjs/config';
import type { BankCredentials } from './banking.credentials';
import type { BankingAdapter, ConnectionRow } from './banking.types';
import { fail, productVersion, text } from './banking.validation';
import type { FintsSession } from './fints/types';

export const BANK_PROVIDERS = Symbol('BANK_PROVIDERS');

/** One value the owner enters when connecting a bank. The web form renders
 * exactly these fields, so another provider needs no page of its own. */
export interface BankField {
  name: string;
  label: string;
  hint?: string;
  /** Typed hidden, stored encrypted and never returned. */
  secret?: true;
  numeric?: true;
}
export interface BankSessionOptions {
  connection: ConnectionRow;
  credentials: BankCredentials;
  /** IBANs already in the books, for accounts that carry more than one. */
  ibans: string[];
  banking_information?: Record<string, unknown>;
  tan_method_id?: number;
  tan_media_name?: string;
  signal: AbortSignal;
}
/**
 * Everything that differs between banks. Fetching, taking over, permissions
 * and state live once in the banking service. A new bank is a new provider.
 */
export interface BankProvider {
  id: string;
  name: string;
  description: string;
  /** Address of the bank, stored in the clear with the connection. */
  address: BankField[];
  /** Access values, stored encrypted. */
  credentials: BankField[];
  /** How many days back the bank delivers at most. */
  historyDays: number;
  /** Texts for error codes a session of this provider may end with. */
  messages: Record<string, string>;
  unavailable(): string | null;
  serves(bankId: string): boolean;
  /** Checks the address and returns what the connection stores. */
  locate(
    address: Record<string, string>,
  ): Promise<{ bank_id: string; bank_url: string }>;
  open(options: BankSessionOptions): Promise<FintsSession>;
}

/** German banks with FinTS access. */
export function fintsProvider(
  config: ConfigService,
  adapter: BankingAdapter,
): BankProvider {
  const version = productVersion();
  return {
    id: 'fints',
    name: 'Bank mit Bankleitzahl',
    description:
      'Für die meisten deutschen Banken und Sparkassen. Du brauchst die Zugangsdaten vom Online-Banking.',
    address: [
      { name: 'bank_id', label: 'Bankleitzahl', numeric: true },
      {
        name: 'bank_url',
        label: 'FinTS-Adresse der Bank',
        hint: 'Suche in der Hilfe deiner Bank nach „FinTS PIN/TAN“ oder „HBCI-Server“. Die Login-Seite passt hier nicht.',
      },
    ],
    credentials: [
      {
        name: 'user_id',
        label: 'Anmeldename',
        hint: 'Derselbe wie im Online-Banking.',
      },
      { name: 'pin', label: 'PIN', secret: true },
    ],
    historyDays: 365,
    messages: {
      fints_unsupported_challenge:
        'Dieses optische Freigabeverfahren wird nicht unterstützt. Bitte ein anderes TAN-Verfahren wählen.',
      fints_bank_rejected:
        'Die Bank hat den Vorgang abgewiesen. Bitte Zugang und Freigabe prüfen. Es erfolgt kein automatischer Wiederholungsversuch.',
      fints_tan_media_unavailable:
        'Das benötigte TAN-Medium ist nicht verfügbar. Bitte die TAN-Auswahl zurücksetzen.',
      fints_poll_limit:
        'Die Bankfreigabe wurde nicht rechtzeitig bestätigt. Bitte einen neuen Vorgang starten.',
    },
    unavailable() {
      const product = config.get<string>('FINTS_PRODUCT_ID', '');
      if (!/^[A-Za-z0-9]{1,25}$/.test(product))
        return 'fints_product_id_missing';
      return version === 'unknown' ? 'fints_product_version_missing' : null;
    },
    serves: (bankId) => /^\d{8}$/.test(bankId),
    async locate({ bank_id, bank_url }) {
      if (!/^\d{8}$/.test(bank_id)) fail('invalid_bank_id');
      text(bank_url, 2048);
      let endpoint: string;
      try {
        endpoint = await adapter.validateEndpoint(bank_url);
      } catch {
        fail(
          'invalid_bank_endpoint',
          422,
          'Bitte eine öffentliche HTTPS-Bankadresse ohne Weiterleitung angeben.',
        );
      }
      if (endpoint !== bank_url)
        fail(
          'bank_endpoint_confirmation_required',
          422,
          'Bitte die vollständige Bankadresse ausdrücklich bestätigen.',
        );
      return { bank_id, bank_url };
    },
    open: ({ connection, credentials, ...dialog }) =>
      adapter.create({
        bank_id: connection.bank_id,
        bank_url: connection.bank_url,
        user_id: credentials.user_id,
        pin: credentials.pin,
        product_id: config.get<string>('FINTS_PRODUCT_ID')!,
        product_version: version,
        banking_information: dialog.banking_information,
        tan_method_id: dialog.tan_method_id,
        tan_media_name: dialog.tan_media_name,
        signal: dialog.signal,
      }),
  };
}
