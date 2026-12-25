import { HttpException, Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AuthContext } from '../auth/auth.types';
import { BilanzService } from '../bilanz/bilanz.service';
import { bankTransactionList } from '../bookings/bank-read';
import { toEur, toMinor } from '../money';
import { BANK_PROVIDERS, type BankProvider } from './banking.providers';
import {
  BankingService,
  berlinDay,
  type BankFetch,
  type FetchResult,
} from './banking.service';
import { BankingStore } from './banking.store';
import type { Operation, SyncAccountRow } from './banking.types';
import { day, fail, iso, syncInput } from './banking.validation';

/** Read again on every fetch: banks add late movements to closed days. */
const OVERLAP_DAYS = 3;
/** First fetch of an account without any history. */
const FIRST_DAYS = 30;
const before = (date: string, days: number) =>
  new Date(Date.parse(date) - days * 86400000).toISOString().slice(0, 10);

type AccountState =
  /** No bank access: movements come from statement files. */
  | 'manual'
  /** Has access, but was not part of the current fetch. */
  | 'idle'
  | 'setup_required'
  | 'running'
  /** The bank waits for the owner; `operation` says for what. */
  | 'waiting'
  | 'done'
  | 'failed';
interface Failure {
  code: string;
  message: string;
}
interface Plan {
  from: string;
  to: string;
  /** Days the bank no longer delivers. */
  gap: { from: string; to: string } | null;
}
interface Part {
  connection_id: string;
  /** Bank account to its period. */
  accounts: Map<string, Plan>;
  result?: FetchResult;
  error?: Failure;
}
interface Run {
  id: string;
  preview: boolean;
  started_at: string;
  parts: Part[];
  starting: boolean;
}

function accountState(view: Operation): AccountState {
  switch (view.state) {
    case 'running':
      return 'running';
    case 'preview_ready':
    case 'completed':
      return 'done';
    case 'failed':
    case 'expired':
    case 'cancelled':
      return 'failed';
    default:
      return 'waiting';
  }
}
function failure(view: Operation): Failure | null {
  if (view.error) return view.error;
  if (view.state === 'expired')
    return {
      code: 'operation_expired',
      message:
        'Die Freigabe kam nicht rechtzeitig. Rufe die Umsätze noch einmal ab.',
    };
  if (view.state === 'cancelled')
    return {
      code: 'operation_cancelled',
      message: 'Der Abruf wurde abgebrochen.',
    };
  return null;
}

/**
 * The one fetch for all bank accounts. Every bank runs on its own, so a bank
 * that fails or waits for an approval holds up no other. State lives in this
 * process; what was taken over lives in the database.
 */
@Injectable()
export class BankSyncService {
  /** The latest fetch of each company. */
  private readonly runs = new Map<string, Run>();
  constructor(
    private readonly banking: BankingService,
    private readonly store: BankingStore,
    private readonly bilanz: BilanzService,
    @Inject(BANK_PROVIDERS) private readonly providers: BankProvider[],
  ) {}

  private busy(run: Run) {
    return (
      run.starting ||
      run.parts.some(
        ({ result }) =>
          result && ['running', 'waiting'].includes(accountState(result.view)),
      )
    );
  }

  /** A fetch that is still going on is shown, never started twice. */
  async start(auth: AuthContext, input: unknown) {
    await this.store.authorize(auth, true, undefined, 'agent');
    const wanted = input ?? {};
    syncInput(wanted);
    const previous = this.runs.get(auth.tenantId);
    if (previous && this.busy(previous)) return this.view(auth);
    const run: Run = {
      id: randomUUID(),
      preview: wanted.preview === true,
      started_at: new Date().toISOString(),
      parts: [],
      starting: true,
    };
    this.runs.set(auth.tenantId, run);
    try {
      const all = await this.store.syncAccounts(auth);
      const selected = wanted.account_ids
        ? wanted.account_ids.map((id) => {
            const account = all.find((a) => a.id === id || a.link_id === id);
            if (!account) return fail('not_found', 404);
            if (!account.online)
              return fail(
                'account_not_supported',
                422,
                `„${account.name}“ hat keinen Bankzugang. Lade dafür einen Kontoauszug hoch.`,
              );
            return account;
          })
        : all.filter((account) => account.online);
      if (!selected.length)
        fail(
          'no_bank_connection',
          409,
          'Es ist noch keine Bank verbunden. Verbinde sie unter Einstellungen, Bankzugänge.',
        );
      const today = berlinDay(new Date());
      const to = wanted.to && wanted.to < today ? wanted.to : today;
      if (wanted.from && wanted.from > to) fail('invalid_date_range');
      const banks = new Set(selected.map((a) => a.connection_id!));
      await Promise.all(
        [...banks].map(async (connection_id) => {
          const accounts = selected.filter(
            (a) => a.connection_id === connection_id,
          );
          const part: Part = { connection_id, accounts: new Map() };
          run.parts.push(part);
          const complete: string[] = [];
          for (const account of accounts) {
            const { plan, closed } = this.plan(account, wanted.from, to, today);
            part.accounts.set(account.id, plan);
            if (closed) complete.push(account.link_id!);
          }
          if (accounts.some((a) => !a.stored)) return;
          const fetch: BankFetch = {
            connection_id,
            link_ids: accounts.map((a) => a.link_id!),
            // One dialog per bank covers the longest period of its accounts.
            from: [...part.accounts.values()].map((p) => p.from).sort()[0],
            to,
            preview: run.preview,
            complete,
          };
          for (const plan of part.accounts.values()) plan.from = fetch.from;
          try {
            part.result = await this.banking.fetch(auth, fetch);
          } catch (error) {
            part.error = this.refusal(error);
          }
        }),
      );
    } catch (error) {
      if (previous) this.runs.set(auth.tenantId, previous);
      else this.runs.delete(auth.tenantId);
      throw error;
    } finally {
      run.starting = false;
    }
    return this.view(auth);
  }

  /**
   * Continues where the account's movements end in the books, not where the
   * bank was last asked: movements that were fetched but never taken over pull
   * the start back.
   */
  private plan(
    account: SyncAccountRow,
    from: string | undefined,
    to: string,
    today: string,
  ): { plan: Plan; closed: boolean } {
    const provider = this.providers.find((p) => p.serves(account.bank_id!))!;
    const limit = before(today, provider.historyDays);
    const covered = account.covered_at
      ? berlinDay(new Date(account.covered_at))
      : account.last_booking_date && day(account.last_booking_date);
    const wanted =
      from ??
      [
        covered ? before(covered, OVERLAP_DAYS) : before(today, FIRST_DAYS),
        ...account.open_days.filter((open) => open >= limit),
      ].sort()[0];
    const missing = [from ?? covered, ...account.open_days]
      .filter((date): date is string => !!date && date < limit)
      .sort()[0];
    const start = [wanted < limit ? limit : wanted, to].sort()[0];
    return {
      plan: {
        from: start,
        to,
        gap: missing ? { from: missing, to: before(limit, 1) } : null,
      },
      closed: !from || !covered || from <= covered,
    };
  }

  private refusal(error: unknown): Failure {
    const body = error instanceof HttpException ? error.getResponse() : null;
    if (body && typeof body === 'object' && 'error' in body)
      return {
        code: String(body.error),
        message: 'message' in body ? String(body.message) : '',
      };
    return {
      code: 'bank_action_failed',
      message: 'Der Abruf konnte nicht gestartet werden.',
    };
  }

  /** Every bank account in the same shape, whichever bank it belongs to. */
  async view(auth: AuthContext) {
    await this.store.authorize(auth, true, undefined, 'agent');
    const run = this.runs.get(auth.tenantId);
    const busy = !!run && this.busy(run);
    const rows = await this.store.syncAccounts(auth);
    const differences = busy ? null : await this.differences(auth, rows);
    const accounts = rows.map((row) => {
      const part = run?.parts.find(
        (p) => p.connection_id === row.connection_id && p.accounts.has(row.id),
      );
      const plan = part?.accounts.get(row.id);
      const view = part?.result?.view;
      let state: AccountState = row.online ? 'idle' : 'manual';
      let error: Failure | null = null;
      if (view) {
        state = accountState(view);
        error = failure(view);
      } else if (part?.error) {
        state = 'failed';
        error = part.error;
      } else if (row.online && !row.stored) {
        state = 'setup_required';
        error = {
          code: 'credentials_missing',
          message:
            'Die Zugangsdaten fehlen. Trage sie in den Einstellungen unter Bankzugänge ein.',
        };
      } else if (part && run!.starting) state = 'running';
      const counts = part?.result?.counts?.get(row.id);
      return {
        id: row.id,
        name: row.name,
        iban: row.iban,
        connection_id: row.online ? row.connection_id : null,
        connection_name: row.online ? row.connection_name : null,
        state,
        from: plan?.from ?? null,
        to: plan?.to ?? null,
        gap: plan?.gap ?? null,
        new: counts?.new ?? 0,
        duplicate: counts?.duplicate ?? 0,
        review: row.review_count,
        review_import_id: row.review_import_id,
        import_id: view?.import_id ?? null,
        last_sync_at: iso(row.last_sync_at),
        last_transaction_date: row.last_booking_date
          ? day(row.last_booking_date)
          : null,
        balance_eur: row.balance_eur,
        balance_as_of: iso(row.balance_as_of),
        difference_eur: differences?.get(row.id) ?? null,
        operation:
          view && state === 'waiting'
            ? {
                id: view.id,
                state: view.state,
                expires_at: view.expires_at,
                tan_methods: view.tan_methods,
                tan_media: view.tan_media,
                challenge: view.challenge,
              }
            : null,
        error,
      };
    });
    const part = accounts.filter((a) =>
      run?.parts.some((p) => p.accounts.has(a.id)),
    );
    return {
      id: run?.id ?? null,
      state: !run
        ? ('idle' as const)
        : run.starting || part.some((a) => a.state === 'running')
          ? ('running' as const)
          : part.some((a) => a.state === 'waiting')
            ? ('waiting' as const)
            : part.every((a) => a.state === 'done')
              ? ('completed' as const)
              : ('incomplete' as const),
      preview: run?.preview ?? false,
      started_at: run?.started_at ?? null,
      accounts,
    };
  }

  /**
   * Balance at the bank minus the books on the same day. Movements that wait
   * for their booking count as known, so any rest is a movement that is
   * missing or booked twice, or a missing opening balance.
   */
  private async differences(auth: AuthContext, rows: SyncAccountRow[]) {
    const differences = new Map<string, string>();
    const trials = new Map<string, Map<string, number>>();
    for (const row of rows) {
      if (
        row.balance_eur === null ||
        !row.balance_as_of ||
        !row.skr_account ||
        rows.some((r) => r.id !== row.id && r.skr_account === row.skr_account)
      )
        continue;
      const to = berlinDay(new Date(row.balance_as_of));
      if (!trials.has(to))
        trials.set(
          to,
          new Map(
            (await this.bilanz.trialBalance(to, true)).accounts.map((a) => [
              a.number,
              a.balance,
            ]),
          ),
        );
      let known = trials.get(to)!.get(row.skr_account) ?? 0;
      for (let page = 1, pages = 1; page <= pages; page++) {
        const open = await bankTransactionList(
          this.store.database.db,
          auth.tenantId,
          { bank_account: row.id, allocation: 'open', to, page, limit: 100 },
        );
        pages = Math.ceil(open.total / open.page_size);
        for (const item of open.items) known += item.remainder;
      }
      differences.set(row.id, toEur(toMinor(row.balance_eur) - known));
    }
    return differences;
  }
}
