import { createHash } from 'node:crypto';
import type { FinTSConfig } from 'lib-fints' with {
  'resolution-mode': 'import',
};
import { FintsEngine, type Library, type Response } from './engine';
import { diagnose, diagnoseAsync, fail, sanitizedError } from './errors';
import { loadLibrary } from './library';
import { dateOnly, parseCamtBatch, parseMt940 } from './statements';
import { createSecureTransport, validateBankEndpoint } from './transport';
import type {
  FintsAccount,
  FintsBalance,
  FintsContinueInput,
  FintsSession,
  FintsSessionOptions,
  FintsSource,
  FintsStep,
  FintsTransaction,
} from './types';
export { validateBankEndpoint };
export type { FintsSession, FintsSessionOptions } from './types';

function accountKey(bank: string, number: string, sub: string): string {
  return createHash('sha256')
    .update(JSON.stringify([bank, number, sub]))
    .digest('hex');
}
function bounded(value: string, maximum: number): string {
  return Array.from(value)
    .filter(
      (char) => char.charCodeAt(0) >= 32 || char === '\n' || char === '\t',
    )
    .join('')
    .replaceAll('\x7f', '')
    .slice(0, maximum);
}
class Session implements FintsSession {
  private state?: FintsStep;
  private started = false;
  private closed = false;
  private busy = false;
  private readonly expires = Date.now() + 600_000;
  private phase: 'synchronize' | 'balance' | 'statements' = 'synchronize';
  private action: 'connect' | 'sync' = 'connect';
  private selected: FintsAccount[] = [];
  private accounts: FintsAccount[] = [];
  private accountIndex = 0;
  private from = '';
  private to = '';
  private pending?: Response;
  private submittedTan?: string;
  private readyAt = 0;
  private polls = 0;
  private challengeKey?: string;
  private requested: FintsAccount[] = [];
  private balances: FintsBalance[] = [];
  private sources: FintsSource[] = [];
  private transactions: FintsTransaction[] = [];
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly onAbort: () => void;
  constructor(
    private readonly engine: FintsEngine,
    private readonly config: FinTSConfig,
    private savedMethod?: number,
    private savedMedia?: string,
    private readonly signal?: AbortSignal,
  ) {
    this.timer = setTimeout(() => {
      void this.close();
    }, 600_000);
    this.timer.unref();
    this.onAbort = () => {
      void this.close();
    };
    signal?.addEventListener('abort', this.onAbort, { once: true });
  }
  private async run(work: () => Promise<FintsStep>): Promise<FintsStep> {
    if (this.busy) fail('fints_busy');
    if (Date.now() >= this.expires) {
      await this.close();
      fail('fints_expired');
    }
    if (this.closed || this.signal?.aborted) fail('fints_closed');
    this.busy = true;
    try {
      const step = await work();
      if (this.closed || this.signal?.aborted) fail('fints_closed');
      this.state = step;
      return step;
    } catch (error) {
      const sanitized = sanitizedError(error);
      // User input mistakes and early polls are recoverable without a bank call.
      if (
        ![
          'fints_invalid_input',
          'fints_invalid_state',
          'fints_poll_too_early',
        ].includes(sanitized.code)
      )
        await this.close();
      throw sanitized;
    } finally {
      this.busy = false;
    }
  }
  connect(): Promise<FintsStep> {
    return this.run(async () => {
      if (this.started) fail('fints_invalid_state');
      this.started = true;
      return this.accept(await this.engine.synchronize());
    });
  }
  sync(accounts: FintsAccount[], from: string, to: string): Promise<FintsStep> {
    return this.run(async () => {
      if (this.started) fail('fints_invalid_state');
      try {
        dateOnly(from);
        dateOnly(to);
      } catch {
        fail('fints_invalid_input');
      }
      if (
        !accounts.length ||
        accounts.length > 50 ||
        new Set(accounts.map((a) => a.account_key)).size !== accounts.length ||
        from > to ||
        Date.parse(to) - Date.parse(from) > 366 * 24 * 60 * 60 * 1000
      )
        fail('fints_invalid_input');
      this.action = 'sync';
      this.started = true;
      this.requested = accounts.map((a) => ({ ...a }));
      this.from = from;
      this.to = to;
      return this.accept(await this.engine.synchronize());
    });
  }
  continue(input: FintsContinueInput): Promise<FintsStep> {
    return this.run(async () => {
      const keys = Object.keys(input);
      const state = this.state?.state;
      if (state === 'select_tan_method') {
        if (
          keys.length !== 1 ||
          keys[0] !== 'tan_method_id' ||
          !Number.isInteger(input.tan_method_id) ||
          !this.config.availableTanMethods.some(
            (m) => m.id === input.tan_method_id,
          )
        )
          fail('fints_invalid_input');
        diagnose('select_tan_method', () =>
          this.config.selectTanMethod(input.tan_method_id!),
        );
        this.config.tanMediaName = undefined;
        this.savedMethod = undefined;
        this.savedMedia = undefined;
        return this.afterSelection();
      }
      if (state === 'select_tan_media') {
        if (
          keys.length !== 1 ||
          keys[0] !== 'tan_media_name' ||
          !input.tan_media_name ||
          !this.config.selectedTanMethod?.activeTanMedia.includes(
            input.tan_media_name,
          )
        )
          fail('fints_invalid_input');
        diagnose('select_tan_media', () =>
          this.config.selectTanMedia(input.tan_media_name!),
        );
        return this.accept(await this.engine.synchronize());
      }
      if (
        !this.pending ||
        !['tan_required', 'approval_pending'].includes(state || '')
      )
        fail('fints_invalid_state');
      const method = this.config.selectedTanMethod;
      if (!method) fail('fints_protocol_error');
      if (state === 'approval_pending') {
        if (keys.length) fail('fints_invalid_input');
        if (Date.now() < this.readyAt) fail('fints_poll_too_early');
        const maximum = Math.min(60, method.decoupled?.maxStatusRequests ?? 60);
        if (++this.polls > maximum) fail('fints_poll_limit');
      } else if (
        keys.length !== 1 ||
        keys[0] !== 'tan' ||
        typeof input.tan !== 'string' ||
        !input.tan.length ||
        input.tan.length > 99 ||
        Array.from(input.tan).some(
          (char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127,
        )
      ) {
        fail('fints_invalid_input');
      }
      const pending = this.pending;
      this.pending = undefined;
      this.submittedTan = input.tan;
      try {
        return await this.accept(
          await this.engine.resume(pending.tanReference!, input.tan),
        );
      } finally {
        this.submittedTan = undefined;
      }
    });
  }
  private challenge(response: Response): FintsStep {
    if (!response.success || response.bankAnswers.some((a) => a.code >= 9000))
      fail('fints_bank_rejected');
    const method = this.config.selectedTanMethod;
    if (!method) fail('fints_protocol_error', 'challenge_method_missing');
    if (!response.tanReference)
      fail('fints_protocol_error', 'challenge_reference_missing');
    const text = response.tanChallenge || '';
    if (
      response.tanPhoto ||
      /(?:CHLGUC|CHLGTEXT|HHD_UC|<img|<svg|<html)/i.test(text)
    )
      fail('fints_unsupported_challenge');
    if (Number(method.tanMediaRequirement) === 2 && !this.config.tanMediaName)
      fail('fints_tan_media_unavailable');
    const key = `${this.phase}:${this.accountIndex}:${response.tanReference}`;
    const previous = this.challengeKey === key;
    this.challengeKey = key;
    if (!previous) this.polls = 0;
    const seconds = previous
      ? method.decoupled?.waitingSecondsBetweenStatusRequests
      : method.decoupled?.waitingSecondsBeforeFirstStatusRequest;
    const wait = method.isDecoupled
      ? Math.max(1_000, (Number.isFinite(seconds) ? seconds! : 5) * 1_000)
      : 0;
    if (wait > 600_000) fail('fints_poll_limit');
    this.readyAt = Date.now() + wait;
    this.pending = response;
    // The bank may echo identifiers/PINs. Do not emit the PIN or login even in a
    // nominal challenge string. Other bank prose is displayed strictly as text.
    let safeText = bounded(text, 2048);
    for (const secret of [
      this.config.pin,
      this.config.userId,
      this.submittedTan,
    ]) {
      if (secret) safeText = safeText.split(secret).join('[entfernt]');
    }
    return {
      state: method.isDecoupled ? 'approval_pending' : 'tan_required',
      challenge: {
        text: safeText,
        decoupled: method.isDecoupled,
        retry_after_ms: wait,
      },
    };
  }
  private async afterSelection(): Promise<FintsStep> {
    const method = this.config.selectedTanMethod;
    if (!method) fail('fints_invalid_state');
    if (
      Number(method.tanMediaRequirement) > 0 &&
      method.activeTanMedia.length &&
      !this.config.tanMediaName
    ) {
      return {
        state: 'select_tan_media',
        tan_media: [...method.activeTanMedia],
      };
    }
    this.phase = 'synchronize';
    return this.accept(await this.engine.synchronize());
  }
  private discover(): FintsAccount[] {
    const accounts = this.config.bankingInformation.upd?.bankAccounts;
    if (!accounts || accounts.length > 500)
      fail('fints_protocol_error', 'account_list_invalid');
    const counts = new Map<string, number>();
    for (const a of accounts)
      counts.set(a.accountNumber, (counts.get(a.accountNumber) || 0) + 1);
    return accounts.map((a) => {
      if (!a.accountNumber || a.bank?.bankId !== this.config.bankId)
        fail('fints_protocol_error', 'account_identity_invalid');
      const transactions = a.allowedTransactions || [];
      const support = (id: string) =>
        counts.get(a.accountNumber) === 1 &&
        transactions.some((t) => t.transId === id) &&
        this.config.isTransactionSupported(id) &&
        !!this.config.getMaxSupportedTransactionVersion(id);
      return {
        account_key: accountKey(
          this.config.bankId,
          a.accountNumber,
          a.subAccountId || '',
        ),
        account_number: a.accountNumber,
        sub_account: a.subAccountId || '',
        iban: a.iban || '',
        bic: a.bic || '',
        name: bounded(a.product || a.accountNumber, 200),
        holder: bounded([a.holder1, a.holder2].filter(Boolean).join(' '), 200),
        currency: a.currency,
        can_sync:
          a.currency === 'EUR' && (support('HKCAZ') || support('HKKAZ')),
        can_balance: support('HKSAL'),
      };
    });
  }
  private metadata(): Pick<
    FintsStep,
    'banking_information' | 'selected_tan_method_id' | 'selected_tan_media_name'
  > {
    // Deliberately refresh BPD/UPD on every authenticated operation. A cached
    // endpoint, messages, challenge or arbitrary nested configuration is not data.
    return {
      banking_information: {
        systemId: this.config.bankingInformation.systemId,
      },
      selected_tan_method_id: this.config.tanMethodId,
      selected_tan_media_name: this.config.tanMediaName,
    };
  }
  private async accept(response: Response): Promise<FintsStep> {
    return diagnoseAsync('accept_response', () =>
      this.acceptResponse(response),
    );
  }
  private async acceptResponse(response: Response): Promise<FintsStep> {
    if (!response.success || response.bankAnswers.some((a) => a.code >= 9000))
      fail('fints_bank_rejected');
    if (response.requiresTan) return this.challenge(response);
    this.pending = undefined;
    this.challengeKey = undefined;
    if (this.phase === 'synchronize') {
      const methods = this.config.availableTanMethods;
      if (methods.length > 100)
        fail('fints_protocol_error', 'tan_methods_limit');
      if (!this.config.selectedTanMethod) {
        if (
          this.savedMethod &&
          methods.some((m) => m.id === this.savedMethod)
        ) {
          const saved = diagnose('select_tan_method', () =>
            this.config.selectTanMethod(this.savedMethod!),
          );
          this.savedMethod = undefined;
          if (this.savedMedia && saved.activeTanMedia.includes(this.savedMedia))
            diagnose('select_tan_media', () =>
              this.config.selectTanMedia(this.savedMedia!),
            );
          return this.afterSelection();
        }
        if (!methods.length)
          fail('fints_protocol_error', 'tan_methods_missing');
        return {
          state: 'select_tan_method',
          tan_methods: methods.map((m) => ({
            id: m.id,
            name: bounded(m.name, 100),
            decoupled: m.isDecoupled,
          })),
        };
      }
      const method = this.config.selectedTanMethod;
      if (this.savedMedia && method.activeTanMedia.includes(this.savedMedia)) {
        diagnose('select_tan_media', () =>
          this.config.selectTanMedia(this.savedMedia!),
        );
        this.savedMedia = undefined;
      }
      if (
        Number(method.tanMediaRequirement) > 0 &&
        method.activeTanMedia.length &&
        !this.config.tanMediaName
      )
        return {
          state: 'select_tan_media',
          tan_media: [...method.activeTanMedia],
        };
      if (Number(method.tanMediaRequirement) === 2 && !this.config.tanMediaName)
        fail('fints_tan_media_unavailable');
      this.accounts = diagnose('discover_accounts', () => this.discover());
      if (this.action === 'connect')
        return {
          state: 'accounts_available',
          accounts: this.accounts,
          ...this.metadata(),
        };
      this.selected = this.requested.map((request) => {
        const account = this.accounts.find(
          (a) => a.account_key === request.account_key,
        );
        if (
          !account?.can_sync ||
          account.iban !== request.iban ||
          account.account_number !== request.account_number ||
          account.sub_account !== request.sub_account
        )
          fail('fints_account_unavailable');
        return account;
      });
      return this.nextAccount();
    }
    const account = this.selected[this.accountIndex];
    if (!account) fail('fints_protocol_error');
    if (this.phase === 'balance') {
      if (
        !response.exactBalance ||
        response.exactBalance.currency !== account.currency
      )
        fail('fints_protocol_error');
      this.balances.push({
        ...response.exactBalance,
        account_key: account.account_key,
      });
      this.phase = 'statements';
      return this.accept(
        await this.engine.statements(
          account.account_number,
          this.from,
          this.to,
        ),
      );
    }
    if (!response.rawStatements) fail('fints_protocol_error');
    const accountSources = response.rawStatements.map((raw, index) => {
      const source: FintsSource = {
        account_key: account.account_key,
        source_key: createHash('sha256')
          .update(account.account_key)
          .update(String(this.sources.length + index))
          .update(raw.bytes)
          .digest('hex'),
        ...raw,
      };
      return source;
    });
    const rows = [
      ...parseCamtBatch(
        accountSources.filter((source) => source.format === 'camt'),
        account,
      ),
      ...accountSources
        .filter((source) => source.format === 'mt940')
        .flatMap((source) => parseMt940(source, account)),
    ];
    this.sources.push(...accountSources);
    this.transactions.push(...rows);
    if (this.transactions.length > 100_000 || this.sources.length > 1000)
      fail('fints_limit_exceeded');
    this.accountIndex++;
    return this.nextAccount();
  }
  private async nextAccount(): Promise<FintsStep> {
    const account = this.selected[this.accountIndex];
    if (!account)
      return {
        state: 'preview_ready',
        accounts: this.selected,
        balances: this.balances,
        sources: this.sources,
        transactions: this.transactions,
        ...this.metadata(),
      };
    if (account.can_balance) {
      this.phase = 'balance';
      return this.accept(await this.engine.balance(account.account_number));
    }
    this.phase = 'statements';
    return this.accept(
      await this.engine.statements(account.account_number, this.from, this.to),
    );
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.signal?.removeEventListener('abort', this.onAbort);
    this.pending = undefined;
    this.state = undefined;
    this.submittedTan = undefined;
    this.challengeKey = undefined;
    this.savedMedia = undefined;
    this.savedMethod = undefined;
    this.requested = [];
    this.selected = [];
    this.accounts = [];
    this.balances = [];
    this.sources = [];
    this.transactions = [];
    try {
      await this.engine.close();
    } catch {
      /* Best effort only; never expose bank text. */
    }
  }
}

export async function createFintsSession(
  options: FintsSessionOptions,
): Promise<FintsSession> {
  if (
    !/^\d{8}$/.test(options.bank_id) ||
    !options.user_id ||
    options.user_id.length > 99 ||
    !options.pin ||
    options.pin.length > 99 ||
    !/^[A-Za-z0-9]{1,25}$/.test(options.product_id) ||
    !options.product_version ||
    options.product_version.length > 5 ||
    options.signal?.aborted
  )
    fail('fints_invalid_input');
  const url = await validateBankEndpoint(options.bank_url);
  let lib: Library;
  try {
    lib = await loadLibrary();
  } catch {
    return fail('fints_dependency_error');
  }
  const config = lib.FinTSConfig.forFirstTimeUse(
    options.product_id,
    options.product_version,
    url,
    options.bank_id,
    options.user_id,
    options.pin,
  );
  const systemId = options.banking_information?.systemId;
  if (typeof systemId === 'string' && /^[A-Za-z0-9 ._-]{1,35}$/.test(systemId))
    config.bankingInformation.systemId = systemId;
  Object.defineProperties(config, {
    bankingUrl: { value: url, configurable: false },
    bankId: { value: options.bank_id, configurable: false },
    countryCode: { value: 280, configurable: false },
    debugEnabled: { value: false, configurable: false },
  });
  const transport = createSecureTransport(url, options.signal);
  return new Session(
    new FintsEngine(lib, config, transport),
    config,
    options.tan_method_id,
    options.tan_media_name,
    options.signal,
  );
}
