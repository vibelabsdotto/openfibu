import type { PoolClient } from 'pg';

// This is the reviewed runtime capability list, not GRANT ALL. New migrations
// require a review here before the runtime can start with their objects.
const read = ['SELECT'];
const append = ['SELECT', 'INSERT'];
const mutable = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
const lockableAppend = ['SELECT', 'INSERT', 'UPDATE'];
export const runtimeTables: Readonly<Record<string, readonly string[]>> = {
  __vibeaccounting_migrations: read,
  // Drizzle's ledger: the boot assert reads it as the runtime role (SELECT
  // only, like its predecessor). Without this grant the app crash-loops
  // with "permission denied for table __drizzle_migrations".
  __drizzle_migrations: read,
  // UPDATE is required by existing SELECT ... FOR UPDATE/FOR SHARE and the
  // closing source SHARE locks. INSERT: hosted sign-up creates a tenant
  // (HOSTED_SIGN_UP). No DELETE, and no INSERT into global catalogs.
  tenants: lockableAppend,
  // Public registration gate. Runtime reads it and upserts (INSERT ... ON
  // CONFLICT DO UPDATE) per owner decision; rows are never deleted.
  tenant_settings: lockableAppend,
  asset_categories: ['SELECT', 'UPDATE'],
  tax_keys: read,
  audit_events: append,
  // Archive markers are retained; UPDATE only for audited bank recovery.
  workflow_removals: lockableAppend,
  account: mutable,
  session: mutable,
  user: mutable,
  verification: mutable,
  api_tokens: mutable,
  // Better Auth OAuth provider for /mcp; keys rotate, codes and tokens expire.
  jwks: mutable,
  oauth_client: mutable,
  oauth_resource: mutable,
  oauth_client_resource: mutable,
  oauth_refresh_token: mutable,
  oauth_access_token: mutable,
  oauth_consent: mutable,
  oauth_client_assertion: mutable,
  // Answers of finished writes, removed after a week.
  mcp_requests: mutable,
  articles: mutable,
  bank_accounts: mutable,
  bank_connections: lockableAppend,
  // Encrypted FinTS access; replaced and deleted by the owner (write-only API).
  bank_connection_credentials: mutable,
  bank_account_links: lockableAppend,
  bank_sync_runs: lockableAppend,
  bank_sources: lockableAppend,
  bank_transactions: lockableAppend,
  booking_documents: mutable,
  bookings: mutable,
  categories: mutable,
  chart_of_accounts: mutable,
  documents: mutable,
  // Files OpenFibu made itself: written once, never changed or removed.
  stored_files: append,
  number_ranges: mutable,
  assets: mutable,
  asset_depreciations: lockableAppend,
  asset_disposals: lockableAppend,
  company_details: mutable,
  contact_addresses: mutable,
  contact_type_links: mutable,
  contacts: mutable,
  invoice_items: mutable,
  // Draft links are mutable; SQL freezes finalized links and original identity.
  invoice_attachments: mutable,
  invoice_payments: lockableAppend,
  invoices: mutable,
  // Unused templates are deleted by the API (template_in_use keeps the rest).
  invoice_templates: mutable,
  person_details: mutable,
  person_roles: mutable,
  reminders: mutable,
  accounting_periods: mutable,
  invoice_corrections: lockableAppend,
  invoice_refunds: append,
  invoice_tax_supplements: append,
  // Draft versions are editable/finalizable; retained commands are insert-only.
  // Neither table has a deletion workflow or a DELETE/TRUNCATE capability.
  invoice_tax_supplement_drafts: lockableAppend,
  invoice_tax_supplement_draft_commands: append,
  invoice_tax_supplement_attempts: append,
  invoice_tax_supplement_outcomes: append,
  invoice_pending_tax_attempts: append,
  invoice_pending_tax_outcomes: append,
  // Annual/filing SHARE locks need UPDATE; immutable triggers reject changes.
  invoice_service_contracts: lockableAppend,
  invoice_service_events: lockableAppend,
  // A deleted draft's request row is marked (deleted_invoice_id), never deleted.
  invoice_required_field_requests: lockableAppend,
  // Retained removal locks these roots; immutable row triggers still reject
  // ordinary UPDATEs. DELETE remains ungranted because removal is a sidecar.
  filing_records: lockableAppend,
  filing_sources: append,
  filing_events: append,
  closing_records: lockableAppend,
  closing_sources: append,
  closing_documents: append,
  closing_events: append,
  // SHARE source locks need UPDATE; immutable DB triggers still reject edits.
  // DELETE only within an audited draft delete. Deferred SQL guard requires
  // the draft to be gone; ordinary evidence UPDATE/DELETE remains forbidden.
  booking_evidence: mutable,
  booking_capture_policies: lockableAppend,
  booking_capital_classifications: append,
  company_profiles: mutable,
  company_partners: mutable,
  // Posted appropriations and issued receipts are reversed or voided by the
  // API, never deleted; only their drafts are.
  profit_appropriations: mutable,
  profit_appropriation_bookings: mutable,
  booking_spheres: mutable,
  charitable_reserves: mutable,
  donation_receipts: mutable,
  donation_receipt_bookings: mutable,
  community_plans: mutable,
  fee_runs: mutable,
  fee_run_items: mutable,
  deadline_states: mutable,
  closing_items: mutable,
  closing_item_links: mutable,
  closing_inputs: append,
  closing_submissions: append,
};

// Invoker-rights helpers used by actual triggers and business SQL. Trigger
// invocation does not require an EXECUTE grant. Restore is deliberately absent.
export const runtimeFunctions = [
  'va_workflow_delete_active()',
  'va_workflow_archive_reason(uuid,text,uuid)',
  'va_delete_workflow_record(uuid,text,uuid,text)',
  'va_workflow_delete_state(uuid,text,uuid)',
  'booking_acquisition_cost(bookings)',
  'booking_tax_fields(bookings)',
  'booking_tax_context_valid(jsonb)',
  'booking_tax_capture_valid(bookings)',
  'booking_tax_component_plan(bookings)',
  'booking_tax_components_valid(bookings)',
  'journal_lock_tenant(uuid)',
  'journal_protected_draft(bookings)',
  'journal_source_ready(bookings)',
  'journal_booking_json(bookings)',
  'journal_disposal_booking_json(bookings)',
  'journal_period_lock_transition(bookings,bookings)',
  'va_workflow_table(text)',
  'va_workflow_kind(text)',
  'va_workflow_is_removed(uuid,text,uuid)',
  'va_workflow_invoice_issued(uuid,jsonb)',
  'va_workflow_protected(uuid,regclass,jsonb,text[])',
  'va_workflow_delete_reason(uuid,text,uuid)',
  'va_workflow_removal_state(uuid,text,uuid)',
  'va_withdraw_imported_booking(uuid,text,uuid,text)',
  'va_restore_workflow_record(uuid,text,uuid,text)',
  'invoice_payment_terms_valid(jsonb,boolean)',
  'monthly_service_ratio(bigint,bigint,bigint)',
  'monthly_service_pair(text,text,text,text,bigint)',
  'journal_restore_allowed()',
  'filing_lock(uuid,text,text)',
  'asset_validate_plan(assets)',
  'closing_canonical_json(jsonb)',
  'closing_extra_sources(uuid,integer)',
  'closing_lock_sources()',
  'closing_live_sources(uuid,integer)',
  'closing_capture_sources(uuid,integer)',
  'closing_monthly_report(uuid,integer)',
  'closing_capture_reviewed(bookings)',
  'closing_lock(uuid,integer)',
  'asset_disposal_values(assets,date)',
  'asset_disposal_snapshot(uuid,uuid,uuid,uuid)',
  'masterdata_referenced(regclass,uuid)',
  'masterdata_bank_number_used(uuid,text)',
  'booking_evidence_snapshot(bookings)',
  'booking_evidence_owner(uuid,text)',
  'booking_evidence_generated(bookings)',
  'booking_evidence_valid(booking_evidence)',
  'booking_evidence_status(bookings)',
  'booking_bank_lifecycle(bookings,date)',
  'capital_classification_eligible(bookings)',
  'capital_classification_snapshot(bookings,booking_evidence)',
  'capital_classification_valid(booking_capital_classifications)',
];

export function identifier(value: string): string {
  return '"' + value.replaceAll('"', '""') + '"';
}
const userSchema = "n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'";

/** Read-only preflight. Do not try to repair dangerous credentials at boot. */
export async function assertRuntimeRole(
  client: PoolClient,
  target?: string,
): Promise<void> {
  const identity = (
    await client.query<{ role: string; session: string }>(
      'SELECT current_user AS role, session_user AS session',
    )
  ).rows[0];
  const role = target ?? identity.role;
  const fail = (reason: string): never => {
    throw new Error(`unsafe_runtime_database_role: ${reason}`);
  };
  if (!target && identity.role !== identity.session) fail('role_switch');
  const roles = await client.query(
    `SELECT oid, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
     FROM pg_roles WHERE rolname=$1`,
    [role],
  );
  const r = roles.rows[0] as Record<string, unknown> | undefined;
  if (
    !r ||
    [
      'rolsuper',
      'rolcreatedb',
      'rolcreaterole',
      'rolreplication',
      'rolbypassrls',
    ].some((k) => r[k])
  )
    fail('role_attributes');
  const oid = r!.oid;
  // Reject even NOINHERIT/SET-only memberships. They can become effective after
  // SET ROLE and include predefined roles such as pg_write_all_data.
  if (
    (await client.query('SELECT 1 FROM pg_auth_members WHERE member=$1', [oid]))
      .rowCount
  )
    fail('role_membership');
  const database = (
    await client.query(
      `SELECT datdba=$1 AS owned,
       has_database_privilege($2,current_database(),'CREATE') AS create,
       has_database_privilege($2,current_database(),'TEMP') AS temp
     FROM pg_database WHERE datname=current_database()`,
      [oid, role],
    )
  ).rows[0] as Record<string, boolean>;
  if (Object.values(database).some(Boolean))
    fail('database_owner_create_or_temp');
  const schemas = await client.query(
    `SELECT n.nspname FROM pg_namespace n WHERE ${userSchema} AND
      (n.nspowner=$1 OR has_schema_privilege($2,n.oid,'CREATE') OR
       has_schema_privilege($2,n.oid,'USAGE WITH GRANT OPTION'))`,
    [oid, role],
  );
  if (schemas.rowCount) fail('schema_owner_or_unsafe_grants');
  if (
    (
      await client.query(
        `SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
    WHERE ${userSchema} AND t.typowner=$1`,
        [oid],
      )
    ).rowCount
  )
    fail('type_owner');
  const tables = await client.query<{
    oid: number;
    relname: string;
    nspname: string;
    relowner: number;
    relkind: string;
  }>(
    `SELECT c.oid,c.relname,n.nspname,c.relowner,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE ${userSchema} AND c.relkind IN ('r','p','v','m','f','S')`,
  );
  const catalog = new Set(
    tables.rows.filter((t) => t.nspname === 'public').map((t) => t.relname),
  );
  // The predecessor ledger exists only on historical installations.
  if (
    Object.keys(runtimeTables).some(
      (name) => name !== '__vibeaccounting_migrations' && !catalog.has(name),
    )
  )
    fail('missing_runtime_table');
  const serverVersion = Number(
    (await client.query('SHOW server_version_num')).rows[0].server_version_num,
  );
  const tablePrivileges = [
    'SELECT',
    'INSERT',
    'UPDATE',
    'DELETE',
    'TRUNCATE',
    'REFERENCES',
    'TRIGGER',
    ...(serverVersion >= 170000 ? ['MAINTAIN'] : []),
  ];
  for (const table of tables.rows) {
    if (table.relowner === oid) fail('object_owner');
    if (table.relkind === 'S') {
      if (
        (
          await client.query(
            "SELECT has_sequence_privilege($1,$2::oid,'USAGE,SELECT,UPDATE') AS unsafe",
            [role, table.oid],
          )
        ).rows[0].unsafe
      )
        fail(`sequence_grants:${table.relname}`);
      continue;
    }
    const allowed =
      table.nspname === 'public' ? (runtimeTables[table.relname] ?? []) : [];
    const privileges = (
      await client.query<{
        privilege: string;
        present: boolean;
        grantable: boolean;
      }>(
        `SELECT privilege,has_table_privilege($1,$2::oid,privilege) AS present,
       has_table_privilege($1,$2::oid,privilege || ' WITH GRANT OPTION') AS grantable
       FROM unnest($3::text[]) privilege`,
        [role, table.oid, tablePrivileges],
      )
    ).rows;
    if (
      privileges.some(
        (p) => p.grantable || (p.present && !allowed.includes(p.privilege)),
      )
    )
      fail(`table_grants:${table.relname}`);
    if (
      allowed.some(
        (p) =>
          !privileges.some(
            (actual) => actual.privilege === p && actual.present,
          ),
      )
    )
      fail(`missing_table_grant:${table.relname}`);
    // Column grants can exist without their table-level equivalent.
    if (
      (
        await client.query(
          `SELECT 1 FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) acl
       WHERE a.attrelid=$1 AND acl.grantee IN (0,$2) AND
         (acl.is_grantable OR NOT acl.privilege_type=ANY($3::text[]))`,
          [table.oid, oid, allowed],
        )
      ).rowCount
    )
      fail(`column_grants:${table.relname}`);
  }
  const routines = await client.query<{
    identity: string;
    owner: number;
    definer: boolean;
    executable: boolean;
    grantable: boolean;
  }>(
    `SELECT p.oid::regprocedure::text AS identity,p.proowner AS owner,p.prosecdef AS definer,
      has_function_privilege($1,p.oid,'EXECUTE') AS executable,
      has_function_privilege($1,p.oid,'EXECUTE WITH GRANT OPTION') AS grantable
     FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE ${userSchema}`,
    [role],
  );
  for (const routine of routines.rows) {
    const approved = runtimeFunctions.includes(routine.identity);
    if (
      routine.owner === oid ||
      routine.grantable ||
      (routine.executable && (routine.definer || !approved))
    )
      fail(`function_grants:${routine.identity}`);
    if (approved && !routine.executable)
      fail(`missing_function_grant:${routine.identity}`);
  }
  // PostgreSQL 15+ can separately delegate this superuser-only SET capability.
  if (
    (
      await client.query(
        "SELECT has_parameter_privilege($1,'session_replication_role','SET') AS unsafe",
        [role],
      )
    ).rows[0].unsafe
  )
    fail('replication_role_set');
  if (
    (
      await client.query(
        `SELECT 1 FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
     WHERE a.grantee IN (0,$1) AND (a.is_grantable OR d.defaclobjtype <> 'f' OR a.grantee=$1)`,
        [oid],
      )
    ).rowCount
  )
    fail('default_grants');
}

export async function assertOperatorRole(client: PoolClient): Promise<void> {
  const rows =
    await client.query(`SELECT 1 FROM pg_roles r JOIN pg_database d ON d.datname=current_database()
    WHERE r.rolname=current_user AND current_user=session_user AND NOT r.rolsuper
      AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication AND NOT r.rolbypassrls
      AND d.datdba=r.oid AND current_schema()='public'
      AND pg_has_role(current_user,(SELECT nspowner FROM pg_namespace WHERE nspname='public'),'MEMBER')
      AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind IN ('r','p','S','v','m','f') AND c.relowner<>r.oid)`);
  if (rows.rowCount !== 1) throw new Error('operator_database_owner_required');
}

/** Dedicated application DB only. Revokes PUBLIC rights before precise grants. */
export async function grantRuntimeRole(
  client: PoolClient,
  role: string,
): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query('SET LOCAL search_path TO public, pg_catalog, pg_temp');
    await assertOperatorRole(client);
    const exists = await client.query(
      'SELECT 1 FROM pg_roles WHERE rolname=$1 AND rolname<>current_user',
      [role],
    );
    if (exists.rowCount !== 1)
      throw new Error('distinct_existing_runtime_role_required');
    const target = identifier(role);
    const database = identifier(
      (await client.query('SELECT current_database() AS name')).rows[0]
        .name as string,
    );
    await client.query(
      `REVOKE ALL ON DATABASE ${database} FROM PUBLIC, ${target}`,
    );
    await client.query(`GRANT CONNECT ON DATABASE ${database} TO ${target}`);
    await client.query(`REVOKE ALL ON SCHEMA public FROM PUBLIC, ${target}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${target}`);
    await client.query(
      `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, ${target}`,
    );
    await client.query(
      `REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, ${target}`,
    );
    await client.query(
      `REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, ${target}`,
    );
    for (const kind of ['TABLES', 'SEQUENCES', 'FUNCTIONS'])
      await client.query(
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ${kind} FROM PUBLIC, ${target}`,
      );
    // PUBLIC's default function EXECUTE is global, not schema-local.
    await client.query(
      `ALTER DEFAULT PRIVILEGES REVOKE ALL ON FUNCTIONS FROM PUBLIC, ${target}`,
    );
    for (const [table, rights] of Object.entries(runtimeTables)) {
      if (
        table === '__vibeaccounting_migrations' &&
        !(
          await client.query(
            "SELECT to_regclass('public.__vibeaccounting_migrations') IS NOT NULL AS present",
          )
        ).rows[0].present
      )
        continue;
      await client.query(
        `GRANT ${rights.join(', ')} ON TABLE public.${identifier(table)} TO ${target}`,
      );
    }
    for (const routine of runtimeFunctions)
      await client.query(
        `GRANT EXECUTE ON FUNCTION public.${routine} TO ${target}`,
      );
    await assertRuntimeRole(client, role);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
