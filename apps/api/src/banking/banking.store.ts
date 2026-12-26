import { HttpException, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { DocumentsService } from '../documents/documents.service';
import { validateBankSourceContent } from '../documents/bank-source';
import type { AuthContext } from '../auth/auth.types';
import { viaMeta } from '../auth/auth.service';
import type { SealedCredentials } from './banking.credentials';
import { currentTenant } from '../common/tenant';
import { writeAudit, type DbExecutor } from '../common/audit';
import {
  readWorkflowRemoval,
  readImportedBookingWithdrawal,
  withdrawImportedBooking,
  workflowRecordFilter,
} from '../common/workflow-removal';
import { TAX_MODEL_VERSION, taxRuleVersionFor } from '../common/tax-cases';
import { toEur, toMinor } from '../money';
import type { FintsAccount, FintsStep } from './fints/types';
import { FILE_BANK_URL, type StatementFile } from './statement-file';
import { bankingInformation } from './banking.types';
import type {
  BankingAccess,
  CommitInput,
  ConnectionInput,
  ConnectionRow,
  LinkRow,
  MappingInput,
  RunRow,
  SyncAccountRow,
  TransactionRow,
  BankingRecoveryAction,
  ImportItemStatus,
} from './banking.types';
import {
  accountIdentity,
  day,
  digest,
  fail,
  iso,
  reference,
  transactionFingerprint,
  validDate,
} from './banking.validation';

const connectionColumns = sql.raw(
  'id,name,bank_id,bank_url,user_id,banking_info,status,selected_tan_method_id,selected_tan_media_name,last_sync_at',
);

type DedupeRow = Pick<
  TransactionRow,
  'identity_key' | 'fingerprint' | 'bank_reference' | 'status' | 'booking_id'
> & { run_id: string; archived: boolean };

/** Source rows survive partial commits, disconnects and restore. A reference
 * once seen reused must never become a stable ID again in a smaller window. */
function dedupeKnowledge(history: DedupeRow[]) {
  const reused = new Set<string>();
  const fingerprints = new Map<string, string>();
  const runs = new Set<string>();
  for (const t of history) {
    const ref = t.bank_reference;
    // An announced movement keeps its reference when it settles.
    if (!ref || t.status === 'unsupported') continue;
    const runRef = digest([t.run_id, ref]);
    if (
      t.identity_key.startsWith('fallback:') ||
      runs.has(runRef) ||
      (fingerprints.has(ref) && fingerprints.get(ref) !== t.fingerprint)
    )
      reused.add(ref);
    runs.add(runRef);
    fingerprints.set(ref, t.fingerprint);
  }
  // Removed occurrences still reserve their identity and multiplicity. They
  // are not active duplicates and can only return through explicit restore.
  const retained = history.filter((t) => t.status === 'imported');
  const imported = retained.filter((t) => !t.archived);
  const removed = retained.filter((t) => t.archived);
  return { reused, retained, imported, removed };
}

function fallbackOrdinal(identity: string) {
  return identity.startsWith('fallback:')
    ? Number(identity.split(':').at(-1))
    : 0;
}

function dedupeIdentity(
  knowledge: ReturnType<typeof dedupeKnowledge>,
  fingerprint: string,
  ref: string | null,
  occurrence: number,
) {
  const reused = ref !== null && knowledge.reused.has(ref);
  if (ref && !reused) {
    const identity = 'ref:' + digest(ref);
    const match = knowledge.retained.find((t) => t.identity_key === identity);
    return {
      identity,
      reused,
      matched: match?.identity_key,
      duplicate: !!match && !match.archived,
      removed: match?.archived
        ? match
        : !match
          ? knowledge.removed.find((t) => t.fingerprint === fingerprint)
          : undefined,
    };
  }
  // Stable IDs imported before reuse was discovered consume an occurrence too.
  // Count imports, not their largest ordinal: a partial commit can leave holes.
  const retained = knowledge.retained.filter(
    (t) =>
      t.fingerprint === fingerprint &&
      (t.identity_key.startsWith('fallback:') ||
        (t.bank_reference !== null && knowledge.reused.has(t.bank_reference))),
  );
  retained.sort(
    (a, b) => fallbackOrdinal(a.identity_key) - fallbackOrdinal(b.identity_key),
  );
  const match = retained[occurrence - 1];
  const highest = retained.reduce(
    (n, t) => Math.max(n, fallbackOrdinal(t.identity_key)),
    retained.length,
  );
  const ordinal = match ? occurrence : highest + occurrence - retained.length;
  return {
    identity: `fallback:${fingerprint}:${ordinal}`,
    reused,
    matched: match?.identity_key,
    duplicate: !!match && !match.archived,
    removed: match?.archived
      ? match
      : !match
        ? knowledge.removed.find(
            (t) => t.fingerprint === fingerprint && !retained.includes(t),
          )
        : undefined,
  };
}

const movementKey = (account: string, date: string, amount: number) =>
  digest([account, date, amount]);

function recovery(bookingId: string): BankingRecoveryAction {
  return {
    action: 'restore_bank_transaction',
    method: 'POST',
    path: `/v1/banking/bookings/${bookingId}/restore`,
    booking_id: bookingId,
  };
}

@Injectable()
export class BankingStore {
  constructor(
    readonly database: DatabaseService,
    private readonly documents: DocumentsService,
  ) {}

  /**
   * Owner check against live PostgreSQL state. Web sessions are always
   * accepted; API tokens only where the caller explicitly passes `agent`
   * (fetch with stored credentials, approval, statement files, commit).
   * Connecting a bank and its credentials always require a session.
   */
  async authorize(
    auth: AuthContext | undefined,
    owner = true,
    tx: DbExecutor = this.database.db,
    access: BankingAccess = 'session',
  ) {
    const token = auth?.via === 'token';
    if (
      !auth ||
      !auth.userId ||
      (token
        ? access !== 'agent' || !auth.tokenId
        : auth.via !== 'session' || !auth.sessionId)
    )
      fail(
        'session_required',
        403,
        token
          ? 'Diese Bankaktion verlangt eine Web-Sitzung des Inhabers. API-Tokens dürfen nur Abrufe mit hinterlegten Zugangsdaten auslösen.'
          : 'Eine aktive Web-Sitzung ist erforderlich.',
      );
    if (currentTenant().tenantId !== auth.tenantId) fail('not_found', 404);
    if (owner && auth.role !== 'owner')
      fail('owner_only', 403, 'Nur Inhaber dürfen Bankzugänge verwalten.');
    const lock = tx === this.database.db ? sql`` : null;
    const result = token
      ? await tx.execute(sql`SELECT u.role FROM "user" u JOIN api_tokens t ON t.owner_user_id=u.id
      WHERE u.id=${auth.userId} AND u.tenant_id=${auth.tenantId} AND t.id=${auth.tokenId} AND t.tenant_id=${auth.tenantId}
      AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>clock_timestamp()) AND NOT u.disabled
      ${lock ?? sql`FOR SHARE OF u,t`}`)
      : await tx.execute(sql`SELECT u.role FROM "user" u JOIN session s ON s.user_id=u.id
      WHERE u.id=${auth.userId} AND u.tenant_id=${auth.tenantId} AND s.id=${auth.sessionId} AND NOT u.disabled
      AND s.expires_at>clock_timestamp() AND s.created_at>u.credentials_invalid_before
      ${lock ?? sql`FOR SHARE OF u,s`}`);
    const row = result.rows[0] as { role: string } | undefined;
    if (!row)
      fail(
        token ? 'token_invalid' : 'session_expired',
        401,
        token
          ? 'Der API-Token ist nicht mehr gültig.'
          : 'Die Sitzung ist nicht mehr gültig.',
      );
    if (owner && row.role !== 'owner') fail('owner_only', 403);
    return row.role === 'owner';
  }

  async atomic<T>(
    auth: AuthContext,
    fn: (tx: DbExecutor) => Promise<T>,
    access: BankingAccess = 'session',
  ) {
    return this.database.transaction(
      async (tx) => {
        await tx.execute(
          sql`SELECT journal_lock_tenant(${auth.tenantId}::uuid)`,
        );
        await this.authorize(auth, true, tx, access);
        return fn(tx);
      },
      { actor: auth.email },
    );
  }

  async connection(
    auth: AuthContext,
    id: string,
    tx: DbExecutor = this.database.db,
  ): Promise<ConnectionRow> {
    const result = await tx.execute(
      sql`SELECT ${connectionColumns} FROM bank_connections WHERE bank_url <> ${FILE_BANK_URL} AND tenant_id=${auth.tenantId} AND id=${id}`,
    );
    if (!result.rows[0]) fail('not_found', 404);
    return result.rows[0] as ConnectionRow;
  }
  async links(
    auth: AuthContext,
    id: string,
    tx: DbExecutor = this.database.db,
  ) {
    return (
      await tx.execute(
        sql`SELECT * FROM bank_account_links WHERE tenant_id=${auth.tenantId} AND connection_id=${id} AND active ORDER BY name,id`,
      )
    ).rows as LinkRow[];
  }
  async connectionDto(
    auth: AuthContext,
    id: string,
    tx: DbExecutor = this.database.db,
  ) {
    const c = await this.connection(auth, id, tx);
    const links = await this.links(auth, id, tx);
    const stored = (
      await tx.execute(
        sql`SELECT updated_at FROM bank_connection_credentials WHERE tenant_id=${auth.tenantId} AND connection_id=${id}`,
      )
    ).rows[0] as { updated_at: Date } | undefined;
    return {
      id: c.id,
      name: c.name,
      bank_id: c.bank_id,
      bank_url: c.bank_url,
      user_id_hint: c.user_id
        ? '••••' + (c.user_id.length > 4 ? c.user_id.slice(-2) : '')
        : '',
      status: c.status,
      selected_tan_method_id: c.selected_tan_method_id,
      selected_tan_media_name: c.selected_tan_media_name,
      last_sync_at: iso(c.last_sync_at),
      // Presence and time only. Login and PIN are write-only.
      credentials: {
        stored: !!stored,
        updated_at: stored ? iso(stored.updated_at) : null,
      },
      accounts: links.map((a) => ({
        id: a.id,
        bank_account_id: a.bank_account_id,
        account_key: a.account_key,
        name: a.name,
        iban: a.iban,
        currency: a.currency,
        can_sync: a.can_sync && a.currency === 'EUR',
        last_sync_at: iso(a.last_sync_at),
        balance_eur: a.balance_eur,
        balance_as_of: iso(a.balance_as_of),
      })),
    };
  }
  async listConnections(auth: AuthContext, limit: number, offset: number) {
    const rows = await this.database.db.execute(
      sql`SELECT id FROM bank_connections WHERE bank_url <> ${FILE_BANK_URL} AND tenant_id=${auth.tenantId} ORDER BY created_at DESC,id DESC LIMIT ${limit} OFFSET ${offset}`,
    );
    const count = await this.database.db.execute(
      sql`SELECT count(*)::int AS n FROM bank_connections WHERE bank_url <> ${FILE_BANK_URL} AND tenant_id=${auth.tenantId}`,
    );
    return {
      items: await Promise.all(
        (rows.rows as { id: string }[]).map((r) =>
          this.connectionDto(auth, r.id),
        ),
      ),
      total: Number((count.rows[0] as { n: number }).n),
    };
  }
  /**
   * A bank whose access was never stored keeps its accounts and history: it is
   * continued instead of added a second time.
   */
  async create(
    auth: AuthContext,
    input: ConnectionInput,
    seal: (id: string) => SealedCredentials,
    login: string | undefined,
    assertIdle: (id: string) => void,
  ) {
    const id = await this.atomic(auth, async (tx) => {
      const waiting = (
        await tx.execute(sql`SELECT c.id FROM bank_connections c WHERE c.tenant_id=${auth.tenantId}
          AND c.bank_id=${input.bank_id} AND c.bank_url=${input.bank_url} AND c.status<>'disconnected'
          AND (c.user_id IS NULL OR c.user_id=${login ?? null})
          AND NOT EXISTS(SELECT 1 FROM bank_connection_credentials k WHERE k.tenant_id=c.tenant_id AND k.connection_id=c.id)
          ORDER BY c.created_at LIMIT 1`)
      ).rows[0] as { id: string } | undefined;
      const id = waiting?.id ?? randomUUID();
      if (waiting) assertIdle(id);
      else {
        await tx.execute(
          sql`INSERT INTO bank_connections(id,tenant_id,name,bank_id,bank_url,status) VALUES(${id},${auth.tenantId},${input.name.trim()},${input.bank_id},${input.bank_url},'draft')`,
        );
        await writeAudit(tx, {
          actor: auth.email,
          action: 'banking.connection.create',
          entity: 'bank_connection',
          entityId: id,
          after: { status: 'draft' },
        });
      }
      await this.writeCredentials(tx, auth, id, seal(id));
      return id;
    });
    return this.connectionDto(auth, id);
  }
  async patch(
    auth: AuthContext,
    id: string,
    input: { name?: string; reset_tan?: boolean },
    assertIdle: () => void,
  ) {
    await this.atomic(auth, async (tx) => {
      await this.connection(auth, id, tx);
      assertIdle();
      await tx.execute(sql`UPDATE bank_connections SET name=COALESCE(${input.name?.trim() ?? null},name),
        selected_tan_method_id=CASE WHEN ${input.reset_tan === true} THEN NULL ELSE selected_tan_method_id END,
        selected_tan_media_name=CASE WHEN ${input.reset_tan === true} THEN NULL ELSE selected_tan_media_name END,
        banking_info=CASE WHEN ${input.reset_tan === true} THEN NULL ELSE banking_info END,updated_at=now() WHERE tenant_id=${auth.tenantId} AND id=${id}`);
      await writeAudit(tx, {
        actor: auth.email,
        action: 'banking.connection.update',
        entity: 'bank_connection',
        entityId: id,
        after: {
          renamed: input.name !== undefined,
          tan_reset: input.reset_tan === true,
        },
      });
    });
    return this.connectionDto(auth, id);
  }
  async disconnect(auth: AuthContext, id: string, cancel: () => void) {
    await this.atomic(auth, async (tx) => {
      await this.connection(auth, id, tx);
      cancel();
      await tx.execute(
        sql`DELETE FROM bank_connection_credentials WHERE tenant_id=${auth.tenantId} AND connection_id=${id}`,
      );
      await tx.execute(
        sql`UPDATE bank_account_links SET active=false,updated_at=now() WHERE tenant_id=${auth.tenantId} AND connection_id=${id} AND active`,
      );
      await tx.execute(
        sql`UPDATE bank_connections SET status='disconnected',user_id=NULL,banking_info=NULL,selected_tan_method_id=NULL,selected_tan_media_name=NULL,updated_at=now() WHERE tenant_id=${auth.tenantId} AND id=${id}`,
      );
      await writeAudit(tx, {
        actor: auth.email,
        action: 'banking.connection.disconnect',
        entity: 'bank_connection',
        entityId: id,
        after: { status: 'disconnected' },
      });
    });
    const c = await this.connection(auth, id);
    return { id: c.id, status: c.status as 'disconnected' };
  }

  /** Server-internal read for the bank dialog. Never returned by any route. */
  async sealedCredentials(
    auth: AuthContext,
    id: string,
  ): Promise<SealedCredentials | undefined> {
    const row = (
      await this.database.db.execute(
        sql`SELECT key_id,sealed FROM bank_connection_credentials WHERE tenant_id=${auth.tenantId} AND connection_id=${id}`,
      )
    ).rows[0] as { key_id: string; sealed: string } | undefined;
    return row ? { key_id: row.key_id, sealed: row.sealed } : undefined;
  }
  async storeCredentials(
    auth: AuthContext,
    id: string,
    seal: () => SealedCredentials,
    assertIdle: () => void,
  ) {
    await this.atomic(auth, async (tx) => {
      const c = await this.connection(auth, id, tx);
      if (c.status === 'disconnected')
        fail(
          'connection_disconnected',
          409,
          'Der Bankzugang ist getrennt. Lege einen neuen Bankzugang an.',
        );
      assertIdle();
      await this.writeCredentials(tx, auth, id, seal());
    });
    return this.connectionDto(auth, id);
  }
  private async writeCredentials(
    tx: DbExecutor,
    auth: AuthContext,
    id: string,
    sealed: SealedCredentials,
  ) {
    const replaced = await tx.execute(
      sql`SELECT 1 FROM bank_connection_credentials WHERE tenant_id=${auth.tenantId} AND connection_id=${id} FOR UPDATE`,
    );
    await tx.execute(sql`INSERT INTO bank_connection_credentials(connection_id,tenant_id,key_id,sealed,created_by)
      VALUES(${id},${auth.tenantId},${sealed.key_id},${sealed.sealed},${auth.userId!})
      ON CONFLICT (connection_id) DO UPDATE SET key_id=EXCLUDED.key_id,sealed=EXCLUDED.sealed,created_by=EXCLUDED.created_by,updated_at=now()`);
    // The encrypted copy replaces the plaintext login identifier.
    await tx.execute(
      sql`UPDATE bank_connections SET user_id=NULL,updated_at=now() WHERE tenant_id=${auth.tenantId} AND id=${id}`,
    );
    // Vivid accounts linked before the server kept a key were never marked.
    await tx.execute(
      sql`UPDATE bank_account_links l SET can_sync=true,updated_at=now() FROM bank_connections c WHERE c.tenant_id=l.tenant_id AND c.id=l.connection_id AND c.bank_id='vivid' AND l.tenant_id=${auth.tenantId} AND l.connection_id=${id} AND l.active AND NOT l.can_sync`,
    );
    await writeAudit(tx, {
      actor: auth.email,
      action: 'banking.credentials.store',
      entity: 'bank_connection',
      entityId: id,
      after: { stored: true, replaced: replaced.rows.length > 0 },
    });
  }
  async deleteCredentials(
    auth: AuthContext,
    id: string,
    assertIdle: () => void,
  ) {
    await this.atomic(auth, async (tx) => {
      await this.connection(auth, id, tx);
      assertIdle();
      const removed = await tx.execute(
        sql`DELETE FROM bank_connection_credentials WHERE tenant_id=${auth.tenantId} AND connection_id=${id} RETURNING connection_id`,
      );
      await writeAudit(tx, {
        actor: auth.email,
        action: 'banking.credentials.delete',
        entity: 'bank_connection',
        entityId: id,
        after: { stored: false, removed: removed.rows.length > 0 },
      });
    });
    return this.connectionDto(auth, id);
  }

  async mapAccounts(
    auth: AuthContext,
    id: string,
    input: MappingInput,
    available: FintsAccount[],
    selection: {
      method?: number;
      media?: string;
      banking_information?: unknown;
    },
    assertActive: () => void,
  ) {
    await this.atomic(auth, async (tx) => {
      const connection = await this.connection(auth, id, tx);
      assertActive();
      if (connection.status === 'disconnected')
        fail('connection_disconnected', 409);
      const assigned = new Set<string>();
      for (const selected of input.accounts) {
        const a = available.find((a) => a.account_key === selected.account_key);
        if (!a) fail('account_not_discovered', 422);
        const actual = accountIdentity(connection.bank_id, a);
        const prior = (
          await tx.execute(
            sql`SELECT l.*,c.bank_id FROM bank_account_links l JOIN bank_connections c ON c.tenant_id=l.tenant_id AND c.id=l.connection_id WHERE l.tenant_id=${auth.tenantId} AND c.bank_url <> ${FILE_BANK_URL}`,
          )
        ).rows as (LinkRow & { bank_id: string })[];
        // A statement file only proves the IBAN, so it counts by IBAN alone.
        const uploaded = (
          await tx.execute(
            sql`SELECT l.id,l.bank_account_id FROM bank_account_links l JOIN bank_connections c ON c.tenant_id=l.tenant_id AND c.id=l.connection_id WHERE l.tenant_id=${auth.tenantId} AND c.bank_url=${FILE_BANK_URL} AND l.active AND l.iban=${a.iban.replace(/\s/g, '').toUpperCase()}`,
          )
        ).rows as { id: string; bank_account_id: string }[];
        const identityMatches = prior.filter(
          (p) => accountIdentity(p.bank_id, p) === actual,
        );
        let bankId = selected.bank_account_id;
        if (!bankId && (identityMatches.length || uploaded.length))
          fail(
            'existing_bank_account_required',
            409,
            'Dieses Bankkonto ist bereits bekannt. Bitte den erhaltenen Kontenstamm zuordnen.',
          );
        if (bankId) {
          const existing = (
            await tx.execute(
              sql`SELECT id,name,iban,skr_account,is_cash FROM bank_accounts WHERE tenant_id=${auth.tenantId} AND id=${bankId} FOR UPDATE`,
            )
          ).rows[0] as
            | {
                id: string;
                name: string;
                iban: string;
                skr_account: string;
                is_cash: boolean;
              }
            | undefined;
          if (!existing) fail('not_found', 404);
          if (existing.is_cash) fail('cash_not_supported', 422);
          const known = prior.filter((p) => p.bank_account_id === bankId);
          if (
            known.some((p) => accountIdentity(p.bank_id, p) !== actual) ||
            identityMatches.some((p) => p.bank_account_id !== bankId) ||
            (existing.iban.replace(/\s/g, '').toUpperCase() &&
              existing.iban.replace(/\s/g, '').toUpperCase() !==
                a.iban.replace(/\s/g, '').toUpperCase())
          )
            fail('bank_account_identity_mismatch', 409);
          if (
            prior.some(
              (p) =>
                p.bank_account_id === bankId &&
                p.active &&
                (p.connection_id !== id || p.account_key !== a.account_key),
            )
          )
            fail('bank_account_already_linked', 409);
          if (!existing.iban && a.iban)
            await tx.execute(
              sql`UPDATE bank_accounts SET iban=${a.iban},bic=${a.bic},holder=${a.holder} WHERE tenant_id=${auth.tenantId} AND id=${bankId}`,
            );
          if (!existing.skr_account)
            await tx.execute(
              sql`UPDATE bank_accounts SET skr_account=${await this.bankLedger(tx, auth, existing.name)} WHERE tenant_id=${auth.tenantId} AND id=${bankId}`,
            );
        } else {
          bankId = randomUUID();
          if (
            selected.skr_account &&
            !(
              await tx.execute(
                sql`SELECT 1 FROM chart_of_accounts WHERE tenant_id=${auth.tenantId} AND number=${selected.skr_account} AND framework='04'`,
              )
            ).rows.length
          )
            fail('invalid_skr_account');
          const name =
            selected.name?.trim() || a.name || a.iban || a.account_number;
          const ledger =
            selected.skr_account || (await this.bankLedger(tx, auth, name));
          await tx.execute(
            sql`INSERT INTO bank_accounts(id,tenant_id,name,holder,iban,bic,bank_name,skr_account,is_cash) VALUES(${bankId},${auth.tenantId},${name},${a.holder},${a.iban},${a.bic},${connection.name},${ledger},false)`,
          );
        }
        if (assigned.has(bankId)) fail('bank_account_already_linked', 409);
        assigned.add(bankId);
        const same = prior.find(
          (p) =>
            p.active &&
            p.connection_id === id &&
            p.account_key === a.account_key &&
            p.bank_account_id === bankId,
        );
        if (same)
          await tx.execute(
            sql`UPDATE bank_account_links SET can_sync=${a.can_sync && a.currency === 'EUR'},can_balance=${a.can_balance && a.currency === 'EUR'},updated_at=now() WHERE tenant_id=${auth.tenantId} AND id=${same.id}`,
          );
        else {
          // The online connection takes over from uploaded files. Its history
          // stays with the same bank account and keeps preventing duplicates.
          await tx.execute(
            sql`UPDATE bank_account_links l SET active=false,updated_at=now() FROM bank_connections c WHERE c.tenant_id=l.tenant_id AND c.id=l.connection_id AND c.bank_url=${FILE_BANK_URL} AND l.tenant_id=${auth.tenantId} AND l.bank_account_id=${bankId} AND l.active`,
          );
          await tx.execute(sql`INSERT INTO bank_account_links(id,tenant_id,connection_id,bank_account_id,account_key,account_identity,account_number,sub_account,iban,bic,name,holder,currency,can_sync,can_balance,active)
            VALUES(${randomUUID()},${auth.tenantId},${id},${bankId},${a.account_key},${digest([bankId, actual])},${a.account_number},${a.sub_account},${a.iban},${a.bic},${selected.name?.trim() || a.name || a.iban || a.account_number},${a.holder},${a.currency},${a.can_sync && a.currency === 'EUR'},${a.can_balance && a.currency === 'EUR'},true)`);
        }
      }
      await tx.execute(
        sql`UPDATE bank_connections SET status='connected',banking_info=${JSON.stringify(bankingInformation(selection.banking_information)) ?? null}::jsonb,selected_tan_method_id=${selection.method ?? null},selected_tan_media_name=${selection.media ?? null},updated_at=now() WHERE tenant_id=${auth.tenantId} AND id=${id}`,
      );
      assertActive();
      await this.authorize(auth, true, tx);
      await writeAudit(tx, {
        actor: auth.email,
        action: 'banking.connection.connect',
        entity: 'bank_connection',
        entityId: id,
        after: { status: 'connected', account_count: input.accounts.length },
      });
    });
    return this.connectionDto(auth, id);
  }

  /** All bank accounts, whether a bank delivers them or a file does. */
  async syncAccounts(auth: AuthContext): Promise<SyncAccountRow[]> {
    return (
      await this.database.db
        .execute(sql`SELECT a.id,a.name,a.iban,a.skr_account,l.id AS link_id,l.last_sync_at,l.balance_eur,l.balance_as_of,
        c.id AS connection_id,c.name AS connection_name,c.bank_id,
        COALESCE(l.can_sync AND l.currency='EUR' AND c.status='connected' AND c.bank_url<>${FILE_BANK_URL},false) OR COALESCE(c.bank_id='vivid',false) AS online,
        EXISTS(SELECT 1 FROM bank_connection_credentials k WHERE k.tenant_id=a.tenant_id AND k.connection_id=c.id) AS stored,
        (SELECT max(p.last_sync_at) FROM bank_account_links p WHERE p.tenant_id=a.tenant_id AND p.bank_account_id=a.id) AS covered_at,
        (SELECT max(t.booking_date) FROM bank_transactions t WHERE t.tenant_id=a.tenant_id AND t.bank_account_id=a.id AND t.status='imported') AS last_booking_date,
        COALESCE(open.days,'{}') AS open_days,COALESCE(review.n,0)::int AS review_count,review.run_id AS review_import_id
      FROM bank_accounts a
      LEFT JOIN bank_account_links l ON l.tenant_id=a.tenant_id AND l.bank_account_id=a.id AND l.active
      LEFT JOIN bank_connections c ON c.tenant_id=l.tenant_id AND c.id=l.connection_id
      LEFT JOIN LATERAL (
        SELECT array_agg(DISTINCT t.booking_date::date::text) AS days FROM bank_transactions t JOIN bank_sync_runs r ON r.tenant_id=t.tenant_id AND r.id=t.run_id
        WHERE t.tenant_id=a.tenant_id AND t.bank_account_id=a.id AND t.status='new' AND r.status<>'discarded'
          AND NOT EXISTS(SELECT 1 FROM bank_transactions o JOIN bank_sync_runs n ON n.tenant_id=o.tenant_id AND n.id=o.run_id
            WHERE o.tenant_id=t.tenant_id AND o.bank_account_id=t.bank_account_id AND o.id<>t.id
              AND ((o.status='imported' AND o.identity_key=t.identity_key)
                OR (n.created_at>r.created_at AND (o.identity_key=t.identity_key OR o.fingerprint=t.fingerprint))))
      ) open ON true
      LEFT JOIN LATERAL (
        SELECT count(DISTINCT t.identity_key) AS n,(array_agg(t.run_id ORDER BY r.created_at DESC))[1] AS run_id
        FROM bank_transactions t JOIN bank_sync_runs r ON r.tenant_id=t.tenant_id AND r.id=t.run_id
        WHERE t.tenant_id=a.tenant_id AND t.bank_account_id=a.id AND r.status='preview'
          AND t.status='review' AND t.review_reason IS DISTINCT FROM 'bank_transaction_removed'
          AND NOT EXISTS(SELECT 1 FROM bank_transactions o WHERE o.tenant_id=t.tenant_id AND o.bank_account_id=t.bank_account_id
            AND o.status='imported' AND o.identity_key=t.identity_key)
      ) review ON true
      WHERE a.tenant_id=${auth.tenantId} AND NOT a.is_cash AND ${workflowRecordFilter('bank_account', sql`a.id`)}
      ORDER BY a.name,a.id`)
    ).rows as unknown as SyncAccountRow[];
  }

  /** IBANs of the books, to recognise an account that carries several. */
  async knownIbans(auth: AuthContext) {
    return (
      (
        await this.database.db.execute(
          sql`SELECT upper(regexp_replace(iban, '[[:space:]]', '', 'g')) AS iban FROM bank_accounts WHERE tenant_id=${auth.tenantId} AND iban<>''`,
        )
      ).rows as { iban: string }[]
    ).map((row) => row.iban);
  }

  private async history(tx: DbExecutor, auth: AuthContext, account: string) {
    return (
      await tx.execute(
        sql`SELECT t.run_id,t.identity_key,t.fingerprint,t.bank_reference,t.status,t.booking_id,
          ${workflowRecordFilter('booking', sql`t.booking_id`, true)} AS archived
          FROM bank_transactions t WHERE t.tenant_id=${auth.tenantId} AND t.bank_account_id=${account}
          ORDER BY t.created_at,t.id`,
      )
    ).rows as DedupeRow[];
  }
  private async overlap(
    tx: DbExecutor,
    auth: AuthContext,
    a: string,
    date: string,
    amount: number,
  ) {
    return (
      (
        await tx.execute(sql`SELECT 1 FROM bookings b WHERE b.tenant_id=${auth.tenantId} AND b.type='bank' AND b.booking_date=${date} AND b.amount=${amount}
      AND ${workflowRecordFilter('booking', sql`b.id`)}
      AND (b.bank_account_id IS NULL OR b.bank_account_id=${a}) AND NOT EXISTS(SELECT 1 FROM bank_transactions t WHERE t.tenant_id=b.tenant_id AND t.booking_id=b.id) LIMIT 1`)
      ).rows.length > 0
    );
  }

  /**
   * Imported bank transactions that this window would book a second time under
   * another identity: a file and an online fetch may word the same movement
   * differently. Pure online windows keep their existing identity rules.
   */
  private async otherSources(
    tx: DbExecutor,
    auth: AuthContext,
    accounts: string[],
    from: string,
    to: string,
    file: boolean,
    matched: Set<string>,
  ) {
    const keys = new Set<string>();
    for (const account of accounts) {
      const rows = (
        await tx.execute(sql`SELECT t.identity_key,t.booking_date,t.amount
        FROM bank_transactions t JOIN bank_sources s ON s.tenant_id=t.tenant_id AND s.id=t.source_id
        WHERE t.tenant_id=${auth.tenantId} AND t.bank_account_id=${account} AND t.status='imported'
          AND t.booking_date BETWEEN ${from} AND ${to} AND (${file} OR s.source_key LIKE 'file:%')
          AND ${workflowRecordFilter('booking', sql`t.booking_id`)}`)
      ).rows as Pick<
        TransactionRow,
        'identity_key' | 'booking_date' | 'amount'
      >[];
      for (const row of rows)
        if (!matched.has(digest([account, row.identity_key])))
          keys.add(
            movementKey(account, day(row.booking_date), Number(row.amount)),
          );
    }
    return keys;
  }

  /**
   * SKR04-Bankkonto für ein Bankkonto des Mandanten: das erste vorhandene ohne
   * Bankkonto, sonst ein neues (1800, 1810 bis 1850, danach 1801 bis 1889).
   */
  private async bankLedger(tx: DbExecutor, auth: AuthContext, name: string) {
    const free = (
      await tx.execute(sql`SELECT c.number FROM chart_of_accounts c
      WHERE c.tenant_id=${auth.tenantId} AND c.framework='04' AND c.number BETWEEN '1800' AND '1889'
        AND length(c.number)=4 AND ${workflowRecordFilter('skr', sql`c.id`)}
        AND NOT EXISTS(SELECT 1 FROM bank_accounts a WHERE a.tenant_id=c.tenant_id AND a.skr_account=c.number)
      ORDER BY c.number LIMIT 1`)
    ).rows as { number: string }[];
    if (free[0]) return free[0].number;
    const created = (
      await tx.execute(sql`INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name)
      SELECT ${randomUUID()}::uuid,${auth.tenantId}::uuid,'04',n::text,${name}
      FROM generate_series(1800,1889) n
      WHERE NOT EXISTS(SELECT 1 FROM chart_of_accounts c WHERE c.tenant_id=${auth.tenantId} AND c.framework='04' AND c.number=n::text)
        AND NOT EXISTS(SELECT 1 FROM bank_accounts a WHERE a.tenant_id=${auth.tenantId} AND a.skr_account=n::text)
      ORDER BY (n%10=0 AND n<=1850) DESC,n LIMIT 1 RETURNING number`)
    ).rows as { number: string }[];
    if (!created[0])
      fail(
        'statement_ledger_account_missing',
        422,
        'Im Kontenrahmen ist kein Bankkonto von 1800 bis 1889 mehr frei.',
      );
    return created[0].number;
  }

  private async fileTarget(
    tx: DbExecutor,
    auth: AuthContext,
    file: StatementFile,
    accountName?: string,
  ) {
    const accounts = (
      await tx.execute(sql`SELECT a.id,a.name,a.skr_account FROM bank_accounts a
      WHERE a.tenant_id=${auth.tenantId} AND NOT a.is_cash
        AND upper(regexp_replace(a.iban, '[[:space:]]', '', 'g'))=${file.iban}
        AND ${workflowRecordFilter('bank_account', sql`a.id`)} FOR UPDATE`)
    ).rows as { id: string; name: string; skr_account: string }[];
    if (!accounts.length && accountName) {
      const created = { id: randomUUID(), name: accountName, skr_account: '' };
      await tx.execute(
        sql`INSERT INTO bank_accounts(id,tenant_id,name,iban) VALUES(${created.id},${auth.tenantId},${created.name},${file.iban})`,
      );
      accounts.push(created);
    }
    if (accounts.length !== 1)
      fail(
        accounts.length
          ? 'statement_account_ambiguous'
          : 'statement_account_unknown',
        422,
        accounts.length
          ? `Mehrere Bankkonten haben die IBAN ${file.iban}. Es darf nur eines geben.`
          : `Zu diesem Auszug gibt es noch kein Bankkonto mit der IBAN ${file.iban}. Gib einen Namen an, um es anzulegen.`,
      );
    const account = accounts[0];
    if (!account.skr_account) {
      const ledger = await this.bankLedger(tx, auth, account.name);
      await tx.execute(
        sql`UPDATE bank_accounts SET skr_account=${ledger} WHERE tenant_id=${auth.tenantId} AND id=${account.id}`,
      );
    }
    const active = (
      await tx.execute(sql`SELECT l.connection_id FROM bank_account_links l
      WHERE l.tenant_id=${auth.tenantId} AND l.bank_account_id=${account.id} AND l.active`)
    ).rows[0] as Pick<LinkRow, 'connection_id'> | undefined;
    let connectionId = active?.connection_id;
    if (!connectionId) {
      connectionId = randomUUID();
      const bankId = file.iban.slice(4, 12);
      const link = {
        account_key: file.iban,
        account_number: '',
        sub_account: '',
        iban: file.iban,
        bic: '',
        name: account.name,
        holder: '',
        currency: 'EUR',
        can_sync: false,
        can_balance: false,
      };
      await tx.execute(
        sql`INSERT INTO bank_connections(id,tenant_id,name,bank_id,bank_url,status) VALUES(${connectionId},${auth.tenantId},'Kontoauszug als Datei',${bankId},${FILE_BANK_URL},'connected')`,
      );
      await tx.execute(sql`INSERT INTO bank_account_links(id,tenant_id,connection_id,bank_account_id,account_key,account_identity,iban,name,can_sync,can_balance)
        VALUES(${randomUUID()},${auth.tenantId},${connectionId},${account.id},${link.account_key},${digest([account.id, accountIdentity(bankId, link)])},${link.iban},${link.name},false,false)`);
    }
    // The file names its account by IBAN; an online link may use another key
    // and expect a balance that only the bank's own answer contains.
    const links = (await this.links(auth, connectionId, tx))
      .filter((link) => link.bank_account_id === account.id)
      .map((link) => ({ ...link, account_key: file.iban, can_balance: false }));
    return { connectionId, links };
  }

  previewFile(auth: AuthContext, file: StatementFile, accountName?: string) {
    return this.savePreview(
      auth,
      file.from,
      file.to,
      file,
      (tx) => this.fileTarget(tx, auth, file, accountName),
      'agent',
    );
  }

  async preview(
    auth: AuthContext,
    connectionId: string,
    links: LinkRow[],
    from: string,
    to: string,
    step: FintsStep,
    assertActive: () => void,
    /** Accounts whose movements are complete up to this moment. */
    complete?: { links: string[]; until: Date },
  ) {
    return this.savePreview(
      auth,
      step.from && step.from < from ? step.from : from,
      to,
      step,
      () => ({ connectionId, links }),
      'agent',
      assertActive,
      complete,
    );
  }

  private async savePreview(
    auth: AuthContext,
    from: string,
    to: string,
    step: FintsStep | StatementFile,
    resolveTarget: (
      tx: DbExecutor,
    ) =>
      | Promise<{ connectionId: string; links: LinkRow[] }>
      | { connectionId: string; links: LinkRow[] },
    access: BankingAccess,
    assertActive?: () => void,
    complete?: { links: string[]; until: Date },
  ) {
    if (
      !Array.isArray(step.transactions) ||
      !Array.isArray(step.sources) ||
      !Array.isArray(step.balances)
    )
      fail('bank_result_incomplete', 409);
    // An announced movement may be dated after the period. It is never booked
    // from here and must not refuse the booked ones.
    const transactions = step.transactions.filter(
      (t) => t.booked || (t.booking_date >= from && t.booking_date <= to),
    );
    const sources = step.sources;
    const balances = step.balances;
    const file = 'file' in step;
    const info =
      'banking_information' in step
        ? bankingInformation(step.banking_information)
        : undefined;
    if (transactions.length > 10000 || sources.length > 500 || !sources.length)
      fail('bank_result_incomplete', 409);
    const id = randomUUID();
    await this.atomic(
      auth,
      async (tx) => {
        assertActive?.();
        const { connectionId, links } = await resolveTarget(tx);
        const current = await this.links(auth, connectionId, tx);
        if (links.some((l) => !current.some((c) => c.id === l.id)))
          fail('account_mapping_changed', 409);
        if (transactions.length)
          await tx.execute(
            sql`INSERT INTO bank_sync_runs(id,tenant_id,connection_id,from_date,to_date) VALUES(${id},${auth.tenantId},${connectionId},${from},${to})`,
          );
        const docs = new Map<
          string,
          { id: string; document: string; sha: string; link: LinkRow }
        >();
        const sourceKeys = new Set<string>();
        for (const source of sources) {
          const link = links.find((l) => l.account_key === source.account_key);
          if (!link || sourceKeys.has(source.source_key) || !source.source_key)
            fail('bank_result_incomplete', 409);
          sourceKeys.add(source.source_key);
          if (!transactions.length) {
            await validateBankSourceContent(source.bytes, source.format);
            continue;
          }
          const document = await this.documents.stageBankSource(tx, {
            bytes: source.bytes,
            format: source.format,
            date: to,
          });
          const sourceId = randomUUID();
          await tx.execute(
            sql`INSERT INTO bank_sources(id,tenant_id,run_id,document_id,source_key,account_link_id,sha256,format) VALUES(${sourceId},${auth.tenantId},${id},${document.document_id},${source.source_key},${link.id},${document.sha256},${source.format})`,
          );
          docs.set(source.source_key, {
            id: sourceId,
            document: document.document_id,
            sha: document.sha256,
            link,
          });
        }
        if (
          links.some(
            (l) => !sources.some((s) => s.account_key === l.account_key),
          )
        )
          fail('bank_result_incomplete', 409);
        const occurrences = new Map<string, number>();
        const entries = new Set<string>();
        const prepared = transactions.map((t) => {
          const source = docs.get(t.source_key);
          if (
            !source ||
            source.link.account_key !== t.account_key ||
            !Number.isSafeInteger(t.source_index) ||
            t.source_index < 0
          )
            fail('bank_source_mismatch', 409);
          const entry = digest([t.source_key, t.source_index]);
          if (entries.has(entry)) fail('bank_source_entry_repeated', 409);
          entries.add(entry);
          validDate(t.booking_date);
          if (t.value_date !== null) validDate(t.value_date);
          if (
            t.booking_date < from ||
            t.booking_date > to ||
            !/^-?\d+(?:\.\d+)?$/.test(t.amount_eur) ||
            t.amount_eur.length > 100
          )
            fail('bank_result_invalid', 409);
          const amount = toMinor(t.amount_eur);
          const fp = t.fingerprint ?? transactionFingerprint(t);
          const ref = reference(t);
          const account = source.link.bank_account_id;
          return { t, source, amount, fp, ref, account };
        });
        const knowledgeByAccount = new Map<
          string,
          ReturnType<typeof dedupeKnowledge>
        >();
        for (const { account } of prepared) {
          if (knowledgeByAccount.has(account)) continue;
          const incoming: DedupeRow[] = prepared
            .filter((t) => t.account === account)
            .map(({ t, fp, ref }) => ({
              run_id: id,
              identity_key: '',
              fingerprint: fp,
              bank_reference: ref,
              status: t.booked ? 'new' : 'unsupported',
              booking_id: null,
              archived: false,
            }));
          knowledgeByAccount.set(
            account,
            dedupeKnowledge([
              ...(await this.history(tx, auth, account)),
              ...incoming,
            ]),
          );
        }
        const decided = prepared.map((row) => {
          const { account, fp, ref } = row;
          const occurrenceKey = digest([account, fp]);
          const ordinal = (occurrences.get(occurrenceKey) ?? 0) + 1;
          const decision = dedupeIdentity(
            knowledgeByAccount.get(account)!,
            fp,
            ref,
            ordinal,
          );
          if (!ref || decision.reused) occurrences.set(occurrenceKey, ordinal);
          return { ...row, decision };
        });
        const elsewhere = await this.otherSources(
          tx,
          auth,
          [...knowledgeByAccount.keys()],
          from,
          to,
          file,
          new Set(
            decided.map(({ account, decision }) =>
              digest([account, decision.matched]),
            ),
          ),
        );
        for (const {
          t,
          source,
          amount,
          fp,
          ref,
          account,
          decision,
        } of decided) {
          const prior = knowledgeByAccount.get(account)!.imported;
          const { identity, reused, duplicate, removed } = decision;
          let status: TransactionRow['status'] = 'new';
          let review: string | null = null;
          if (!t.booked || t.currency !== 'EUR') {
            status = 'unsupported';
            review = !t.booked ? 'not_booked' : 'currency_not_supported';
          } else if (removed) {
            // Preserve the existing raw status contract. Public state is derived
            // from the retained head, including after it is restored.
            status = 'review';
            review = 'bank_transaction_removed';
          } else if (duplicate) status = 'duplicate';
          else if (reused) {
            status = 'review';
            review = 'bank_reference_reused';
          } else if (
            prior.some((p) => p.fingerprint === fp && p.bank_reference !== ref)
          ) {
            status = 'review';
            review = 'bank_reference_changed';
          } else if (
            elsewhere.has(movementKey(account, t.booking_date, amount)) ||
            (await this.overlap(tx, auth, account, t.booking_date, amount))
          ) {
            status = 'review';
            review = 'existing_booking_overlap';
          }
          await tx.execute(sql`INSERT INTO bank_transactions(id,tenant_id,run_id,account_link_id,bank_account_id,account_identity,source_id,source_entry_key,identity_key,fingerprint,bank_reference,booking_date,value_date,amount,amount_decimal,currency,counterparty_name,counterparty_iban,purpose,booked,status,review_reason)
          VALUES(${randomUUID()},${auth.tenantId},${id},${source.link.id},${account},${source.link.account_identity},${source.id},${String(t.source_index)},${identity},${fp},${ref},${t.booking_date},${t.value_date},${amount},${t.amount_eur},${t.currency},${t.counterparty_name},${t.counterparty_iban},${t.purpose},${t.booked},${status},${review})`);
        }
        for (const balance of balances) {
          const link = links.find((l) => l.account_key === balance.account_key);
          if (
            !link ||
            balance.currency !== 'EUR' ||
            !Number.isFinite(Date.parse(balance.as_of))
          )
            fail('bank_balance_invalid', 409);
          toMinor(balance.amount_eur);
          await tx.execute(
            sql`UPDATE bank_account_links SET balance_eur=${balance.amount_eur},balance_as_of=${balance.as_of} WHERE tenant_id=${auth.tenantId} AND id=${link.id}`,
          );
        }
        if (
          links.some(
            (l) =>
              l.can_balance &&
              balances.filter((b) => b.account_key === l.account_key).length !==
                1,
          )
        )
          fail('bank_balance_incomplete', 409);
        // A file is not an online fetch: it leaves the state of an existing
        // connection and the start date of its next fetch alone.
        if (!file) {
          for (const link of complete?.links ?? [])
            await tx.execute(
              sql`UPDATE bank_account_links SET last_sync_at=GREATEST(last_sync_at,${complete!.until}),updated_at=now() WHERE tenant_id=${auth.tenantId} AND id=${link}`,
            );
          await tx.execute(
            sql`UPDATE bank_connections SET last_sync_at=now(),status='connected',banking_info=${JSON.stringify(info) ?? null}::jsonb,updated_at=now() WHERE tenant_id=${auth.tenantId} AND id=${connectionId}`,
          );
        }
        for (const d of docs.values())
          await this.documents.verifyBankSourceOriginal(tx, d.document, d.sha);
        assertActive?.();
        await this.authorize(auth, true, tx, access);
        await writeAudit(tx, {
          actor: auth.email,
          action: transactions.length
            ? 'banking.sync.preview'
            : 'banking.sync.completed',
          entity: transactions.length ? 'bank_sync_run' : 'bank_connection',
          entityId: transactions.length ? id : connectionId,
          after: {
            connection_id: connectionId,
            transaction_count: transactions.length,
            source_count: sources.length,
            ...viaMeta(auth),
          },
        });
      },
      access,
    );
    return transactions.length ? id : undefined;
  }

  async recordFailure(
    auth: AuthContext,
    connectionId: string,
    from: string,
    to: string,
    access: BankingAccess = 'session',
  ) {
    await this.atomic(
      auth,
      async (tx) => {
        await this.connection(auth, connectionId, tx);
        await writeAudit(tx, {
          actor: auth.email,
          action: 'banking.sync.failed',
          entity: 'bank_connection',
          entityId: connectionId,
          after: {
            connection_id: connectionId,
            status: 'failed',
            from,
            to,
            ...viaMeta(auth),
          },
        });
      },
      access,
    );
  }

  private async dedupeDecisions(
    tx: DbExecutor,
    auth: AuthContext,
    rows: TransactionRow[],
    ownRunId?: string,
  ) {
    const knowledgeByAccount = new Map<
      string,
      ReturnType<typeof dedupeKnowledge>
    >();
    const decisions = new Map<string, ReturnType<typeof dedupeIdentity>>();
    const occurrences = new Map<string, number>();
    for (const t of [...rows].sort(
      (a, b) =>
        fallbackOrdinal(a.identity_key) - fallbackOrdinal(b.identity_key) ||
        a.id.localeCompare(b.id),
    )) {
      if (!knowledgeByAccount.has(t.bank_account_id))
        knowledgeByAccount.set(
          t.bank_account_id,
          dedupeKnowledge(
            (await this.history(tx, auth, t.bank_account_id)).map((prior) =>
              // A partial commit does not turn this run's unselected siblings
              // into duplicates of its own selected occurrences.
              prior.run_id === ownRunId && prior.status === 'imported'
                ? { ...prior, status: 'new' }
                : prior,
            ),
          ),
        );
      const knowledge = knowledgeByAccount.get(t.bank_account_id)!;
      const key = digest([t.bank_account_id, t.fingerprint]);
      const ordinal = (occurrences.get(key) ?? 0) + 1;
      const decision = dedupeIdentity(
        knowledge,
        t.fingerprint,
        t.bank_reference,
        ordinal,
      );
      if (
        !decision.duplicate &&
        !decision.removed &&
        t.review_reason === 'bank_transaction_removed'
      ) {
        // A removed preview may have arrived with a changed/missing reference.
        // Restoring its retained head must not make that preview importable.
        const retained = knowledge.retained.find(
          (p) => p.fingerprint === t.fingerprint,
        );
        if (retained) {
          decision.duplicate = !retained.archived;
          decision.removed = retained.archived ? retained : undefined;
        }
      }
      if (!t.bank_reference || decision.reused) occurrences.set(key, ordinal);
      decisions.set(t.id, decision);
    }
    return { knowledgeByAccount, decisions };
  }

  /** Bankköpfe, die dieser Importlauf tatsächlich angelegt hat. */
  async importedBookingIds(auth: AuthContext, id: string): Promise<string[]> {
    const res = await this.database.db.execute(
      sql`SELECT booking_id FROM bank_transactions WHERE tenant_id=${auth.tenantId} AND run_id=${id} AND status='imported' AND booking_id IS NOT NULL`,
    );
    return (res.rows as { booking_id: string }[]).map((r) =>
      String(r.booking_id),
    );
  }

  async importDetail(
    auth: AuthContext,
    id: string,
    tx: DbExecutor = this.database.db,
  ) {
    const result = await tx.execute(
      sql`SELECT r.*,c.name AS connection_name,c.bank_id FROM bank_sync_runs r JOIN bank_connections c ON c.tenant_id=r.tenant_id AND c.id=r.connection_id WHERE r.tenant_id=${auth.tenantId} AND r.id=${id}`,
    );
    const run = result.rows[0] as RunRow | undefined;
    if (!run) fail('not_found', 404);
    const rows = (
      await tx.execute(
        sql`SELECT t.*,a.name AS account_name FROM bank_transactions t JOIN bank_accounts a ON a.tenant_id=t.tenant_id AND a.id=t.bank_account_id WHERE t.tenant_id=${auth.tenantId} AND t.run_id=${id} ORDER BY t.booking_date,t.created_at,t.id`,
      )
    ).rows as TransactionRow[];
    const { decisions } = await this.dedupeDecisions(tx, auth, rows, id);
    const removals = new Map<
      string,
      Awaited<ReturnType<typeof readImportedBookingWithdrawal>>
    >();
    const items = [];
    for (const t of rows) {
      const decision = decisions.get(t.id)!;
      const removedId =
        t.status !== 'unsupported' ? decision.removed?.booking_id : null;
      const stateId = t.booking_id ?? removedId;
      if (stateId && !removals.has(stateId))
        removals.set(stateId, await readImportedBookingWithdrawal(tx, stateId));
      const removal = stateId ? removals.get(stateId) : undefined;
      const status: ImportItemStatus = removal?.archived
        ? 'removed'
        : t.status !== 'imported' &&
            t.status !== 'unsupported' &&
            decision.duplicate
          ? 'duplicate'
          : t.status;
      items.push({
        id: t.id,
        bank_account_id: t.bank_account_id,
        account_name: t.account_name,
        booking_date: day(t.booking_date),
        value_date: t.value_date === null ? null : day(t.value_date),
        amount: Number(t.amount),
        amount_eur: toEur(Number(t.amount)),
        currency: t.currency,
        counterparty_name: t.counterparty_name,
        counterparty_iban: t.counterparty_iban,
        purpose: t.purpose,
        status,
        review_reason:
          status === 'removed'
            ? 'bank_transaction_removed'
            : t.review_reason === 'bank_transaction_removed'
              ? null
              : t.review_reason,
        booking_id: t.booking_id,
        archived: removal?.archived ?? false,
        archived_at: removal?.archived_at ? iso(removal.archived_at) : null,
        can_delete: status === 'imported' && removal?.can_delete === true,
        delete_block_reason:
          removal?.delete_block_reason ??
          (status === 'imported' ? null : 'not_imported_by_run'),
        recovery: status === 'removed' && stateId ? recovery(stateId) : null,
      });
    }
    const counts = {
      new: 0,
      duplicate: 0,
      review: 0,
      unsupported: 0,
      imported: 0,
      removed: 0,
    };
    for (const t of items) counts[t.status]++;
    // A duplicate in this preview may refer to a different run's removed head.
    // Only this run's own committed heads determine its withdrawal state.
    const owned = items.filter((t) => t.booking_id !== null);
    const active = owned.filter((t) => !t.archived);
    const archived = owned.length > 0 && active.length === 0;
    const blocked = active.find((t) => !t.can_delete);
    const canDelete = active.length > 0 && !blocked;
    return {
      id: run.id,
      connection_id: run.connection_id,
      connection_name: run.connection_name,
      status: run.status,
      version: run.version,
      from: day(run.from_date),
      to: day(run.to_date),
      created_at: iso(run.created_at)!,
      counts,
      archived,
      archived_at: archived
        ? (owned
            .map((t) => t.archived_at)
            .filter((t): t is string => typeof t === 'string')
            .sort()
            .at(-1) ?? null)
        : null,
      can_delete: canDelete,
      delete_block_reason: canDelete
        ? null
        : archived
          ? 'already_removed'
          : (blocked?.delete_block_reason ??
            (run.status !== 'committed'
              ? 'import_not_committed'
              : 'no_imported_transactions')),
      items,
    };
  }
  async listImports(
    auth: AuthContext,
    limit: number,
    offset: number,
    archived = false,
  ) {
    const removed = sql`(exists(select 1 from bank_transactions t where t.tenant_id=r.tenant_id and t.run_id=r.id and t.status='imported')
      and not exists(select 1 from bank_transactions t where t.tenant_id=r.tenant_id and t.run_id=r.id and t.status='imported' and ${workflowRecordFilter('booking', sql`t.booking_id`)}))`;
    const filter = sql`r.tenant_id=${auth.tenantId} and ${removed}=${archived}
      and exists(select 1 from bank_transactions t where t.tenant_id=r.tenant_id and t.run_id=r.id)`;
    const result = await this.database.db.execute(
      sql`SELECT r.id FROM bank_sync_runs r WHERE ${filter} ORDER BY r.created_at DESC,r.id DESC LIMIT ${limit} OFFSET ${offset}`,
    );
    const count = await this.database.db.execute(
      sql`SELECT count(*)::int AS n FROM bank_sync_runs r WHERE ${filter}`,
    );
    const items = await Promise.all(
      (result.rows as { id: string }[]).map(async (r) => {
        const { items: _, ...summary } = await this.importDetail(auth, r.id);
        void _;
        return summary;
      }),
    );
    return { items, total: Number((count.rows[0] as { n: number }).n) };
  }
  async removeImport(auth: AuthContext, id: string) {
    return this.atomic(auth, async (tx) => {
      // atomic() acquires the tenant journal lock before any row lock.
      const run = (
        await tx.execute(sql`SELECT status FROM bank_sync_runs
        WHERE tenant_id=${auth.tenantId} AND id=${id} FOR UPDATE`)
      ).rows[0] as { status: RunRow['status'] } | undefined;
      if (!run) fail('not_found', 404);
      const active = (
        await tx.execute(sql`SELECT b.id,b.type,b.status,b.parent_booking_id
        FROM bank_transactions t JOIN bookings b ON b.tenant_id=t.tenant_id AND b.id=t.booking_id
        WHERE t.tenant_id=${auth.tenantId} AND t.run_id=${id} AND t.status='imported'
          AND ${workflowRecordFilter('booking', sql`b.id`)}
        ORDER BY b.id FOR UPDATE OF b`)
      ).rows as {
        id: string;
        type: string;
        status: string;
        parent_booking_id: string | null;
      }[];
      const before = await this.importDetail(auth, id, tx);
      if (!before.items.some((t) => t.booking_id))
        fail(
          run.status === 'committed'
            ? 'no_imported_transactions'
            : 'import_not_committed',
          409,
        );
      const blocked = active.filter(
        (b) =>
          b.type !== 'bank' ||
          b.status !== 'draft' ||
          b.parent_booking_id !== null ||
          !before.items.find((t) => t.booking_id === b.id)?.can_delete,
      );
      if (blocked.length)
        throw new HttpException(
          {
            error: 'bank_import_removal_blocked',
            message:
              'Mindestens ein Umsatz wird bereits verwendet. Der Import wurde nicht zurückgenommen.',
            delete_block_reason:
              before.items.find((t) => t.booking_id === blocked[0].id)
                ?.delete_block_reason ?? 'booking_protected',
            blocked_ids: blocked.map((b) => b.id),
          },
          409,
        );
      // Do not follow duplicate identities into another run or remove entries,
      // source links, original documents or immutable import rows.
      for (const b of active)
        await withdrawImportedBooking(tx, b.id, auth.email);
      if (active.length)
        await writeAudit(tx, {
          actor: auth.email,
          action: 'banking.import.remove',
          entity: 'bank_sync_run',
          entityId: id,
          after: { removed_booking_ids: active.map((b) => b.id) },
        });
      const detail = await this.importDetail(auth, id, tx);
      if (!detail.archived) fail('bank_import_removal_unconfirmed', 409);
      const removedIds = detail.items.flatMap((t) =>
        t.booking_id && t.archived ? [t.booking_id] : [],
      );
      return {
        ok: true as const,
        id,
        withdrawn: true as const,
        archived: true as const,
        removed_count: removedIds.length,
        removed_booking_ids: removedIds,
        replayed: active.length === 0,
        import: detail,
      };
    });
  }

  /**
   * Verwirft eine offene Importvorschau (Fachaktion, kein DELETE). Vorschau-
   * zeilen, Bankoriginale und Historie bleiben erhalten; der Lauf wechselt nur
   * auf `discarded` und ist danach nicht mehr übernehmbar. Wiederholung liefert
   * denselben Stand mit `replayed:true`.
   */
  async discardImport(auth: AuthContext, id: string, version?: number) {
    return this.atomic(auth, async (tx) => {
      // atomic() acquires the tenant journal lock before any row lock.
      const run = (
        await tx.execute(sql`SELECT status,version FROM bank_sync_runs
        WHERE tenant_id=${auth.tenantId} AND id=${id} FOR UPDATE`)
      ).rows[0] as { status: RunRow['status']; version: number } | undefined;
      if (!run) fail('not_found', 404);
      if (run.status === 'discarded')
        return {
          ok: true as const,
          id,
          discarded: true as const,
          replayed: true,
          import: await this.importDetail(auth, id, tx),
        };
      if (run.status !== 'preview')
        fail(
          'import_not_preview',
          409,
          'Nur offene Vorschauen lassen sich verwerfen.',
        );
      if (version !== undefined && run.version !== version)
        fail('preview_stale', 409);
      const before = await this.importDetail(auth, id, tx);
      await tx.execute(
        sql`UPDATE bank_sync_runs SET status='discarded',version=version+1 WHERE tenant_id=${auth.tenantId} AND id=${id} AND status='preview'`,
      );
      await writeAudit(tx, {
        actor: auth.email,
        action: 'banking.import.discard',
        entity: 'bank_sync_run',
        entityId: id,
        before: { status: 'preview', version: run.version },
        after: {
          status: 'discarded',
          new: before.counts.new,
          review: before.counts.review,
          duplicate: before.counts.duplicate,
        },
      });
      const detail = await this.importDetail(auth, id, tx);
      if (detail.status !== 'discarded')
        fail('bank_import_discard_unconfirmed', 409);
      return {
        ok: true as const,
        id,
        discarded: true as const,
        replayed: false,
        import: detail,
      };
    });
  }

  async restoreBooking(auth: AuthContext, id: string) {
    return this.atomic(auth, async (tx) => {
      const original = (
        await tx.execute(sql`SELECT t.run_id,t.id AS transaction_id,s.document_id,s.sha256
        FROM bookings b JOIN bank_transactions t ON t.tenant_id=b.tenant_id AND t.booking_id=b.id
        JOIN bank_sources s ON s.tenant_id=t.tenant_id AND s.id=t.source_id
        WHERE b.tenant_id=${auth.tenantId} AND b.id=${id} AND b.type='bank'
          AND b.parent_booking_id IS NULL AND t.status='imported' FOR UPDATE OF b`)
      ).rows[0] as
        | {
            run_id: string;
            transaction_id: string;
            document_id: string;
            sha256: string;
          }
        | undefined;
      if (!original) fail('not_found', 404);
      const before = await readWorkflowRemoval(tx, 'booking', id);
      if (before.archived) {
        await this.documents.verifyBankSourceOriginal(
          tx,
          original.document_id,
          original.sha256,
        );
        await tx.execute(
          sql`SELECT va_restore_workflow_record(${auth.tenantId}::uuid,'booking',${id}::uuid,${auth.email})`,
        );
      }
      const removal = await readWorkflowRemoval(tx, 'booking', id);
      const detail = await this.importDetail(auth, original.run_id, tx);
      const transaction = detail.items.find(
        (t) => t.id === original.transaction_id,
      );
      if (
        removal.archived ||
        transaction?.status !== 'imported' ||
        transaction.booking_id !== id
      )
        fail('bank_transaction_restore_unconfirmed', 409);
      return {
        ok: true as const,
        id,
        restored: true as const,
        replayed: !before.archived,
        ...removal,
        import_id: original.run_id,
        transaction,
      };
    });
  }

  /** Every fetch overlaps the last one. A question that is already open, or
   * that the owner dismissed, is not asked again. */
  private async undecided(
    tx: DbExecutor,
    auth: AuthContext,
    run: string,
    rows: TransactionRow[],
  ) {
    for (const t of rows)
      if (
        !(
          await tx.execute(sql`SELECT 1 FROM bank_transactions o JOIN bank_sync_runs r ON r.tenant_id=o.tenant_id AND r.id=o.run_id
            WHERE o.tenant_id=${auth.tenantId} AND o.bank_account_id=${t.bank_account_id} AND o.run_id<>${run}
              AND o.status='review' AND (o.identity_key=${t.identity_key} OR o.fingerprint=${t.fingerprint}) LIMIT 1`)
        ).rows.length
      )
        return true;
    return false;
  }

  async commit(
    auth: AuthContext,
    id: string,
    input: CommitInput,
    access: BankingAccess = 'session',
    /** The fetch takes over on its own: what needs a decision stays open. */
    automatic = false,
  ) {
    const hash = digest([
      input.version,
      [...input.transaction_ids].sort(),
      [...(input.reviewed_ids ?? [])].sort(),
    ]);
    return this.atomic(
      auth,
      async (tx) => {
        const run = (
          await tx.execute(
            sql`SELECT r.*,c.bank_id FROM bank_sync_runs r JOIN bank_connections c ON c.tenant_id=r.tenant_id AND c.id=r.connection_id WHERE r.tenant_id=${auth.tenantId} AND r.id=${id} FOR UPDATE OF r`,
          )
        ).rows[0] as RunRow | undefined;
        if (!run) fail('not_found', 404);
        if (run.status === 'committed') {
          if (run.commit_hash !== hash) fail('commit_conflict', 409);
          return this.importDetail(auth, id, tx);
        }
        if (run.status === 'discarded')
          fail(
            'import_discarded',
            409,
            'Diese Vorschau wurde verworfen. Starte einen neuen Abruf.',
          );
        if (run.status !== 'preview' || run.version !== input.version)
          fail('preview_stale', 409);
        const rows = (
          await tx.execute(
            sql`SELECT t.*,s.document_id,s.sha256,s.source_key FROM bank_transactions t JOIN bank_sources s ON s.tenant_id=t.tenant_id AND s.id=t.source_id WHERE t.tenant_id=${auth.tenantId} AND t.run_id=${id} FOR UPDATE OF t`,
          )
        ).rows as TransactionRow[];
        const selected = input.transaction_ids.map((id) => {
          const t = rows.find((t) => t.id === id);
          if (!t) fail('transaction_not_in_preview', 422);
          return t;
        });
        // Reconcile the entire saved window, not just the selected subset. The
        // tenant journal lock covers this snapshot and every following insert.
        // Immutable preview identities cannot be rewritten when new knowledge
        // demotes a reference; require a fresh preview instead.
        const { knowledgeByAccount, decisions } = await this.dedupeDecisions(
          tx,
          auth,
          rows,
        );
        const elsewhere = await this.otherSources(
          tx,
          auth,
          [...knowledgeByAccount.keys()],
          day(run.from_date),
          day(run.to_date),
          rows.some((t) => t.source_key.startsWith('file:')),
          new Set(
            rows.map((t) =>
              digest([t.bank_account_id, decisions.get(t.id)!.matched]),
            ),
          ),
        );
        const selectedKeys = new Set<string>();
        for (const t of selected) {
          const decision = decisions.get(t.id)!;
          if (decision.removed?.booking_id)
            throw new HttpException(
              {
                error: 'bank_transaction_removed',
                message:
                  'Dieser Umsatz wurde zurückgenommen. Nimm den erhaltenen Umsatz ausdrücklich wieder auf.',
                recovery: recovery(decision.removed.booking_id),
              },
              409,
            );
          if (!['new', 'review'].includes(t.status))
            fail('transaction_not_importable', 409);
          if (t.review_reason === 'bank_transaction_removed')
            fail('preview_stale', 409);
          if (t.status === 'review' && !input.reviewed_ids?.includes(t.id))
            fail('transaction_review_required', 422);
          const prior = knowledgeByAccount.get(t.bank_account_id)!.imported;
          const key = digest([t.bank_account_id, t.identity_key]);
          if (
            selectedKeys.has(key) ||
            decision.duplicate ||
            decision.identity !== t.identity_key ||
            (decision.reused && t.status !== 'review') ||
            prior.some((p) => p.identity_key === t.identity_key)
          )
            fail('preview_stale', 409);
          selectedKeys.add(key);
          if (
            t.status === 'new' &&
            (prior.some(
              (p) =>
                p.run_id !== id &&
                p.fingerprint === t.fingerprint &&
                p.bank_reference !== t.bank_reference,
            ) ||
              elsewhere.has(
                movementKey(
                  t.bank_account_id,
                  day(t.booking_date),
                  Number(t.amount),
                ),
              ) ||
              (await this.overlap(
                tx,
                auth,
                t.bank_account_id,
                day(t.booking_date),
                Number(t.amount),
              )))
          )
            fail('preview_stale', 409);
          await this.documents.verifyBankSourceOriginal(
            tx,
            t.document_id,
            t.sha256,
          );
          const booking = randomUUID();
          // Capture immutable bank source only. Journal-period admission belongs
          // to later posting, not the source's original bank date.
          await tx.execute(sql`INSERT INTO bookings(id,tenant_id,type,status,booking_date,tax_date,amount,currency,bank_account_id,foreign_iban,notes,
          tax_rate,tax_amount,tax_category,tax_subcase,tax_rate_status,input_tax_deduction,input_tax_deduction_percent,
          input_tax_deduction_basis,input_tax_deduction_reason,tax_context,tax_model_version,tax_rule_version,tax_source_booking_id,posting_kind)
          VALUES(${booking},${auth.tenantId},'bank','draft',${day(t.booking_date)},${day(t.booking_date)},${t.amount},'EUR',${t.bank_account_id},${t.counterparty_iban},${[t.counterparty_name, t.purpose].filter(Boolean).join(' · ')},
          NULL,0,NULL,NULL,'not-applicable','not-applicable',NULL,NULL,NULL,'{}'::jsonb,${TAX_MODEL_VERSION},${taxRuleVersionFor({}, day(t.booking_date))},NULL,'payment')`);
          await tx.execute(
            sql`UPDATE bank_transactions SET status='imported',booking_id=${booking} WHERE tenant_id=${auth.tenantId} AND id=${t.id}`,
          );
          await this.documents.attachBankSourceEvidence(
            tx,
            booking,
            t.document_id,
            t.sha256,
          );
          // Later selections must still see identities imported earlier in this
          // commit. Equal payments with their own bank references in one
          // statement are separate, so the changed-reference check skips them.
          prior.push({
            ...t,
            run_id: id,
            status: 'imported',
            booking_id: booking,
            archived: false,
          });
        }
        // Even an empty or partial commit must retain verified originals for the whole immutable run.
        const sources = (
          await tx.execute(
            sql`SELECT document_id,sha256 FROM bank_sources WHERE tenant_id=${auth.tenantId} AND run_id=${id}`,
          )
        ).rows as { document_id: string; sha256: string }[];
        for (const s of sources)
          await this.documents.verifyBankSourceOriginal(
            tx,
            s.document_id,
            s.sha256,
          );
        await this.authorize(auth, true, tx, access);
        const undecided =
          automatic &&
          (await this.undecided(
            tx,
            auth,
            id,
            rows.filter(
              (t) =>
                t.status === 'review' &&
                t.review_reason !== 'bank_transaction_removed' &&
                !decisions.get(t.id)!.duplicate,
            ),
          ));
        await tx.execute(
          undecided
            ? sql`UPDATE bank_sync_runs SET version=version+1 WHERE tenant_id=${auth.tenantId} AND id=${id}`
            : sql`UPDATE bank_sync_runs SET status='committed',version=version+1,commit_hash=${hash},committed_at=now() WHERE tenant_id=${auth.tenantId} AND id=${id}`,
        );
        await writeAudit(tx, {
          actor: auth.email,
          action: 'banking.import.commit',
          entity: 'bank_sync_run',
          entityId: id,
          after: {
            imported: selected.length,
            reviewed: input.reviewed_ids?.length ?? 0,
            ...viaMeta(auth),
          },
        });
        return this.importDetail(auth, id, tx);
      },
      access,
    );
  }
}
