import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type { AuthContext } from '../auth/auth.types';
import { InvoicesService } from '../invoices/invoices.service';
import type { FintsAccount, FintsSession, FintsStep } from './fints/types';
import { parseStatementFile } from './statement-file';
import { BankingStore } from './banking.store';
import { bankingErrorCode } from './banking.diagnostics';
import { fintsDiagnostic } from './fints/errors';
import {
  CredentialsUnavailable,
  credentialKey,
  openCredentials,
  sealCredentials,
  type BankCredentials,
} from './banking.credentials';
import { BANK_PROVIDERS, type BankProvider } from './banking.providers';
import {
  bankingInformation,
  type BankingAccess,
  type LinkRow,
  type Operation,
  type OperationState,
} from './banking.types';
import {
  commitInput,
  fail,
  fields,
  mappingInput,
  pagination,
  productVersion,
  publicAccount,
  startInput,
  text,
  uuid,
  values,
} from './banking.validation';

const TTL = 10 * 60 * 1000;
const berlin = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' });
/** Bank days are German days. */
export const berlinDay = (at: Date) => berlin.format(at);
type DiagnosticStage =
  | OperationState
  | 'create_client'
  | 'authorize'
  | 'connect'
  | 'sync'
  | 'apply_result'
  | 'store_preview'
  | 'take_over'
  | 'map_accounts'
  | 'record_failure'
  | 'dispatch_cleanup';
const terminal = new Set<OperationState>([
  'completed',
  'failed',
  'expired',
  'cancelled',
  'preview_ready',
]);
/** One bank's part of a collective fetch. */
export interface BankFetch {
  connection_id: string;
  link_ids: string[];
  from: string;
  to: string;
  preview: boolean;
  /** Accounts whose movements are complete once this fetch is stored. */
  complete: string[];
}
/** Read-only state of a running or finished fetch. Never contains secrets. */
export interface FetchResult {
  readonly view: Operation;
  /** Per bank account, known as soon as the fetch is finished. */
  readonly counts?: Map<string, { new: number; duplicate: number }>;
}
interface Dialog {
  view: Operation;
  counts?: Map<string, { new: number; duplicate: number }>;
  fetch?: BankFetch;
  provider: BankProvider;
  stage: DiagnosticStage;
  tenant: string;
  /** `session:<id>`; only the starting session may continue connecting. */
  principal: string;
  access: BankingAccess;
  client?: FintsSession;
  abort: AbortController;
  timer?: NodeJS.Timeout;
  poll?: NodeJS.Timeout;
  cleanup?: NodeJS.Timeout;
  busy: boolean;
  polls: number;
  links: LinkRow[];
  method?: number;
  media?: string;
  bankingInformation?: { systemId: string };
  secrets: Set<string>;
}

@Injectable()
export class BankingService implements OnModuleDestroy {
  private readonly logger = new Logger(BankingService.name);
  private readonly operations = new Map<string, Dialog>();
  private readonly active = new Map<string, string>();
  private readonly mutating = new Set<string>();
  private readonly version = productVersion();
  constructor(
    private readonly store: BankingStore,
    private readonly config: ConfigService,
    @Inject(BANK_PROVIDERS) private readonly providers: BankProvider[],
    private readonly invoices: InvoicesService,
  ) {}

  private diagnostic(
    d: Dialog,
    event:
      | 'banking.operation_step'
      | 'banking.operation_finished'
      | 'banking.operation_failed'
      | 'banking.persistence_failed',
    error?: unknown,
  ) {
    // Only server-created correlation ID and internal enums. Never spread a
    // dialog, DTO, exception, request or adapter response into the logger.
    const entry = {
      event,
      operation_id: d.view.id,
      action: d.view.action,
      stage: d.stage,
      state: d.view.state,
    };
    if (
      event === 'banking.operation_failed' ||
      event === 'banking.persistence_failed'
    )
      this.logger.warn({
        ...entry,
        error_code: bankingErrorCode(error),
        ...fintsDiagnostic(error),
      });
    else this.logger.log(entry);
  }
  private stage(d: Dialog, stage: DiagnosticStage) {
    d.stage = stage;
    this.diagnostic(d, 'banking.operation_step');
  }
  /** Applies to every bank: dialogs live in one process, access values are
   * stored encrypted only. */
  private reason(): string | null {
    if (this.config.get<string>('FINTS_API_REPLICAS', '1') !== '1')
      return 'fints_single_process_required';
    const key = this.credentialKey();
    return key.ok ? null : key.reason;
  }
  private provider(bankId: string): BankProvider {
    const provider = this.providers.find((p) => p.serves(bankId));
    if (!provider) return fail('invalid_bank', 409);
    return provider;
  }
  private named<T extends { bank_id: string }>(connection: T) {
    return { ...connection, bank: this.provider(connection.bank_id).id };
  }
  private credentialKey() {
    return credentialKey(this.config.get<string>('FINTS_CREDENTIALS_KEY'));
  }
  private principal(auth: AuthContext) {
    return auth.via === 'token'
      ? 'token:' + auth.tokenId
      : 'session:' + auth.sessionId;
  }
  private configured(provider: BankProvider) {
    const reason = this.reason() ?? provider.unavailable();
    if (reason)
      fail(
        reason,
        503,
        'Dieser Bankzugang ist auf dieser Instanz nicht eingerichtet.',
      );
  }
  async status(auth: AuthContext) {
    const canManage = await this.store.authorize(
      auth,
      false,
      undefined,
      'agent',
    );
    const key = this.credentialKey();
    const banks = this.providers.map((provider) => {
      const reason = this.reason() ?? provider.unavailable();
      return {
        id: provider.id,
        name: provider.name,
        description: provider.description,
        available: !reason,
        reason,
        address: provider.address,
        credentials: provider.credentials,
      };
    });
    const configured = banks.some((bank) => bank.available);
    return {
      configured,
      can_manage: canManage,
      reason: configured ? null : banks[0].reason,
      product_version: this.version,
      credential_storage: {
        available: key.ok,
        reason: key.ok ? null : key.reason,
      },
      banks,
    };
  }
  async connections(auth: AuthContext, query: Record<string, unknown>) {
    await this.store.authorize(auth, true, undefined, 'agent');
    const p = pagination(query);
    const { items, total } = await this.store.listConnections(
      auth,
      p.limit,
      p.offset,
    );
    return { items: items.map((c) => this.named(c)), total };
  }
  async connection(auth: AuthContext, id: string) {
    await this.store.authorize(auth);
    uuid(id);
    return this.named(await this.store.connectionDto(auth, id));
  }
  /** Address and access in one step: `bank`, `name` and the provider's fields. */
  async create(auth: AuthContext, input: unknown) {
    await this.store.authorize(auth);
    const { bank = 'fints', ...body } = (input ?? {}) as { bank?: unknown };
    const provider = this.providers.find((p) => p.id === bank);
    if (!provider) return fail('invalid_bank');
    this.configured(provider);
    const names = (list: { name: string }[]) => list.map((f) => f.name);
    const address = names(provider.address);
    const given = values(body, [
      'name',
      ...address,
      ...names(provider.credentials),
    ]);
    text(given.name);
    const pick = (list: string[]) =>
      Object.fromEntries(list.map((name) => [name, given[name]]));
    const target = await provider.locate(pick(address));
    const credentials = pick(names(provider.credentials));
    return this.named(
      await this.store.create(
        auth,
        { name: given.name, ...target },
        (id) => this.seal(auth, id, credentials),
        given.user_id,
        (id) => this.idle(auth, id),
      ),
    );
  }
  private seal(auth: AuthContext, id: string, credentials: BankCredentials) {
    const key = this.credentialKey();
    if (!key.ok)
      return fail(
        key.reason,
        503,
        'Auf diesem Server ist kein Schlüssel für Bankzugangsdaten eingerichtet.',
      );
    return sealCredentials(key, auth.tenantId, id, credentials);
  }
  private key(auth: AuthContext, id: string) {
    return auth.tenantId + ':' + id;
  }
  private idle(auth: AuthContext, id: string) {
    if (this.active.has(this.key(auth, id)))
      fail(
        'operation_active',
        409,
        'Für diese Verbindung läuft bereits ein Vorgang.',
      );
  }
  private async mutation<T>(
    auth: AuthContext,
    id: string,
    fn: () => Promise<T>,
  ) {
    const key = this.key(auth, id);
    if (this.mutating.has(key)) fail('connection_busy', 409);
    this.mutating.add(key);
    try {
      return await fn();
    } finally {
      this.mutating.delete(key);
    }
  }
  async patch(auth: AuthContext, id: string, input: unknown) {
    await this.store.authorize(auth);
    uuid(id);
    fields(input, ['name', 'reset_tan']);
    if (input.name !== undefined) text(input.name);
    if (input.reset_tan !== undefined && typeof input.reset_tan !== 'boolean')
      fail('invalid_fields');
    const update = input as { name?: string; reset_tan?: boolean };
    return this.named(
      await this.mutation(auth, id, () =>
        this.store.patch(auth, id, update, () => this.idle(auth, id)),
      ),
    );
  }
  async disconnect(auth: AuthContext, id: string) {
    await this.store.authorize(auth);
    uuid(id);
    return this.mutation(auth, id, () =>
      this.store.disconnect(auth, id, () => {
        const operation = this.active.get(this.key(auth, id));
        const d = operation ? this.operations.get(operation) : undefined;
        if (d) this.finish(d, 'cancelled');
        else this.active.delete(this.key(auth, id));
      }),
    );
  }
  /** Write-only: Web session of the owner, never an API token. */
  async putCredentials(auth: AuthContext, id: string, input: unknown) {
    await this.store.authorize(auth);
    uuid(id);
    const { bank_id } = await this.store.connection(auth, id);
    const credentials = values(
      input,
      this.provider(bank_id).credentials.map((f) => f.name),
    );
    return this.named(
      await this.mutation(auth, id, () =>
        this.store.storeCredentials(
          auth,
          id,
          () => this.seal(auth, id, credentials),
          () => this.idle(auth, id),
        ),
      ),
    );
  }
  async deleteCredentials(auth: AuthContext, id: string) {
    await this.store.authorize(auth);
    uuid(id);
    return this.named(
      await this.mutation(auth, id, () =>
        this.store.deleteCredentials(auth, id, () => this.idle(auth, id)),
      ),
    );
  }
  /** Decrypts inside the API process only; the values go to the bank dialog. */
  private async storedCredentials(auth: AuthContext, id: string) {
    const stored = await this.store.sealedCredentials(auth, id);
    if (!stored)
      return fail(
        'credentials_missing',
        409,
        'Für diesen Bankzugang sind keine Zugangsdaten hinterlegt. Der Inhaber trägt sie in der Web-App unter Einstellungen, Bankzugänge ein.',
      );
    try {
      return openCredentials(this.credentialKey(), auth.tenantId, id, stored);
    } catch (error) {
      if (!(error instanceof CredentialsUnavailable)) throw error;
      if (error.code === 'fints_credentials_key_missing')
        fail(
          error.code,
          503,
          'Auf diesem Server ist kein Schlüssel für Bankzugangsdaten eingerichtet.',
        );
      fail(
        error.code,
        409,
        'Die hinterlegten Bankzugangsdaten lassen sich nicht mehr lesen. Bitte in den Einstellungen unter Bankzugänge neu eintragen.',
      );
    }
  }
  private assertActive(d: Dialog) {
    if (
      Date.now() >= Date.parse(d.view.expires_at) ||
      d.view.state === 'expired'
    )
      fail(
        'operation_expired',
        410,
        'Der Bankvorgang ist abgelaufen. Bitte neu starten.',
      );
    if (d.abort.signal.aborted || terminal.has(d.view.state))
      fail('operation_inactive', 409);
  }
  private dispose(d: Dialog) {
    d.abort.abort();
    const client = d.client;
    d.client = undefined;
    d.secrets.clear();
    d.links = [];
    d.media = undefined;
    d.method = undefined;
    d.bankingInformation = undefined;
    if (d.poll) clearTimeout(d.poll);
    // close is best effort and only called by active actions/lifecycle timers, never GET.
    if (client)
      void Promise.resolve()
        .then(() => client.close())
        .catch(() => undefined);
  }
  private finish(d: Dialog, state: OperationState) {
    const wasTerminal = terminal.has(d.view.state);
    d.view = {
      id: d.view.id,
      connection_id: d.view.connection_id,
      action: d.view.action,
      state,
      expires_at: d.view.expires_at,
      ...(d.view.import_id ? { import_id: d.view.import_id } : {}),
    };
    if (!wasTerminal) this.diagnostic(d, 'banking.operation_finished');
    if (d.timer) clearTimeout(d.timer);
    this.dispose(d);
    const key = d.tenant + ':' + d.view.connection_id;
    if (this.active.get(key) === d.view.id) this.active.delete(key);
    if (!d.cleanup) {
      d.cleanup = setTimeout(() => this.operations.delete(d.view.id), TTL);
      d.cleanup.unref();
    }
  }
  private dto(d: Dialog): Operation {
    return structuredClone(d.view);
  }
  private dispatch(
    auth: AuthContext,
    d: Dialog,
    stage: DiagnosticStage,
    action: () => Promise<void>,
  ) {
    d.busy = true;
    d.view = {
      id: d.view.id,
      connection_id: d.view.connection_id,
      action: d.view.action,
      state: 'running',
      expires_at: d.view.expires_at,
    };
    const accepted = this.dto(d);
    this.stage(d, stage);
    // In-process only. The request's tenant context follows the promise; GET
    // never resumes it. Snapshot running before even an immediate bank result.
    void (async () => {
      try {
        this.assertActive(d);
        await action();
      } catch (error) {
        await this.failed(auth, d, error);
      } finally {
        d.busy = false;
      }
    })().catch((error: unknown) => {
      // No raw adapter/storage error may escape into an unhandled rejection.
      this.stage(d, 'dispatch_cleanup');
      this.diagnostic(d, 'banking.operation_failed', error);
      if (!terminal.has(d.view.state)) this.finish(d, 'failed');
    });
    return accepted;
  }
  private async owned(
    auth: AuthContext,
    id: string,
    access: BankingAccess = 'agent',
  ) {
    await this.store.authorize(auth, true, undefined, access);
    uuid(id);
    const d = this.operations.get(id);
    if (!d)
      fail(
        'operation_expired',
        410,
        'Der Bankvorgang ist nicht mehr verfügbar.',
      );
    if (
      d.tenant !== auth.tenantId ||
      // A fetch belongs to the company: every owner may give the approval.
      (!d.fetch && d.principal !== this.principal(auth))
    )
      fail('not_found', 404);
    return d;
  }
  async getOperation(auth: AuthContext, id: string) {
    const d = await this.owned(auth, id);
    // The expiry timer releases secrets. GET is a pure view and has no bank effects.
    if (
      Date.now() >= Date.parse(d.view.expires_at) &&
      !terminal.has(d.view.state)
    )
      return {
        ...this.dto(d),
        state: 'expired' as const,
        tan_methods: undefined,
        tan_media: undefined,
        challenge: undefined,
        accounts: undefined,
      };
    return this.dto(d);
  }
  /** Asks the bank for its accounts. Web session of the owner only. */
  async start(auth: AuthContext, id: string, input: unknown) {
    await this.store.authorize(auth);
    uuid(id);
    startInput(input);
    return this.dto(await this.open(auth, id));
  }
  /** One bank of the collective fetch. Stored access, no request in between. */
  async fetch(auth: AuthContext, fetch: BankFetch): Promise<FetchResult> {
    await this.store.authorize(auth, true, undefined, 'agent');
    return this.open(auth, fetch.connection_id, fetch);
  }
  private async open(auth: AuthContext, id: string, fetch?: BankFetch) {
    if (this.operations.size >= 1000) fail('banking_capacity_reached', 409);
    const key = this.key(auth, id);
    if (this.mutating.has(key)) fail('connection_busy', 409);
    this.idle(auth, id);
    // Reserve before the first await: a second POST cannot race the lookup.
    const operationId = randomUUID();
    this.active.set(key, operationId);
    try {
      const c = await this.store.connection(auth, id);
      const provider = this.provider(c.bank_id);
      this.configured(provider);
      if (c.status === 'disconnected')
        fail(
          'connection_reauthentication_required',
          409,
          'Dieser Bankzugang ist getrennt. Bitte die Bank neu verbinden.',
        );
      const credentials = await this.storedCredentials(auth, id);
      if (provider.credentials.some((f) => !credentials[f.name]))
        fail('fints_credentials_unreadable', 409);
      const links = await this.store.links(auth, id);
      const selected = (fetch?.link_ids ?? []).map((link) => {
        const l = links.find((l) => l.id === link);
        if (!l) return fail('account_mapping_changed', 409);
        return l;
      });
      const ibans = await this.store.knownIbans(auth);
      if (this.active.get(key) !== operationId)
        fail('operation_cancelled', 409);
      const d: Dialog = {
        stage: 'create_client',
        view: {
          id: operationId,
          connection_id: id,
          action: fetch ? 'sync' : 'connect',
          state: 'running',
          expires_at: new Date(Date.now() + TTL).toISOString(),
        },
        fetch,
        provider,
        tenant: auth.tenantId,
        principal: this.principal(auth),
        access: fetch ? 'agent' : 'session',
        abort: new AbortController(),
        busy: true,
        polls: 0,
        links: selected,
        secrets: new Set(Object.values(credentials)),
        method: c.selected_tan_method_id ?? undefined,
        media: c.selected_tan_media_name ?? undefined,
        bankingInformation: bankingInformation(c.banking_info),
      };
      this.operations.set(operationId, d);
      d.timer = setTimeout(() => this.finish(d, 'expired'), TTL);
      d.timer.unref();
      this.dispatch(auth, d, 'create_client', async () => {
        const client = await provider.open({
          connection: c,
          credentials,
          ibans,
          banking_information: d.bankingInformation,
          tan_method_id: d.method,
          tan_media_name: d.media,
          signal: d.abort.signal,
        });
        if (d.abort.signal.aborted) {
          void client.close().catch(() => undefined);
          return;
        }
        d.client = client;
        this.assertActive(d);
        // Client creation can involve DNS/import work. Recheck revocation before
        // sending the access, as well as again before applying the bank result.
        this.stage(d, 'authorize');
        await this.store.authorize(auth, true, undefined, d.access);
        this.assertActive(d);
        this.stage(d, d.view.action);
        const step = await (fetch
          ? client.sync(selected.map(publicAccount), fetch.from, fetch.to)
          : client.connect());
        await this.apply(auth, d, step);
      });
      return d;
    } catch (error) {
      if (this.active.get(key) === operationId) this.active.delete(key);
      throw error;
    }
  }
  private async failed(auth: AuthContext, d: Dialog, error: unknown) {
    if (d.view.state === 'cancelled' || d.view.state === 'expired') return;
    this.diagnostic(d, 'banking.operation_failed', error);
    if (Date.now() >= Date.parse(d.view.expires_at)) {
      this.finish(d, 'expired');
      return;
    }
    // Drop bank access immediately, but publish the terminal DTO only when its
    // optional failure history is settled. Pollers must not see a partial result.
    this.dispose(d);
    let failure = {
      code: 'bank_action_failed',
      message:
        'Der Bankvorgang wurde abgebrochen. Es wurden keine unvollständigen Umsätze übernommen. Bitte Angaben und Freigabe prüfen.',
    };
    const raw = error instanceof HttpException ? error.getResponse() : error;
    const code =
      raw && typeof raw === 'object'
        ? 'error' in raw
          ? raw.error
          : 'code' in raw
            ? raw.code
            : undefined
        : undefined;
    const messages: Record<string, string> = {
      ...d.provider.messages,
      bank_source_validator_unavailable:
        'Die Prüfung der Bankoriginale ist auf dieser Instanz nicht verfügbar.',
      bank_source_invalid:
        'Die Bankoriginale sind unvollständig oder haben ein nicht unterstütztes Format.',
      bank_source_storage_failed:
        'Das Bankoriginal konnte nicht sicher archiviert werden. Es wurden keine Umsätze übernommen.',
      approval_poll_limit:
        'Die Freigabe kam nicht rechtzeitig. Rufe die Umsätze noch einmal ab.',
      session_expired: 'Die Web-Sitzung ist abgelaufen. Bitte erneut anmelden.',
      token_invalid: 'Der API-Token ist nicht mehr gültig.',
    };
    if (typeof code === 'string' && Object.hasOwn(messages, code))
      failure = { code, message: messages[code] };
    if (d.fetch) {
      try {
        await this.store.recordFailure(
          auth,
          d.view.connection_id,
          d.fetch.from,
          d.fetch.to,
          d.access,
        );
      } catch (historyError) {
        this.stage(d, 'record_failure');
        this.diagnostic(d, 'banking.persistence_failed', historyError);
        /* Preserve only the safe failure if session/storage is unavailable. */
      }
    }
    if (terminal.has(d.view.state)) return;
    if (Date.now() >= Date.parse(d.view.expires_at)) {
      this.finish(d, 'expired');
      return;
    }
    this.finish(d, 'failed');
    d.view.error = failure;
  }
  private safeText(d: Dialog, value: string, max = 5000) {
    let text = value
      // Bank challenges are plain text; strip non-text control bytes.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .slice(0, max);
    for (const secret of d.secrets)
      if (secret) text = text.replaceAll(secret, '[entfernt]');
    return text;
  }
  private async apply(auth: AuthContext, d: Dialog, step: FintsStep) {
    this.stage(d, 'authorize');
    this.assertActive(d);
    await this.store.authorize(auth, true, undefined, d.access);
    this.assertActive(d);
    this.stage(d, 'apply_result');
    if (step.selected_tan_method_id !== undefined)
      d.method = step.selected_tan_method_id;
    if (step.selected_tan_media_name !== undefined)
      d.media = step.selected_tan_media_name;
    if (step.banking_information !== undefined)
      d.bankingInformation = bankingInformation(step.banking_information);
    const base = {
      id: d.view.id,
      connection_id: d.view.connection_id,
      action: d.view.action,
      expires_at: d.view.expires_at,
    };
    switch (step.state) {
      case 'select_tan_method':
        if (
          !step.tan_methods?.length ||
          step.tan_methods.length > 100 ||
          step.tan_methods.some((m) => !Number.isInteger(m.id))
        )
          fail('bank_result_invalid', 409);
        d.view = {
          ...base,
          state: step.state,
          tan_methods: step.tan_methods.map((m) => ({
            id: m.id,
            name: this.safeText(d, m.name, 200),
            decoupled: m.decoupled,
          })),
        };
        break;
      case 'select_tan_media':
        if (!step.tan_media?.length || step.tan_media.length > 100)
          fail('bank_result_invalid', 409);
        d.view = {
          ...base,
          state: step.state,
          tan_media: step.tan_media.map((m) => this.safeText(d, m, 200)),
        };
        break;
      case 'tan_required':
      case 'approval_pending': {
        if (
          !step.challenge ||
          step.challenge.decoupled !== (step.state === 'approval_pending')
        )
          fail('bank_challenge_invalid', 409);
        const delay =
          step.state === 'approval_pending'
            ? Math.max(1000, step.challenge.retry_after_ms)
            : 0;
        if (!Number.isFinite(delay) || delay > 120000)
          fail('bank_challenge_invalid', 409);
        d.view = {
          ...base,
          state: step.state,
          challenge: {
            text: this.safeText(d, step.challenge.text),
            decoupled: step.challenge.decoupled,
            retry_after_ms: delay,
          },
        };
        if (step.state === 'approval_pending') this.watch(auth, d, delay);
        break;
      }
      case 'accounts_available':
        if (
          d.view.action !== 'connect' ||
          !step.accounts?.length ||
          step.accounts.length > 100 ||
          new Set(step.accounts.map((a) => a.account_key)).size !==
            step.accounts.length
        )
          fail('bank_result_invalid', 409);
        d.view = {
          ...base,
          state: step.state,
          accounts: step.accounts.map(publicAccount),
        };
        break;
      case 'preview_ready': {
        const { fetch } = d;
        if (!fetch) return fail('bank_result_invalid', 409);
        this.stage(d, 'store_preview');
        const importId = await this.store.preview(
          auth,
          d.view.connection_id,
          d.links,
          fetch.from,
          fetch.to,
          { ...step, banking_information: d.bankingInformation },
          () => this.assertActive(d),
          {
            links: fetch.complete,
            until:
              fetch.to >= berlinDay(new Date())
                ? new Date()
                : new Date(fetch.to + 'T12:00Z'),
          },
        );
        // Stored now. From here the approval period no longer matters.
        if (d.timer) clearTimeout(d.timer);
        if (importId) {
          d.view.import_id = importId;
          if (!fetch.preview) {
            this.stage(d, 'take_over');
            await this.takeOver(auth, importId);
          }
          d.counts = await this.counts(auth, importId, fetch.preview);
          this.finish(d, 'preview_ready');
        } else {
          d.view = { ...base, state: 'running' };
          this.finish(d, 'completed');
          d.view.transaction_count = 0;
        }
        break;
      }
      default:
        fail('bank_result_invalid', 409);
    }
    if (!terminal.has(d.view.state))
      this.diagnostic(d, 'banking.operation_step');
  }
  /** Unmistakable movements go straight into the books. Everything else stays
   * open in this import until the owner decides. */
  private async takeOver(auth: AuthContext, importId: string) {
    const { version, items } = await this.store.importDetail(auth, importId);
    const transaction_ids = items
      .filter((item) => item.status === 'new')
      .map((item) => item.id);
    await this.store.commit(
      auth,
      importId,
      { version, transaction_ids },
      'agent',
      true,
    );
    await this.matchPayments(auth, importId);
  }
  private async counts(auth: AuthContext, importId: string, preview: boolean) {
    const counts = new Map<string, { new: number; duplicate: number }>();
    const { items } = await this.store.importDetail(auth, importId);
    for (const item of items) {
      const count = counts.get(item.bank_account_id) ?? {
        new: 0,
        duplicate: 0,
      };
      if (item.status === (preview ? 'new' : 'imported')) count.new++;
      if (item.status === 'duplicate') count.duplicate++;
      counts.set(item.bank_account_id, count);
    }
    return counts;
  }
  /** The server itself asks the bank whether the approval arrived, so a fetch
   * finishes even when nobody has the page open. */
  private watch(auth: AuthContext, d: Dialog, delay: number) {
    d.poll = setTimeout(() => {
      if (d.busy || d.view.state !== 'approval_pending') return;
      const { challenge } = d.view;
      this.dispatch(auth, d, 'approval_pending', async () => {
        if (++d.polls > 60) fail('approval_poll_limit', 409);
        await this.apply(auth, d, await d.client!.continue({}));
      });
      // Still the same question to the owner while the server looks again.
      d.view = { ...d.view, state: 'approval_pending', challenge };
    }, delay);
    d.poll.unref();
  }
  async continue(auth: AuthContext, id: string, input: unknown) {
    const d = await this.owned(auth, id);
    this.assertActive(d);
    fields(input, ['tan_method_id', 'tan_media_name', 'tan']);
    const keys = Object.keys(input);
    if (auth.via === 'token' && keys.includes('tan'))
      fail(
        'session_required',
        403,
        'Eine TAN wird nur in der Web-App eingegeben. API-Tokens warten auf die App-Freigabe.',
      );
    if (d.view.state === 'approval_pending' && !keys.length) return this.dto(d);
    if (d.busy) fail('operation_busy', 409);
    switch (d.view.state) {
      case 'select_tan_method':
        if (
          keys.length !== 1 ||
          keys[0] !== 'tan_method_id' ||
          !d.view.tan_methods?.some((m) => m.id === input.tan_method_id)
        )
          fail('invalid_tan_method');
        break;
      case 'select_tan_media':
        if (
          keys.length !== 1 ||
          keys[0] !== 'tan_media_name' ||
          !d.view.tan_media?.includes(input.tan_media_name as string)
        )
          fail('invalid_tan_media');
        break;
      case 'tan_required':
        if (keys.length !== 1 || keys[0] !== 'tan') fail('tan_required');
        text(input.tan, 128);
        break;
      default:
        fail('invalid_continuation', 409);
    }
    if (typeof input.tan === 'string') d.secrets.add(input.tan);
    if (typeof input.tan_method_id === 'number') d.method = input.tan_method_id;
    if (typeof input.tan_media_name === 'string')
      d.media = input.tan_media_name;
    // Validate against the stored choices before replacing the challenge view.
    return this.dispatch(auth, d, d.view.state, async () => {
      const step = await d.client!.continue(input);
      await this.apply(auth, d, step);
    });
  }
  async cancel(auth: AuthContext, id: string) {
    const d = await this.owned(auth, id);
    if (!terminal.has(d.view.state)) this.finish(d, 'cancelled');
    return this.dto(d);
  }
  async accounts(auth: AuthContext, id: string, input: unknown) {
    await this.store.authorize(auth);
    uuid(id);
    mappingInput(input);
    const d = await this.owned(auth, input.operation_id, 'session');
    this.assertActive(d);
    if (d.view.connection_id !== id) fail('not_found', 404);
    if (d.view.state !== 'accounts_available' || d.busy)
      fail('invalid_operation_state', 409);
    d.busy = true;
    try {
      this.stage(d, 'map_accounts');
      const result = await this.mutation(auth, id, () =>
        this.store.mapAccounts(
          auth,
          id,
          input,
          d.view.accounts as FintsAccount[],
          {
            method: d.method,
            media: d.media,
            banking_information: d.bankingInformation,
          },
          () => this.assertActive(d),
        ),
      );
      this.finish(d, 'completed');
      return this.named(result);
    } catch (error) {
      this.diagnostic(d, 'banking.persistence_failed', error);
      throw error;
    } finally {
      d.busy = false;
    }
  }
  async imports(auth: AuthContext, query: Record<string, unknown>) {
    await this.store.authorize(auth, true, undefined, 'agent');
    const p = pagination(query);
    return this.store.listImports(
      auth,
      p.limit,
      p.offset,
      query.archived === 'true',
    );
  }
  async import(auth: AuthContext, id: string) {
    await this.store.authorize(auth, true, undefined, 'agent');
    uuid(id);
    return this.store.importDetail(auth, id);
  }
  async removeImport(auth: AuthContext, id: string) {
    await this.store.authorize(auth);
    uuid(id);
    return this.store.removeImport(auth, id);
  }
  async discardImport(auth: AuthContext, id: string, input: unknown) {
    await this.store.authorize(auth);
    uuid(id);
    const body = (input ?? {}) as Record<string, unknown>;
    if (typeof body !== 'object' || Array.isArray(body))
      fail('invalid_fields', 422);
    const extra = Object.keys(body).filter((key) => key !== 'version');
    if (extra.length) fail('invalid_fields', 422);
    if (
      body.version !== undefined &&
      (typeof body.version !== 'number' ||
        !Number.isSafeInteger(body.version) ||
        body.version < 1)
    )
      fail('invalid_version', 422);
    return this.store.discardImport(auth, id, body.version);
  }
  async restoreBooking(auth: AuthContext, id: string) {
    await this.store.authorize(auth);
    uuid(id);
    return this.store.restoreBooking(auth, id);
  }
  /** `accountName` creates the bank account when the file's IBAN is new. */
  async statementFile(
    auth: AuthContext,
    bytes: Buffer | undefined,
    accountName?: unknown,
  ) {
    await this.store.authorize(auth, true, undefined, 'agent');
    if (
      accountName !== undefined &&
      (typeof accountName !== 'string' ||
        !accountName.trim() ||
        accountName.length > 200)
    )
      fail('invalid_account_name', 422);
    const file = parseStatementFile(bytes);
    if (!file.transactions.length)
      return { status: 'no_transactions', items: [] };
    const id = await this.store.previewFile(auth, file, accountName?.trim());
    if (!id) fail('bank_result_incomplete', 409);
    return this.store.importDetail(auth, id);
  }
  async commit(auth: AuthContext, id: string, input: unknown) {
    await this.store.authorize(auth, true, undefined, 'agent');
    uuid(id);
    commitInput(input);
    const detail = await this.store.commit(auth, id, input, 'agent');
    return { ...detail, ...(await this.matchPayments(auth, id)) };
  }
  /** Eindeutige Rechnungszahlungen nach dem Import über den bestehenden
   * Zahlungsvertrag zuordnen, für jede Bank gleich. Der Import ist bereits
   * festgeschrieben; ein Zuordnungsfehler darf ihn nicht als fehlgeschlagen
   * erscheinen lassen. */
  private async matchPayments(auth: AuthContext, id: string) {
    try {
      return {
        payment_matches: await this.invoices.applyImportedPaymentMatches(
          await this.store.importedBookingIds(auth, id),
          auth.email,
          auth,
        ),
      };
    } catch {
      return {
        payment_matches: [],
        payment_matches_error: 'payment_matching_failed' as const,
      };
    }
  }
  onModuleDestroy() {
    for (const d of this.operations.values()) {
      this.finish(d, 'cancelled');
      if (d.cleanup) clearTimeout(d.cleanup);
    }
    this.operations.clear();
  }
}
