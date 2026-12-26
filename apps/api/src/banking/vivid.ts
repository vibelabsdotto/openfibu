import { BANK_SOURCE_MAX_BYTES, vividPage } from '../documents/bank-source';
import { toEur, toMinor } from '../money';
import type { BankProvider } from './banking.providers';
import { digest, fail, text, uuid, validDate } from './banking.validation';
import type {
  FintsAccount,
  FintsBalance,
  FintsSession,
  FintsSource,
  FintsStep,
  FintsTransaction,
} from './fints/types';

/** Fixed on purpose: nobody can send a stored key to another address. */
const API = 'https://api.prime.vivid.money/sme-integration/api/v1';
const MAX_PAGES = 500;
/** Vivid recommends reading the last 14 days again to catch late changes. */
const LATE_DAYS = 14;
/** 90 days from midnight UTC. One day less holds in every time zone. */
const HISTORY_DAYS = 89;

const messages: Record<string, string> = {
  vivid_key_invalid:
    'Vivid lehnt den API-Schlüssel ab. Er ist falsch, gelöscht oder abgelaufen. Lege in Vivid einen neuen an und trage ihn hier ein.',
  vivid_address_not_allowed:
    'Dieser API-Schlüssel gilt bei Vivid nur für bestimmte IP-Adressen. Trage in Vivid auch die öffentliche IP-Adresse des Servers ein, auf dem OpenFibu läuft, oder lege einen Schlüssel ohne IP-Beschränkung an.',
  vivid_scope_missing:
    'Dem API-Schlüssel fehlen Rechte. Er muss Konten und Umsätze lesen dürfen. Lege in Vivid einen neuen Schlüssel mit beiden Rechten an.',
  vivid_plan_missing:
    'Der API-Zugang gehört nicht zu eurem Vivid-Tarif. Er ist nur in bezahlten Tarifen enthalten.',
  vivid_access_denied:
    'Vivid erlaubt den Zugriff mit diesem API-Schlüssel nicht. Prüfe in Vivid, ob die Person, die ihn angelegt hat, noch Zugriff hat.',
  vivid_rate_limited:
    'Vivid nimmt gerade keine weiteren Abfragen an. Versuche es in ein paar Minuten noch einmal.',
  vivid_unreachable:
    'Vivid ist gerade nicht erreichbar. Versuche es später noch einmal.',
  vivid_response_invalid:
    'Die Antwort von Vivid war unvollständig oder unlesbar. Es wurde nichts übernommen.',
  vivid_account_missing:
    'Vivid zeigt mit diesem API-Schlüssel kein passendes Konto. Prüfe, ob die Person, die ihn angelegt hat, das Konto sehen darf.',
};
const reject = (code: string): never => fail(code, 409, messages[code]);
const invalid = () => reject('vivid_response_invalid');

/** Decides by status and code. Vivid's own message never leaves this file. */
function refused(status: number, code: unknown): never {
  if (code === 'address_not_allowed') reject('vivid_address_not_allowed');
  if (code === 'scope_denied') reject('vivid_scope_missing');
  if (code === 'tariff_unavailable') reject('vivid_plan_missing');
  if (status === 401) reject('vivid_key_invalid');
  if (status === 403) reject('vivid_access_denied');
  if (status === 429) reject('vivid_rate_limited');
  if (status >= 500) reject('vivid_unreachable');
  return invalid();
}

const berlin = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function berlinDay(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    return invalid();
  validDate(value.slice(0, 10));
  return berlin.format(new Date(value));
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function label(value: unknown): string {
  if (value == null) return '';
  if (typeof value !== 'string' || value.includes('\0')) return invalid();
  return value;
}

const plainIban = (value: unknown) =>
  label(value).replace(/\s/g, '').toUpperCase();

function minor(value: unknown): number {
  if (
    typeof value !== 'string' ||
    value.length > 100 ||
    !/^-?\d+(?:\.\d{1,4}0*)?$/.test(value)
  )
    return invalid();
  try {
    return toMinor(value);
  } catch {
    return invalid();
  }
}

interface Page {
  source_key: string;
  bytes: Buffer;
}

/**
 * Settled movements of one account between two booking days. A card hold that
 * settled since `from` counts too, although Vivid keeps its original date.
 */
export function vividTransactions(
  account: string,
  pages: Page[],
  from: string,
  to: string,
): FintsTransaction[] {
  const seen = new Map<string, FintsTransaction>();
  for (const { source_key, bytes } of pages) {
    for (const [source_index, row] of vividPage(bytes).transactions.entries()) {
      const t = record(row);
      if (t.account_id !== account) invalid();
      if (t.state !== 'completed') continue;
      text(t.id);
      if (t.id.trim() !== t.id || t.currency !== 'EUR') invalid();
      const amount = minor(t.amount);
      const booking_date = berlinDay(t.show_at ?? t.created_at);
      if (
        !amount ||
        booking_date > to ||
        (booking_date < from && berlinDay(t.updated_at) < from)
      )
        continue;
      const counterparty = record(t.counterparty ?? {});
      const iban = plainIban(counterparty.account_number);
      const transaction: FintsTransaction = {
        account_key: account,
        booking_date,
        value_date: null,
        amount_eur: t.amount as string,
        currency: 'EUR',
        counterparty_name: label(
          counterparty.name ?? record(t.merchant ?? {}).name,
        ),
        counterparty_iban: /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)
          ? iban
          : '',
        purpose: label(t.reference),
        bank_reference: 'vivid:' + t.id,
        end_to_end_id: '',
        source_key,
        source_index,
        booked: true,
        // The record ID survives metadata corrections and settlement.
        fingerprint: digest(['vivid', 'vivid:' + t.id]),
      };
      const previous = seen.get(t.id);
      if (!previous) seen.set(t.id, transaction);
      else if (
        toMinor(previous.amount_eur) !== amount ||
        previous.booking_date !== booking_date
      )
        invalid();
    }
  }
  return [...seen.values()];
}

class VividSession implements FintsSession {
  constructor(
    private readonly key: string,
    private readonly ibans: string[],
    private readonly signal: AbortSignal,
  ) {}

  private async post(path: string, body: object): Promise<Buffer> {
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      let bytes: Buffer;
      try {
        response = await fetch(`${API}/${path}`, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.any([this.signal, AbortSignal.timeout(30000)]),
          headers: {
            Authorization: this.key,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });
        bytes = Buffer.from(await response.arrayBuffer());
      } catch {
        // The cause may carry the request. Only the code leaves this call.
        return reject('vivid_unreachable');
      }
      if (bytes.includes(this.key) || bytes.length > BANK_SOURCE_MAX_BYTES)
        invalid();
      if (response.ok) return bytes;
      const wait = Number(response.headers.get('retry-after') ?? 2 ** attempt);
      if (response.status === 429 && attempt < 3 && wait >= 0 && wait <= 60) {
        await new Promise((resolve) => setTimeout(resolve, wait * 1000));
        if (this.signal.aborted) reject('vivid_unreachable');
        continue;
      }
      let code: unknown;
      try {
        const answer = JSON.parse(bytes.toString('utf8')) as {
          errors?: { code?: unknown }[];
        };
        code = answer.errors?.[0]?.code;
      } catch {
        // An answer without a readable code is judged by its status alone.
      }
      refused(response.status, code);
    }
  }

  private async accounts() {
    let answer: unknown;
    const bytes = await this.post('accounts/current/list', {
      include_closed: true,
    });
    try {
      answer = JSON.parse(bytes.toString('utf8'));
    } catch {
      invalid();
    }
    const list = record(answer).accounts;
    if (!Array.isArray(list)) return invalid();
    return list.map((value) => {
      const account = record(value);
      uuid(account.id);
      return { ...account, id: account.id };
    }) as (Record<string, unknown> & { id: string })[];
  }

  private async pages(prefix: string, body: object): Promise<Page[]> {
    const pages: Page[] = [];
    const cursors = new Set<string>();
    let cursor: string | null = null;
    do {
      if (pages.length >= MAX_PAGES) invalid();
      const bytes = await this.post('transactions/list', {
        ...body,
        limit: 500,
        ...(cursor === null ? {} : { cursor }),
      });
      cursor = vividPage(bytes).next;
      if (cursor !== null && cursors.has(cursor)) invalid();
      if (cursor !== null) cursors.add(cursor);
      pages.push({ source_key: `${prefix}-${pages.length}`, bytes });
    } while (cursor !== null);
    return pages;
  }

  async connect(): Promise<FintsStep> {
    const accounts = (await this.accounts()).map((account): FintsAccount => {
      const details = Array.isArray(account.account_details)
        ? account.account_details.map(record)
        : [];
      const detail =
        details.find((d) => this.ibans.includes(plainIban(d.iban))) ??
        details.find((d) => d.type === 'local') ??
        details[0] ??
        {};
      const iban = plainIban(detail.iban);
      return {
        account_key: account.id,
        account_number: '',
        sub_account: '',
        iban,
        bic: label(detail.bic),
        name: label(account.name),
        holder: label(detail.holder_name),
        currency: label(account.currency),
        can_sync: !!iban && account.state !== 'closed',
        // The key's creator may hide balances, so a missing one is no error.
        can_balance: false,
      };
    });
    if (!accounts.some((a) => a.can_sync)) reject('vivid_account_missing');
    return { state: 'accounts_available', accounts };
  }

  async sync(
    accounts: FintsAccount[],
    from: string,
    to: string,
  ): Promise<FintsStep> {
    const as_of = new Date().toISOString();
    const known = await this.accounts();
    // Vivid refuses a question that reaches further back than its history.
    const late = new Date(
      Math.max(
        Date.parse(from) - LATE_DAYS * 86400000,
        Date.now() - HISTORY_DAYS * 86400000,
      ),
    );
    const sources: FintsSource[] = [];
    const transactions: FintsTransaction[] = [];
    const balances: FintsBalance[] = [];
    for (const [index, { account_key }] of accounts.entries()) {
      const account = known.find((a) => a.id === account_key);
      // Vivid answers an account the key may not see with an empty list.
      if (!account) return reject('vivid_account_missing');
      const pages = await this.pages(`vivid-${index}`, {
        account_ids: [account_key],
        updated_from: late.toISOString(),
      });
      transactions.push(...vividTransactions(account_key, pages, from, to));
      for (const page of pages)
        sources.push({ ...page, account_key, format: 'vivid' });
      if (account.balance === null || account.balance === undefined) continue;
      // Card holds already lower the available amount, but are not booked.
      let booked = minor(record(account.balance).available);
      for (const { bytes } of await this.pages('hold', {
        account_ids: [account_key],
        state: 'pending',
      }))
        for (const row of vividPage(bytes).transactions)
          booked -= Math.min(0, minor(record(row).amount));
      balances.push({
        account_key,
        amount_eur: toEur(booked),
        currency: 'EUR',
        as_of,
      });
    }
    return {
      state: 'preview_ready',
      from: transactions.reduce(
        (first, t) => (t.booking_date < first ? t.booking_date : first),
        from,
      ),
      transactions,
      sources,
      balances,
    };
  }

  continue(): Promise<FintsStep> {
    return fail('invalid_continuation', 409);
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

export const vividProvider: BankProvider = {
  id: 'vivid',
  name: 'Vivid Business',
  description:
    'Lege in Vivid unter „API“ einen Schlüssel an, der Konten und Umsätze lesen darf. Wenn du ihn dort auf IP-Adressen beschränkst, trage die öffentliche IP-Adresse des Servers ein, auf dem OpenFibu läuft. Der Schlüssel gilt höchstens 180 Tage.',
  address: [],
  credentials: [
    {
      name: 'api_key',
      label: 'API-Schlüssel',
      hint: 'Vivid zeigt ihn nur einmal direkt nach dem Anlegen.',
      secret: true,
    },
  ],
  historyDays: HISTORY_DAYS,
  messages,
  unavailable: () => null,
  serves: (bankId) => bankId === 'vivid',
  locate: () => Promise.resolve({ bank_id: 'vivid', bank_url: API }),
  open: ({ credentials, ibans, signal }) => {
    const key = credentials.api_key.trim();
    // Anything else cannot be a key and must not reach an HTTP header.
    if (!/^[\x21-\x7e]+$/.test(key)) reject('vivid_key_invalid');
    return Promise.resolve(new VividSession(key, ibans, signal));
  },
};
