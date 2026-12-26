/**
 * Gemeinsame Export-Infrastruktur für den GoBD-Z3-Export (`GET /v1/export/z3`):
 * Allowlist der Fach-Tabellen (fail-closed), Migrationsdateien, Originalbelege.
 *
 * Auth-Tabellen (user, session, account, verification, api_tokens, OAuth) und die
 * Migration-Tracker werden strikt ausgeschlossen.
 */
import { createHash } from 'node:crypto';
import {
  recognizeMigrationLineage,
  type MigrationLedgerRow,
  type MigrationFile,
} from '../database/migration-lineage';
import { readDocumentOriginal } from '../documents/document-storage';

/** Auth-/Infra-Tabellen: nie in Backup oder Z3 (P0-02/P0-09). */
export const EXCLUDED_TABLES: ReadonlySet<string> = new Set([
  'user',
  'session',
  'account',
  'verification',
  'api_tokens',
  // Keys, app registrations and grants of the OAuth login for /mcp.
  'jwks',
  'oauth_client',
  'oauth_resource',
  'oauth_client_resource',
  'oauth_refresh_token',
  'oauth_access_token',
  'oauth_consent',
  'oauth_client_assertion',
  // Repeat protection of /mcp writes. The written records are exported.
  'mcp_requests',
  // Encrypted FinTS login/PIN. Never exported; a restore requires re-entry.
  'bank_connection_credentials',
  // Registration admission is auth policy, not financial backup data. Restore
  // leaves registration closed until the owner deliberately configures it.
  'tenant_settings',
  '__vibeaccounting_migrations',
  '__drizzle_migrations',
]);

/** These two reference catalogs are global by schema, never by row fallback. */
export const GLOBAL_CATALOG_TABLES: ReadonlySet<string> = new Set([
  'asset_categories',
  'tax_keys',
]);

/**
 * Feste FK-Abhängigkeiten (Kind → Eltern) für den Fall, dass der
 * information_schema-Graph Lücken hat (FKs ohne Constraint-Namen aus
 * Migrations-DO-Blöcken). Reihenfolge = Restore-Reihenfolge-Grundgerüst.
 */
export const BACKUP_TABLE_ORDER: readonly string[] = [
  'tenants',
  'chart_of_accounts',
  'categories',
  'bank_accounts',
  'articles',
  'asset_categories',
  'tax_keys',
  'number_ranges',
  'documents',
  'stored_files',
  'bank_connections',
  'bank_account_links',
  'bank_sync_runs',
  'bank_sources',
  'contacts',
  'contact_addresses',
  'company_details',
  'person_details',
  'contact_type_links',
  'person_roles',
  'bookings',
  'bank_transactions',
  'booking_documents',
  'booking_evidence',
  'booking_capture_policies',
  'booking_capital_classifications',
  'accounting_periods',
  'audit_events',
  'assets',
  'asset_depreciations',
  'asset_disposals',
  'invoice_templates',
  'invoices',
  'invoice_items',
  'invoice_attachments',
  'invoice_payments',
  'invoice_corrections',
  'invoice_refunds',
  'invoice_tax_supplements',
  'invoice_tax_supplement_drafts',
  'invoice_tax_supplement_draft_commands',
  'invoice_tax_supplement_attempts',
  'invoice_tax_supplement_outcomes',
  'invoice_pending_tax_attempts',
  'invoice_pending_tax_outcomes',
  'invoice_service_contracts',
  'invoice_service_events',
  'invoice_required_field_requests',
  'closing_records',
  'closing_sources',
  'closing_documents',
  'closing_events',
  'filing_records',
  'filing_sources',
  'filing_events',
  'reminders',
  'company_profiles',
  'company_partners',
  'profit_appropriations',
  'profit_appropriation_bookings',
  'booking_spheres',
  'charitable_reserves',
  'donation_receipts',
  'donation_receipt_bookings',
  'community_plans',
  'fee_runs',
  'fee_run_items',
  'deadline_states',
  'closing_items',
  'closing_item_links',
  'closing_inputs',
  'closing_submissions',
  'workflow_removals',
];

/** Rows that name an issued file, with the copy an older row still carries. */
const ISSUED_FILES = [
  ['invoices', 'pdf_sha256', 'finalized_pdf_b64'],
  ['invoices', 'xml_sha256', 'finalized_xml'],
  ['invoice_corrections', 'pdf_sha256', 'finalized_pdf_b64'],
  ['invoice_corrections', 'xml_sha256', 'finalized_xml'],
  ['invoice_tax_supplements', 'pdf_sha256', 'finalized_pdf_b64'],
  ['donation_receipts', 'pdf_sha256', 'pdf_b64'],
] as const;

/** Issued files that neither their row nor the document storage holds. */
export function missingIssuedFiles(
  data: Record<string, Record<string, unknown>[] | undefined>,
): string[] {
  const stored = new Set((data.stored_files ?? []).map((row) => row.sha256));
  return ISSUED_FILES.flatMap(([table, hash, copy]) =>
    (data[table] ?? [])
      .filter((row) => row[hash] && !row[copy] && !stored.has(row[hash]))
      .map((row) => `${table} ${String(row.id)}`),
  );
}

/**
 * Fachliche Bedeutung einzelner Felder für die Z3-Feldbeschreibung. Alle
 * anderen Felder beschreibt der Datentyp. Die Felder werden unverändert
 * exportiert; eine Wiederherstellung übernimmt sie Wert für Wert.
 */
const MOVED_FILE =
  'Datei als Text aus Zeilen vor der Umstellung auf den Dokumentenspeicher; sonst null.';
export const FIELD_MEANINGS: Readonly<Record<string, string>> = {
  'invoices.pdf_sha256':
    'SHA-256 der ausgestellten PDF; die Datei steht unter ausgestellte_dateien.',
  'invoices.xml_sha256':
    'SHA-256 der ausgestellten XML; die Datei steht unter ausgestellte_dateien.',
  'invoices.finalized_pdf_b64': MOVED_FILE,
  'invoices.finalized_xml': MOVED_FILE,
  'invoice_corrections.pdf_sha256':
    'SHA-256 der Korrektur-PDF; die Datei steht unter ausgestellte_dateien.',
  'invoice_corrections.xml_sha256':
    'SHA-256 der Korrektur-XML; die Datei steht unter ausgestellte_dateien.',
  'invoice_corrections.finalized_pdf_b64': MOVED_FILE,
  'invoice_corrections.finalized_xml': MOVED_FILE,
  'invoice_tax_supplements.pdf_sha256':
    'SHA-256 der Ergänzungs-PDF; die Datei steht unter ausgestellte_dateien.',
  'invoice_tax_supplements.finalized_pdf_b64': MOVED_FILE,
  'donation_receipts.pdf_sha256':
    'SHA-256 der Bestätigung; die Datei steht unter ausgestellte_dateien.',
  'donation_receipts.pdf_b64': MOVED_FILE,
  'booking_evidence.document_sha256':
    'SHA-256 des geprüften Belegs; die Datei steht unter originalbelege.',
  'booking_evidence.content_base64': MOVED_FILE,
  'closing_documents.content_sha256':
    'SHA-256 des Nachweises; die Datei steht unter originalbelege.',
  'closing_documents.content_base64': MOVED_FILE,
  'invoice_service_contracts.content_base64': MOVED_FILE,
  'invoice_service_events.content_base64': MOVED_FILE,
  'documents.counterparty':
    'Gegenpartei laut Beleg (Lieferant oder Kunde), vom Nutzer oder Agenten erfasst; leer, wenn nicht erfasst. Nicht aus info abgeleitet.',
  'documents.total_amount':
    'Bruttobetrag laut Beleg, Maßstab 10000 je Währungseinheit, in documents.currency. Anzeige- und Abgleichsangabe, keine Buchung.',
  'documents.currency':
    'Währung von documents.total_amount (ISO 4217); null, wenn kein Betrag erfasst.',
  'bookings.rationale':
    'Herleitung der Buchung (z. B. Begründung des Agenten, Kursrechnung), getrennt vom Buchungstext notes. Ältere Buchungen: leer, ihre notes bleiben unverändert.',
  'company_profiles.valid_from':
    'Beginn des Unternehmensstands; er gilt bis zum nächsten Stand desselben Mandanten.',
  'company_profiles.legal_form':
    'Schlüssel der Unternehmensform aus dem OpenFibu-Katalog, z. B. ug, gbr, ev.',
  'company_partners.account_digit':
    'Letzte Ziffer der SKR04-Kapitalkonten dieser Person (0 bis 9); null: eigene Konten in accounts oder keine Kapitalkonten.',
  'booking_spheres.sphere':
    'Bereich nach Gemeinnützigkeitsrecht: ideal ideeller Bereich, assets Vermögensverwaltung, purpose Zweckbetrieb, business wirtschaftlicher Geschäftsbetrieb.',
  'contacts.idempotency_key':
    'Technischer Wiederholungsschutz der Anlage (UUID oder null), kein Fachfeld. Bleibt bei Wiederherstellung erhalten, damit eine wiederholte Anfrage keinen zweiten Kontakt anlegt.',
  'articles.idempotency_key':
    'Technischer Wiederholungsschutz der Anlage (UUID oder null), kein Fachfeld. Bleibt bei Wiederherstellung erhalten, damit eine wiederholte Anfrage kein zweites Produkt anlegt.',
};

/**
 * FK-topologische Sortierung (Kahn). Inter-table cycles fail closed;
 * self-FKs are handled by one multi-row INSERT per table.
 */
export function topoSortTables(
  tables: readonly string[],
  deps: ReadonlyMap<string, readonly string[]>,
): string[] {
  const wanted = new Set(tables);
  const indeg = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const t of tables) {
    indeg.set(t, 0);
    children.set(t, []);
  }
  for (const [child, parents] of deps) {
    if (!indeg.has(child)) continue;
    for (const p of parents) {
      if (!wanted.has(p)) continue;
      indeg.set(child, (indeg.get(child) ?? 0) + 1);
      children.get(p)?.push(child);
    }
  }
  const ready = tables
    .filter((t) => (indeg.get(t) ?? 0) === 0)
    .sort((a, b) => (a < b ? -1 : 1));
  const out: string[] = [];
  while (ready.length > 0) {
    const t = ready.shift() as string;
    out.push(t);
    for (const c of (children.get(t) ?? []).sort()) {
      const d = (indeg.get(c) ?? 1) - 1;
      indeg.set(c, d);
      if (d === 0) {
        const at = ready.findIndex((x) => x > c);
        if (at === -1) ready.push(c);
        else ready.splice(at, 0, c);
      }
    }
  }
  const rest = tables.filter((t) => !out.includes(t)).sort();
  if (rest.length)
    throw new Error(`Unsupported inter-table FK cycle: ${rest.join(', ')}`);
  return out;
}

/** A file OpenFibu made itself, named by its hash in the rows. */
export interface BackupStoredFile {
  sha256: string;
  backup_path: string;
  media_type: string;
  bytes: number;
  base64: string;
}

export interface BackupFilePart {
  document_id: string;
  backup_path: string;
  number: string;
  filename: string;
  bytes: number;
  base64: string;
  sha256: string;
}

/** Migration-Dateien in Reihenfolge lesen (P0-09: Schema-Teil). */
export function readMigrationFiles(
  dir: string,
  applied: readonly MigrationLedgerRow[],
): MigrationFile[] {
  return recognizeMigrationLineage(dir, applied).files;
}

/** Datei-Bytes aus dem Upload-Storage (base64 + sha256) — best effort. */
export async function readStoredFile(
  path: string,
): Promise<{ bytes: number; base64: string; sha256: string } | null> {
  if (!path) return null;
  const buf = await readDocumentOriginal(path).catch(() => null);
  if (!buf) return null;
  return {
    bytes: buf.length,
    base64: buf.toString('base64'),
    sha256: createHash('sha256').update(buf).digest('hex'),
  };
}
