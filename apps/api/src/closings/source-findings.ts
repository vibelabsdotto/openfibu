import { sql } from 'drizzle-orm';
import { journalOriginals } from '../bookings/journal-read';
import type { DbExecutor } from '../common/audit';
import type { BookingControls } from '../common/booking-evidence';
import { validInvoiceOriginal } from '../common/invoice-source-evidence';
import { textArray } from '../common/sql-arrays';
import { tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { documentReady } from '../documents/stored-files';
import type { readMonthlyTaxReport } from '../invoices/monthly-services/reporting';

type Row = Record<string, unknown>;
type MonthlyReport = Awaited<ReturnType<typeof readMonthlyTaxReport>>;

export interface SourceFinding {
  code: string;
  action: string;
  ids: string[];
}
export interface SourceFindings {
  findings: SourceFinding[];
  /** Originals reached through the invoice, the payment, the bank line, the
   * reversed entry or the asset, for entries without a document of their own. */
  inherited: Map<string, { documents: string[]; invoices: string[] }>;
}

/** An invoice does not prove that the money arrived. */
const NEEDS_DOCUMENT = new Set([
  'invoice-payment',
  'invoice-overpayment',
  'invoice-vat-transfer',
]);

/** Everything about bookings and originals that keeps a closing from being
 * signed. The work list and the frozen version both ask here, so a point can
 * never show up only after the version was frozen. */
export async function sourceFindings(
  tx: DbExecutor,
  until: string,
  controls: BookingControls,
  monthly: Pick<MonthlyReport, 'sources' | 'blocking_issues'>,
): Promise<SourceFindings> {
  const tenant = tenantId();
  const findings: SourceFinding[] = [];
  const add = (code: string, action: string, ids: Iterable<string>) => {
    const list = [...new Set(ids)];
    if (list.length) findings.push({ code, action, ids: list });
  };

  const journal = (
    await tx.execute(sql`select b.id,b.status,b.posting_kind,b.invoice_id,b.invoice_correction_id
      from bookings b where b.tenant_id=${tenant} and b.type='entry' and b.booking_date<=${until}::date
        and (b.status in ('posted','reversed') or (b.status='draft' and ${workflowRecordFilter('booking', sql`b.id`)}))
      order by b.id`)
  ).rows as Array<{
    id: string;
    status: string;
    posting_kind: string;
    invoice_id: string | null;
    invoice_correction_id: string | null;
  }>;
  const journalIds = new Set(journal.map((b) => b.id));
  const posted = journal.filter((b) => b.status !== 'draft');
  // The balances are cumulative: older gaps still count, later ones do not.
  const relevant = new Set(
    controls.items
      .filter((i) => i.business_date <= until || journalIds.has(i.booking_id))
      .map((i) => i.booking_id),
  );
  for (const issue of controls.blocking_issues)
    add(
      issue.code,
      issue.action,
      issue.ids.filter((id) => relevant.has(id)),
    );
  for (const reason of new Set(monthly.blocking_issues.map((i) => i.reason)))
    add(
      reason,
      'Bei einer Monatsrechnung fehlt der Abschluss der Leistung oder ihr Original. Öffne die Rechnung und trage es nach.',
      monthly.blocking_issues
        .filter((i) => i.reason === reason)
        .map((i) => i.invoice_id),
    );

  const originals = await journalOriginals(
    tx,
    tenant,
    posted.map((b) => b.id),
  );
  const documents = (
    await tx.execute(sql`with wanted as (
        select l.document_id as id from booking_documents l where l.tenant_id=${tenant} and l.booking_id=any(${textArray(posted.map((b) => b.id))}::uuid[])
        union select e.document_id from booking_evidence e where e.tenant_id=${tenant} and e.booking_id=any(${textArray([...relevant])}::uuid[])
        union select unnest(${textArray([
          ...monthly.sources.flatMap((source) =>
            [source.contract, ...source.events].map((row) =>
              String((row as unknown as { document_id: string }).document_id),
            ),
          ),
        ])}::uuid[])
        union select unnest(${textArray([...new Set([...originals.values()].flatMap((o) => o.documents))])}::uuid[]))
      select w.id,d.path,d.content_sha256,d.bytes,${workflowRecordFilter('document', sql`w.id`)} as active
      from wanted w left join documents d on d.tenant_id=${tenant} and d.id=w.id`)
  ).rows as Array<{
    id: string;
    path: unknown;
    content_sha256: unknown;
    bytes: unknown;
    active: boolean;
  }>;
  const usable = new Set(
    documents.filter((d) => d.active && documentReady(d)).map((d) => d.id),
  );
  add(
    'source_original_invalid',
    'Bei einem Beleg fehlt die Datei oder er ist archiviert. Lade die Datei neu hoch und verknüpfe sie mit der Buchung.',
    documents.map((d) => d.id).filter((id) => !usable.has(id)),
  );

  const values = (key: 'invoice_id' | 'invoice_correction_id') =>
    posted.flatMap((b) => (b[key] ? [b[key]] : []));
  const inheritedInvoices = [...originals.values()].flatMap((o) => o.invoices);
  const rows = async (
    table: 'invoices' | 'invoice_corrections',
    ids: string[],
  ) =>
    ids.length
      ? (
          (
            await tx.execute(
              sql`select to_jsonb(i)-array['finalized_pdf_b64','finalized_xml'] as row
                from ${sql.identifier(table)} i where i.tenant_id=${tenant} and i.id=any(${textArray([...new Set(ids)])}::uuid[])`,
            )
          ).rows as Array<{ row: Row }>
        ).map((r) => r.row)
      : [];
  const corrections = await rows('invoice_corrections', [
    ...values('invoice_correction_id'),
    ...inheritedInvoices,
  ]);
  const invoices = new Map(
    (
      await rows('invoices', [
        ...values('invoice_id'),
        ...inheritedInvoices,
        ...corrections.map((c) => String(c.original_invoice_id)),
        ...monthly.sources.map((source) => String(source.contract.invoice_id)),
      ])
    ).map((i) => [String(i.id), i]),
  );
  const issued = new Set(
    [...invoices.values()]
      .filter((i) => validInvoiceOriginal(i))
      .map((i) => String(i.id)),
  );
  for (const correction of corrections) {
    const original = invoices.get(String(correction.original_invoice_id));
    if (
      original &&
      issued.has(String(original.id)) &&
      validInvoiceOriginal(correction, original)
    )
      issued.add(String(correction.id));
  }
  add(
    'invoice_original_invalid',
    'Bei einer Rechnung oder Korrektur fehlt die gespeicherte Datei. Öffne sie und prüfe das Original.',
    [
      ...values('invoice_id'),
      ...values('invoice_correction_id'),
      ...monthly.sources.map((source) => String(source.contract.invoice_id)),
    ].filter((id) => !issued.has(id)),
  );

  const inherited: SourceFindings['inherited'] = new Map();
  const missing: string[] = [];
  const reported = new Set(
    findings.find((f) => f.code === 'booking_evidence_missing')?.ids ?? [],
  );
  for (const booking of posted) {
    const found = originals.get(booking.id);
    const own = {
      documents: (found?.documents ?? []).filter((id) => usable.has(id)),
      invoices: (found?.invoices ?? []).filter((id) => issued.has(id)),
    };
    inherited.set(booking.id, own);
    const enough = NEEDS_DOCUMENT.has(booking.posting_kind)
      ? own.documents.length > 0
      : own.documents.length + own.invoices.length > 0;
    if (!enough && !reported.has(booking.id)) missing.push(booking.id);
  }
  add(
    'source_original_missing',
    'Zu einer Buchung fehlt der Beleg. Verknüpfe das Original oder einen Eigenbeleg, bei einem Zahlungseingang den Bankumsatz.',
    missing,
  );
  return { findings, inherited };
}
