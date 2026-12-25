import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import { isDeepStrictEqual } from 'node:util';
import PDFDocument from 'pdfkit';
import { emailConfig, sendEmail } from '../common/ses';
import { textArray } from '../common/sql-arrays';
import {
  assertCompletedOriginal,
  assertCompletedPdfScope,
  type ConcretePeriod,
} from './invoice-lifecycle-policy';
import {
  resolveRecipient,
  resolveCopies,
  allowFreeRecipientsFromEnv,
  emailDailyLimitFromEnv,
  INVOICE_COPY_LIMIT,
} from '../emails/email-policy';
import { replyToAddress } from '../emails/audited-email';
import { DatabaseService } from '../database/database.service';
import { currentTenant, tenantId } from '../common/tenant';
import { assertWorkflowRecordActive } from '../common/workflow-removal';
import { writeAudit, type DbExecutor } from '../common/audit';
import {
  berlinDate,
  sellerNumbers,
  SMALL_INVOICE_GROSS,
  TAX_NUMBER_RE,
  VAT_ID_RE,
  assertIssuedPdf,
  type PdfInvoiceSource,
} from './pdf-invoice-policy';
import type {
  BatchFinalizeTaxSupplementsDto,
  BatchSendTaxSupplementsDto,
  CreateTaxSupplementDto,
  CreateTaxSupplementDraftDto,
  UpdateTaxSupplementDraftDto,
  FinalizeTaxSupplementDraftDto,
  SendTaxSupplementDto,
} from './tax-supplements.dto';
import { supplementAccepted } from './tax-completion-query';
import { workflowRecordFilter } from '../common/workflow-removal';

import {
  isMonthlyInvoice,
  assertRegisteredMonthlyOriginal,
} from './monthly-lifecycle';
import {
  openIssuedFile,
  recordFiles,
  storeFile,
} from '../documents/stored-files';
import { columnsExcept } from '../common/sql-columns';
import { invoices } from '../db/sales';
import { invoiceTaxSupplements } from '../db/invoice-tax-supplements';

/** The rows without the file copies older versions put into them. */
const invoiceColumns = columnsExcept(invoices, [
  'finalized_xml',
  'finalized_pdf_b64',
]);
const supplementColumns = columnsExcept(invoiceTaxSupplements, [
  'finalized_pdf_b64',
]);

interface Original extends PdfInvoiceSource {
  pending_tax?: { service_scope?: unknown; mode?: unknown } | null;
  id: string;
  number: string;
  status: string;
}
interface SupplementRow extends CreateTaxSupplementDto {
  id: string;
  invoice_id: string;
  original_number: string;
  original_issue_date: string;
  original_pdf_sha256: string;
  issue_date: string;
  created_by: string;
  created_at: string;
  pdf_sha256: string;
  voluntary: boolean;
}
export interface TaxSupplementDraft {
  id: string;
  invoice_id: string;
  original_number: string;
  original_issue_date: string;
  original_pdf_sha256: string;
  kind: 'tax_number' | 'vat_id';
  value: string;
  reason: string;
  number_assignment_confirmed: boolean;
  voluntary: boolean;
  status: 'draft' | 'finalized';
  version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  finalized_supplement_id: string | null;
  issue_date: string | null;
  pdf_sha256: string | null;
}
type DraftOperation = 'create' | 'update' | 'finalize';
interface DraftCommand {
  idempotency_key: string;
  operation: DraftOperation;
  draft: TaxSupplementDraft;
  supplement_id: string | null;
}
interface DraftCommandRow {
  invoice_id: string;
  draft_id: string;
  operation: DraftOperation;
  request: Record<string, unknown>;
  outcome: DraftCommand;
}
export type DeliveryStatus =
  'not_sent' | 'sending' | 'smtp_accepted' | 'failed' | 'unknown';
/** Why an invoice is listed as open. Read model only; no write depends on it. */
export type OpenTaxSupplementState =
  | 'needs_supplement'
  | 'draft_open'
  | 'needs_transmission'
  | 'transmission_unknown';
export interface OpenTaxSupplement {
  invoice_id: string;
  number: string;
  issue_date: string;
  customer: string | null;
  gross_total: number | null;
  recipient: string | null;
  completion_due_date: string | null;
  state: OpenTaxSupplementState;
  draft_id: string | null;
  supplement_id: string | null;
  delivery_status: DeliveryStatus;
}
export interface TaxSupplementBatchResult {
  invoice_id: string;
  number: string | null;
  /** ok: written now; already_done: nothing to write; unclear: state unknown, read again. */
  outcome: 'ok' | 'already_done' | 'error' | 'unclear';
  error: string | null;
  supplement_id: string | null;
  delivery_status: DeliveryStatus | null;
  to: string | null;
}
/** Per-invoice step keys derived from one batch key, so a repeated batch replays every step. */
export function taxSupplementBatchKey(
  key: string,
  invoiceId: string,
  step: string,
): string {
  const hex = createHash('sha256')
    .update(
      `tax-supplement-batch:${key.toLowerCase()}:${invoiceId.toLowerCase()}:${step}`,
    )
    .digest('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
function batchIds(ids: string[]): string[] {
  if (!Array.isArray(ids) || ids.some((id) => !isUUID(id)))
    throw new BadRequestException({ error: 'invalid_tax_supplement' });
  return [...new Set(ids.map((id) => id.toLowerCase()))];
}
interface AttemptRow {
  id: string;
  idempotency_key: string;
  recipient: string;
  cc: string[] | null;
  bcc: string[] | null;
  started_at: string;
  status: Exclude<DeliveryStatus, 'not_sent'>;
  finished_at: string | null;
}
export function assertSupplementOwner(): void {
  if (currentTenant().role !== 'owner')
    throw new ForbiddenException({ error: 'owner_only' });
}
function validateInput(
  dto: CreateTaxSupplementDraftDto,
  requireConfirmation = true,
): void {
  if (
    !dto ||
    !['tax_number', 'vat_id'].includes(dto.kind) ||
    typeof dto.value !== 'string' ||
    !(dto.kind === 'tax_number' ? TAX_NUMBER_RE : VAT_ID_RE).test(dto.value) ||
    typeof dto.reason !== 'string' ||
    dto.reason.trim().length < 10 ||
    dto.reason.length > 2000 ||
    typeof dto.number_assignment_confirmed !== 'boolean' ||
    (requireConfirmation && dto.number_assignment_confirmed !== true) ||
    !isUUID(dto.idempotency_key)
  ) {
    throw new BadRequestException({ error: 'invalid_tax_supplement' });
  }
}
function validateVersion(version: number): void {
  if (!Number.isSafeInteger(version) || version < 1)
    throw new BadRequestException({ error: 'invalid_tax_supplement' });
}
function draftPayload(
  dto: CreateTaxSupplementDraftDto,
): Record<string, unknown> {
  return {
    kind: dto.kind,
    value: dto.value,
    reason: dto.reason,
    number_assignment_confirmed: dto.number_assignment_confirmed,
  };
}
function domainError(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const response = error.getResponse();
  return typeof response === 'object' &&
    response !== null &&
    'error' in response
    ? String(response.error)
    : undefined;
}
/** Render only these known fields. Never serialize either arbitrary snapshot. */
function partyLines(party: Record<string, unknown>): string[] {
  return ['name', 'street', 'zip', 'city', 'country']
    .map((key) =>
      typeof party[key] === 'string' ? party[key].slice(0, 500) : '',
    )
    .filter(Boolean);
}
export function taxSupplementPdfText(
  original: Original,
  supplement: Pick<
    TaxSupplementDraft,
    'id' | 'kind' | 'value' | 'issue_date' | 'reason' | 'voluntary'
  >,
  draft = false,
): string[] {
  return [
    'Ergänzung zur Rechnung',
    ...(draft ? ['ENTWURF – NICHT AUSGESTELLT'] : []),
    `Rechnung ${original.number} vom ${original.issue_date}`,
    `Ergänzungsbeleg ${supplement.id}`,
    ...(!draft ? [`Ausgestellt am ${supplement.issue_date}`] : []),
    'Rechnungsaussteller',
    ...partyLines(original.seller_snapshot),
    'Rechnungsempfänger',
    ...partyLines(original.buyer_snapshot),
    `${supplement.kind === 'tax_number' ? 'Steuernummer' : 'USt-IdNr.'} des Rechnungsausstellers: ${supplement.value}`,
    supplement.voluntary
      ? 'Freiwillige Ergänzung. Diese Nummer war im unterstützten Rechnungsfall keine fehlende Pflichtangabe.'
      : 'Ergänzung der im Original fehlenden steuerlichen Pflichtangabe.',
    `Grund: ${supplement.reason}`,
    'Alle übrigen Angaben der ursprünglichen Rechnung bleiben unverändert. Dieser Beleg begründet keinen neuen Zahlungsanspruch. Zusammen mit der ursprünglichen Rechnung aufbewahren.',
    `SHA-256 des archivierten Rechnungs-PDF: ${original.pdf_sha256}`,
  ];
}
async function renderPdf(lines: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 48,
      info: { Title: 'Ergänzung zur Rechnung', Author: 'OpenFibu' },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    for (const [index, line] of lines.entries()) {
      doc.fontSize(index === 0 ? 20 : 10).text(line, { lineGap: 4 });
      doc.moveDown(0.35);
    }
    doc.end();
  });
}
@Injectable()
export class TaxSupplementsService {
  private readonly logger = new Logger(TaxSupplementsService.name);
  constructor(private readonly database: DatabaseService) {}
  private async original(
    id: string,
    tx: DbExecutor = this.database.db,
    lock = false,
  ): Promise<Original> {
    if (!isUUID(id)) throw new NotFoundException({ error: 'not_found' });
    const result = await tx.execute(
      sql`select ${invoiceColumns} from invoices where tenant_id=${tenantId()} and id=${id} ${lock ? sql`for update` : sql``}`,
    );
    const original = result.rows[0] as Original | undefined;
    if (!original) throw new NotFoundException({ error: 'not_found' });
    return original;
  }
  private async assertOriginalScope(
    tx: DbExecutor,
    original: Original,
    checkDeadline = true,
  ) {
    if (
      original.pending_tax?.service_scope === 'monthly_services' ||
      (await isMonthlyInvoice(tx, original.id))
    ) {
      await assertRegisteredMonthlyOriginal(
        tx,
        original,
        undefined,
        checkDeadline,
      );
    } else {
      const items =
        await tx.execute(sql`select service_period_start, service_period_end
        from invoice_items where tenant_id=${tenantId()} and invoice_id=${original.id}`);
      assertCompletedOriginal(original, items.rows as ConcretePeriod[]);
      assertCompletedPdfScope(
        original,
        items.rows as ConcretePeriod[],
        checkDeadline,
      );
    }
  }
  private async archived(
    invoiceId: string,
    id: string,
    tx: DbExecutor = this.database.db,
  ): Promise<SupplementRow> {
    if (!isUUID(id)) throw new NotFoundException({ error: 'not_found' });
    const result = await tx.execute(
      sql`select ${supplementColumns} from invoice_tax_supplements where tenant_id=${tenantId()} and invoice_id=${invoiceId} and id=${id}`,
    );
    const row = result.rows[0] as SupplementRow | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return row;
  }
  private async attempts(
    invoiceId: string,
    id: string,
    tx: DbExecutor = this.database.db,
  ): Promise<AttemptRow[]> {
    const result =
      await tx.execute(sql`select a.id,a.idempotency_key,a.recipient,a.cc,a.bcc,a.started_at,o.finished_at,
      coalesce(o.status,case when a.started_at < clock_timestamp()-interval '60 seconds' then 'unknown' else 'sending' end) status
      from invoice_tax_supplement_attempts a left join invoice_tax_supplement_outcomes o on o.tenant_id=a.tenant_id and o.attempt_id=a.id
      where a.tenant_id=${tenantId()} and a.invoice_id=${invoiceId} and a.supplement_id=${id} order by a.started_at,a.id`);
    return result.rows as AttemptRow[];
  }
  private async response(row: SupplementRow) {
    const attempts = await this.attempts(row.invoice_id, row.id);
    const deliveryStatus: DeliveryStatus =
      attempts.at(-1)?.status ?? 'not_sent';
    return {
      id: row.id,
      invoice_id: row.invoice_id,
      original_number: row.original_number,
      original_issue_date: row.original_issue_date,
      original_pdf_sha256: row.original_pdf_sha256,
      kind: row.kind,
      value: row.value,
      reason: row.reason,
      issue_date: row.issue_date,
      created_by: row.created_by,
      created_at: row.created_at,
      pdf_sha256: row.pdf_sha256,
      voluntary: row.voluntary,
      status: 'finalized' as const,
      delivery_status: deliveryStatus,
      send_attempts: attempts.map((a) => ({
        idempotency_key: a.idempotency_key,
        to: a.recipient,
        cc: a.cc ?? [],
        bcc: a.bcc ?? [],
        started_at: a.started_at,
        status: a.status,
        finished_at: a.finished_at,
      })),
    };
  }
  async list(invoiceId: string) {
    await this.original(invoiceId);
    const result = await this.database.db.execute(
      sql`select ${supplementColumns} from invoice_tax_supplements where tenant_id=${tenantId()} and invoice_id=${invoiceId} order by created_at,id`,
    );
    return Promise.all(
      (result.rows as unknown as SupplementRow[]).map((row) =>
        this.response(row),
      ),
    );
  }
  async get(invoiceId: string, id: string) {
    await this.original(invoiceId);
    return this.response(await this.archived(invoiceId, id));
  }
  async getPdf(invoiceId: string, id: string) {
    const original = await this.original(invoiceId);
    const row = await this.archived(invoiceId, id);
    if (
      row.original_pdf_sha256 !== original.pdf_sha256 ||
      row.original_number !== original.number ||
      row.original_issue_date !== original.issue_date
    )
      throw new ConflictException({ error: 'tax_supplement_original_corrupt' });
    return {
      buffer: await openIssuedFile(this.database.db, 'tax_supplement_pdf', id),
      filename: `Rechnung-Ergaenzung-${row.id}.pdf`,
      sha256: row.pdf_sha256,
    };
  }
  async send(invoiceId: string, id: string, dto: SendTaxSupplementDto) {
    assertSupplementOwner();
    if (!dto || !isUUID(dto.idempotency_key))
      throw new BadRequestException({ error: 'invalid_idempotency_key' });
    const actor = currentTenant().email;
    const reservation = await this.database.transaction(async (tx) => {
      await assertWorkflowRecordActive(tx, 'invoice', invoiceId);
      // The same tenant quota and lock as ordinary invoice send.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`invoice-email:${tenantId()}`},0))`,
      );
      const original = await this.original(invoiceId, tx, true);
      if (original.pending_tax?.service_scope === 'monthly_services')
        await assertRegisteredMonthlyOriginal(tx, original);
      const supplement = await this.archived(invoiceId, id, tx);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`tax-supplement-send:${tenantId()}:${id}`},0))`,
      );
      const attempts = await this.attempts(invoiceId, id, tx);
      const known = await tx.execute(
        sql`select invoice_id,supplement_id from invoice_tax_supplement_attempts where tenant_id=${tenantId()} and idempotency_key=${dto.idempotency_key}`,
      );
      if (known.rows.length) {
        const prior = known.rows[0] as {
          invoice_id: string;
          supplement_id: string;
        };
        if (
          prior.invoice_id !== original.id ||
          prior.supplement_id !== supplement.id
        )
          throw new ConflictException({ error: 'idempotency_conflict' });
        const attempt = attempts.find(
          (a) =>
            a.idempotency_key.toLowerCase() ===
            dto.idempotency_key.toLowerCase(),
        );
        const requestedTo =
          dto.to?.trim() ||
          (typeof original.buyer_snapshot.email === 'string'
            ? original.buyer_snapshot.email.trim()
            : '');
        if (!attempt || attempt.recipient !== requestedTo)
          throw new ConflictException({ error: 'idempotency_conflict' });
        // Replays compare the full effective copy payload, never just `to`.
        const replay = resolveCopies({
          cc: dto.cc,
          bcc: dto.bcc,
          buyerEmail: original.buyer_snapshot.email,
          to: attempt.recipient,
          allowFree: true,
          limit: INVOICE_COPY_LIMIT,
        });
        if (
          JSON.stringify(replay.cc) !== JSON.stringify(attempt.cc ?? []) ||
          JSON.stringify(replay.bcc) !== JSON.stringify(attempt.bcc ?? [])
        )
          throw new ConflictException({ error: 'idempotency_conflict' });
        return null; // A lost response never causes another provider submission.
      }
      if (attempts.some((a) => a.status !== 'failed'))
        throw new ConflictException({ error: 'tax_supplement_send_blocked' });
      const config = emailConfig();
      if (
        !['final', 'sent', 'partial', 'paid', 'overdue'].includes(
          original.status,
        ) ||
        original.invoice_format !== 'pdf'
      )
        throw new BadRequestException({
          error: 'tax_supplement_unsupported_original',
        });
      await this.assertOriginalScope(tx, original);
      if (
        supplement.original_pdf_sha256 !== original.pdf_sha256 ||
        supplement.original_number !== original.number ||
        supplement.original_issue_date !== original.issue_date
      )
        throw new ConflictException({
          error: 'tax_supplement_original_corrupt',
        });
      const to = resolveRecipient({
        requestedTo: dto.to,
        buyerEmail: original.buyer_snapshot.email,
        allowFree: allowFreeRecipientsFromEnv(process.env),
      });
      const copies = resolveCopies({
        cc: dto.cc,
        bcc: dto.bcc,
        buyerEmail: original.buyer_snapshot.email,
        to,
        allowFree: allowFreeRecipientsFromEnv(process.env),
        limit: INVOICE_COPY_LIMIT,
      });
      const used = await tx.execute(
        sql`select count(*) count from audit_events where tenant_id=${tenantId()} and action='invoice.send_attempt' and occurred_at >= (date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')`,
      );
      if (
        Number((used.rows[0] as { count: string }).count) >=
        emailDailyLimitFromEnv(process.env)
      )
        throw new HttpException({ error: 'email_daily_limit' }, 429);
      const attempt = randomUUID();
      await tx.execute(
        sql`insert into invoice_tax_supplement_attempts(id,tenant_id,invoice_id,supplement_id,idempotency_key,recipient,cc,bcc,created_by) values(${attempt},${tenantId()},${invoiceId},${id},${dto.idempotency_key},${to},${textArray(copies.cc)},${textArray(copies.bcc)},${actor})`,
      );
      await writeAudit(tx, {
        actor,
        action: 'invoice.send_attempt',
        entity: 'invoice_tax_supplement',
        entityId: id,
        after: {
          provider: 'ses',
          attempt,
          to,
          ...(copies.cc.length ? { cc: copies.cc } : {}),
          ...(copies.bcc.length ? { bcc: copies.bcc } : {}),
          invoice_id: invoiceId,
          pdf_sha256: supplement.pdf_sha256,
          original_pdf_sha256: original.pdf_sha256,
        },
      });
      return {
        config,
        attempt,
        to,
        copies,
        replyTo: await replyToAddress(tx),
        original,
        originalBytes: await openIssuedFile(tx, 'invoice_pdf', original.id),
        supplementBytes: await openIssuedFile(
          tx,
          'tax_supplement_pdf',
          supplement.id,
        ),
      };
    });
    if (!reservation) return this.get(invoiceId, id);
    // The reservation is committed before any provider operation. A crash here
    // leaves an unresolved attempt that blocks all retries, including new keys.
    const result = await sendEmail(reservation.config, {
      to: reservation.to,
      cc: reservation.copies.cc,
      bcc: reservation.copies.bcc,
      replyTo: reservation.replyTo,
      subject: `Ergänzung zur Rechnung ${reservation.original.number}`,
      text: 'Anbei die ursprüngliche Rechnung und der separate Ergänzungsbeleg. Alle übrigen Angaben bleiben unverändert. Kein neuer Zahlungsanspruch.',
      attachments: [
        {
          filename: `Rechnung-${invoiceId}.pdf`,
          content: reservation.originalBytes,
          contentType: 'application/pdf',
        },
        {
          filename: `Rechnung-Ergaenzung-${id}.pdf`,
          content: reservation.supplementBytes,
          contentType: 'application/pdf',
        },
      ],
    });
    // Legacy stored enum means provider acceptance, not confirmed delivery.
    const status =
      result.status === 'accepted'
        ? 'smtp_accepted'
        : result.status === 'rejected'
          ? 'failed'
          : 'unknown';
    try {
      await this.database.transaction(async (tx) => {
        await tx.execute(
          sql`insert into invoice_tax_supplement_outcomes(id,tenant_id,invoice_id,supplement_id,attempt_id,status,created_by) values(${randomUUID()},${tenantId()},${invoiceId},${id},${reservation.attempt},${status},${actor})`,
        );
        await writeAudit(tx, {
          actor,
          action: 'invoice.tax_supplement.send_result',
          entity: 'invoice_tax_supplement',
          entityId: id,
          after: {
            attempt: reservation.attempt,
            status,
            provider: 'ses',
            provider_message_id:
              result.status === 'accepted' ? result.messageId : null,
            provider_status: result.status === 'accepted' ? 'queued' : null,
          },
        });
      });
    } catch {
      // Never leak provider data or describe accepted-but-unrecorded mail as failed.
      throw new HttpException({ error: 'email_delivery_state_unknown' }, 503);
    }
    return this.get(invoiceId, id);
  }
  /** Legacy creation and every draft mutation share this tenant lock and row lock. */
  private async lockedOriginal(
    tx: DbExecutor,
    invoiceId: string,
  ): Promise<Original> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`tax-supplement-create:${tenantId()}`},0))`,
    );
    const original = await this.original(invoiceId, tx, true);
    await assertWorkflowRecordActive(tx, 'invoice', original.id);
    return original;
  }

  private assertBinding(
    original: Original,
    bound: Pick<
      TaxSupplementDraft,
      | 'invoice_id'
      | 'original_number'
      | 'original_issue_date'
      | 'original_pdf_sha256'
    >,
  ): void {
    if (
      bound.invoice_id !== original.id ||
      bound.original_number !== original.number ||
      bound.original_issue_date !== original.issue_date ||
      bound.original_pdf_sha256 !== original.pdf_sha256
    )
      throw new ConflictException({ error: 'tax_supplement_original_corrupt' });
  }

  /** One eligibility path for drafts, checks, previews and the final archive writer. */
  private async eligibility(
    tx: DbExecutor,
    original: Original,
    kind: TaxSupplementDraft['kind'],
    bound?: TaxSupplementDraft,
    historicalReplay = false,
  ): Promise<boolean> {
    if (bound) this.assertBinding(original, bound);
    if (
      original.invoice_format !== 'pdf' ||
      (!historicalReplay &&
        !['final', 'sent', 'partial', 'paid', 'overdue'].includes(
          original.status,
        ))
    )
      throw new BadRequestException({
        error: 'tax_supplement_unsupported_original',
      });
    try {
      assertIssuedPdf(original);
      await this.assertOriginalScope(tx, original, !historicalReplay);
      const numbers = sellerNumbers(original.seller_snapshot);
      if (numbers[kind])
        throw new ConflictException({ error: 'tax_supplement_target_exists' });
      const items = await tx.execute(
        sql`select tax_rate from invoice_items where tenant_id=${tenantId()} and invoice_id=${original.id}`,
      );
      if (
        !items.rows.length ||
        (items.rows as Array<{ tax_rate: string }>).some(
          (item) => ![7, 19].includes(Number(item.tax_rate)),
        )
      )
        throw new BadRequestException({
          error: 'tax_supplement_unsupported_original',
        });
      return (
        Number(original.gross_total) <= SMALL_INVOICE_GROSS ||
        Boolean(numbers[kind === 'tax_number' ? 'vat_id' : 'tax_number'])
      );
    } catch (error) {
      const code = domainError(error);
      if (code?.startsWith('invoice_original_'))
        throw new ConflictException({
          error: 'tax_supplement_original_corrupt',
        });
      if (
        code &&
        (error instanceof BadRequestException ||
          error instanceof ConflictException) &&
        ![
          'tax_supplement_unsupported_original',
          'tax_supplement_target_exists',
          'tax_supplement_original_corrupt',
        ].includes(code)
      )
        throw new BadRequestException({
          error: 'tax_supplement_unsupported_original',
        });
      throw error;
    }
  }

  private async assertNoArchive(
    tx: DbExecutor,
    invoiceId: string,
  ): Promise<void> {
    const existing = await tx.execute(
      sql`select id from invoice_tax_supplements where tenant_id=${tenantId()} and invoice_id=${invoiceId}`,
    );
    if (existing.rows.length)
      throw new ConflictException({ error: 'tax_supplement_exists' });
  }

  /** The only final writer. No draft operation outside finalize calls it. */
  private async createArchive(
    tx: DbExecutor,
    original: Original,
    dto: CreateTaxSupplementDto,
  ): Promise<string> {
    validateInput(dto);
    await this.assertNoArchive(tx, original.id);
    const voluntary = await this.eligibility(tx, original, dto.kind);
    const id = randomUUID();
    const issueDate = berlinDate();
    const actor = currentTenant().email;
    const buffer = await renderPdf(
      taxSupplementPdfText(original, {
        ...dto,
        id,
        issue_date: issueDate,
        voluntary,
      }),
    );
    const file = storeFile(buffer, 'application/pdf');
    const hash = createHash('sha256').update(buffer).digest('hex');
    await tx.execute(sql`insert into invoice_tax_supplements(id,tenant_id,invoice_id,original_number,original_issue_date,original_pdf_sha256,kind,value,reason,number_assignment_confirmed,idempotency_key,issue_date,created_by,pdf_sha256,voluntary)
      values(${id},${tenantId()},${original.id},${original.number},${original.issue_date},${original.pdf_sha256},${dto.kind},${dto.value},${dto.reason},true,${dto.idempotency_key},${issueDate},${actor},${hash},${voluntary})`);
    await recordFiles(tx, [await file]);
    await writeAudit(tx, {
      actor,
      action: 'invoice.tax_supplement.create',
      entity: 'invoice_tax_supplement',
      entityId: id,
      reason: dto.reason,
      after: {
        invoice_id: original.id,
        kind: dto.kind,
        value: dto.value,
        original_pdf_sha256: original.pdf_sha256,
        pdf_sha256: hash,
        issue_date: issueDate,
        voluntary,
      },
    });
    return id;
  }

  private async draftRow(
    tx: DbExecutor,
    invoiceId: string,
    id: string,
    lock = false,
  ): Promise<TaxSupplementDraft> {
    if (!isUUID(id)) throw new NotFoundException({ error: 'not_found' });
    const result = await tx.execute(sql`select d.*,s.issue_date,s.pdf_sha256
      from invoice_tax_supplement_drafts d left join invoice_tax_supplements s
      on s.tenant_id=d.tenant_id and s.invoice_id=d.invoice_id and s.id=d.finalized_supplement_id
      where d.tenant_id=${tenantId()} and d.invoice_id=${invoiceId} and d.id=${id} ${lock ? sql`for update of d` : sql``}`);
    const row = result.rows[0] as TaxSupplementDraft | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return this.draftResponse(row);
  }

  private draftResponse(row: TaxSupplementDraft): TaxSupplementDraft {
    // JSON canonicalizes pg timestamps both for the immediate response and receipt.
    return JSON.parse(
      JSON.stringify({
        id: row.id,
        invoice_id: row.invoice_id,
        original_number: row.original_number,
        original_issue_date: row.original_issue_date,
        original_pdf_sha256: row.original_pdf_sha256,
        kind: row.kind,
        value: row.value,
        reason: row.reason,
        number_assignment_confirmed: row.number_assignment_confirmed,
        voluntary: row.voluntary,
        status: row.status,
        version: row.version,
        created_by: row.created_by,
        created_at: row.created_at,
        updated_at: row.updated_at,
        finalized_supplement_id: row.finalized_supplement_id,
        issue_date: row.issue_date ?? null,
        pdf_sha256: row.pdf_sha256 ?? null,
      }),
    ) as TaxSupplementDraft;
  }

  private async commandRow(
    tx: DbExecutor,
    key: string,
  ): Promise<DraftCommandRow | undefined> {
    const result = await tx.execute(
      sql`select invoice_id,draft_id,operation,request,outcome from invoice_tax_supplement_draft_commands where tenant_id=${tenantId()} and idempotency_key=${key}`,
    );
    return result.rows[0] as DraftCommandRow | undefined;
  }

  private async replay(
    tx: DbExecutor,
    original: Original,
    key: string,
    operation: DraftOperation,
    payload: Record<string, unknown>,
    draftId?: string,
  ): Promise<TaxSupplementDraft | undefined> {
    const prior = await this.commandRow(tx, key);
    if (prior) {
      if (
        prior.invoice_id !== original.id ||
        prior.operation !== operation ||
        (draftId !== undefined && prior.draft_id !== draftId.toLowerCase()) ||
        !isDeepStrictEqual(prior.request, payload)
      )
        throw new ConflictException({ error: 'idempotency_conflict' });
      await this.eligibility(
        tx,
        original,
        prior.outcome.draft.kind,
        prior.outcome.draft,
        true,
      );
      if (prior.outcome.supplement_id) {
        const archive = await this.archived(
          original.id,
          prior.outcome.supplement_id,
          tx,
        );
        this.assertBinding(original, archive);
        if (
          archive.pdf_sha256 !== prior.outcome.draft.pdf_sha256 ||
          archive.issue_date !== prior.outcome.draft.issue_date
        )
          throw new ConflictException({
            error: 'tax_supplement_original_corrupt',
          });
      }
      return prior.outcome.draft;
    }
    const legacy = await tx.execute(
      sql`select id from invoice_tax_supplements where tenant_id=${tenantId()} and idempotency_key=${key}`,
    );
    if (legacy.rows.length)
      throw new ConflictException({ error: 'idempotency_conflict' });
    return undefined;
  }

  private async recordCommand(
    tx: DbExecutor,
    draft: TaxSupplementDraft,
    key: string,
    operation: DraftOperation,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const outcome: DraftCommand = {
      idempotency_key: key.toLowerCase(),
      operation,
      draft,
      supplement_id: draft.finalized_supplement_id,
    };
    await tx.execute(sql`insert into invoice_tax_supplement_draft_commands(id,tenant_id,invoice_id,draft_id,idempotency_key,operation,request,outcome,created_by)
      values(${randomUUID()},${tenantId()},${draft.invoice_id},${draft.id},${key},${operation},${JSON.stringify(payload)}::jsonb,${JSON.stringify(outcome)}::jsonb,${currentTenant().email})`);
  }

  private assertEditable(draft: TaxSupplementDraft, version: number): void {
    if (draft.status !== 'draft' || draft.finalized_supplement_id !== null)
      throw new ConflictException({ error: 'tax_supplement_draft_finalized' });
    if (draft.version !== version)
      throw new ConflictException({ error: 'tax_supplement_version_conflict' });
  }

  async listDrafts(invoiceId: string): Promise<TaxSupplementDraft[]> {
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      const original = await this.original(invoiceId, tx);
      const result =
        await tx.execute(sql`select d.*,s.issue_date,s.pdf_sha256 from invoice_tax_supplement_drafts d
        left join invoice_tax_supplements s on s.tenant_id=d.tenant_id and s.invoice_id=d.invoice_id and s.id=d.finalized_supplement_id
        where d.tenant_id=${tenantId()} and d.invoice_id=${original.id} order by d.created_at,d.id`);
      return (result.rows as TaxSupplementDraft[]).map((row) =>
        this.draftResponse(row),
      );
    });
  }

  async getDraft(invoiceId: string, id: string): Promise<TaxSupplementDraft> {
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      const original = await this.original(invoiceId, tx);
      return this.draftRow(tx, original.id, id);
    });
  }

  async getDraftCommand(
    invoiceId: string,
    key: string,
  ): Promise<DraftCommand | null> {
    if (!isUUID(key))
      throw new BadRequestException({ error: 'invalid_idempotency_key' });
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      const original = await this.original(invoiceId, tx);
      const command = await this.commandRow(tx, key);
      return command?.invoice_id === original.id ? command.outcome : null;
    });
  }

  async createDraft(
    invoiceId: string,
    dto: CreateTaxSupplementDraftDto,
  ): Promise<TaxSupplementDraft> {
    assertSupplementOwner();
    validateInput(dto, false);
    return this.database.transaction(async (tx) => {
      const original = await this.lockedOriginal(tx, invoiceId);
      const payload = draftPayload(dto);
      const replay = await this.replay(
        tx,
        original,
        dto.idempotency_key,
        'create',
        payload,
      );
      if (replay) return replay;
      await this.assertNoArchive(tx, original.id);
      const exists = await tx.execute(
        sql`select id from invoice_tax_supplement_drafts where tenant_id=${tenantId()} and invoice_id=${original.id}`,
      );
      if (exists.rows.length)
        throw new ConflictException({ error: 'tax_supplement_draft_exists' });
      const voluntary = await this.eligibility(tx, original, dto.kind);
      const id = randomUUID();
      await tx.execute(sql`insert into invoice_tax_supplement_drafts(id,tenant_id,invoice_id,original_number,original_issue_date,original_pdf_sha256,kind,value,reason,number_assignment_confirmed,voluntary,status,version,created_by)
        values(${id},${tenantId()},${original.id},${original.number},${original.issue_date},${original.pdf_sha256},${dto.kind},${dto.value},${dto.reason},${dto.number_assignment_confirmed},${voluntary},'draft',1,${currentTenant().email})`);
      const draft = await this.draftRow(tx, original.id, id);
      await this.recordCommand(
        tx,
        draft,
        dto.idempotency_key,
        'create',
        payload,
      );
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'invoice.tax_supplement.draft.create',
        entity: 'invoice_tax_supplement_draft',
        entityId: id,
        reason: dto.reason,
        after: draft,
      });
      return draft;
    });
  }

  async updateDraft(
    invoiceId: string,
    id: string,
    dto: UpdateTaxSupplementDraftDto,
  ): Promise<TaxSupplementDraft> {
    assertSupplementOwner();
    validateInput(dto, false);
    validateVersion(dto.expected_version);
    return this.database.transaction(async (tx) => {
      const original = await this.lockedOriginal(tx, invoiceId);
      const draft = await this.draftRow(tx, original.id, id, true);
      const payload = {
        ...draftPayload(dto),
        expected_version: dto.expected_version,
      };
      const replay = await this.replay(
        tx,
        original,
        dto.idempotency_key,
        'update',
        payload,
        draft.id,
      );
      if (replay) return replay;
      this.assertEditable(draft, dto.expected_version);
      await this.assertNoArchive(tx, original.id);
      const voluntary = await this.eligibility(tx, original, dto.kind, draft);
      await tx.execute(sql`update invoice_tax_supplement_drafts set kind=${dto.kind},value=${dto.value},reason=${dto.reason},number_assignment_confirmed=${dto.number_assignment_confirmed},voluntary=${voluntary},version=version+1,updated_at=clock_timestamp()
        where tenant_id=${tenantId()} and invoice_id=${original.id} and id=${draft.id}`);
      const updated = await this.draftRow(tx, original.id, draft.id);
      await this.recordCommand(
        tx,
        updated,
        dto.idempotency_key,
        'update',
        payload,
      );
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'invoice.tax_supplement.draft.update',
        entity: 'invoice_tax_supplement_draft',
        entityId: draft.id,
        reason: dto.reason,
        before: draft,
        after: updated,
      });
      return updated;
    });
  }

  async checkDraft(invoiceId: string, id: string) {
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      const original = await this.original(invoiceId, tx);
      const draft = await this.draftRow(tx, original.id, id);
      const issues: Array<{ code: string }> = [];
      if (draft.status === 'finalized')
        issues.push({ code: 'tax_supplement_draft_finalized' });
      if (!draft.number_assignment_confirmed)
        issues.push({ code: 'tax_supplement_number_unconfirmed' });
      let voluntary = draft.voluntary;
      try {
        validateInput({ ...draft, idempotency_key: draft.id }, false);
        voluntary = await this.eligibility(tx, original, draft.kind, draft);
        if (draft.status === 'draft')
          await this.assertNoArchive(tx, original.id);
      } catch (error) {
        const code = domainError(error);
        if (!code) throw error;
        issues.push({ code });
      }
      return {
        draft_id: draft.id,
        version: draft.version,
        can_finalize: issues.length === 0,
        blocking_issues: issues,
        voluntary,
      };
    });
  }

  async previewDraft(invoiceId: string, id: string): Promise<Buffer> {
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      const original = await this.original(invoiceId, tx);
      const draft = await this.draftRow(tx, original.id, id);
      this.assertEditable(draft, draft.version);
      validateInput({ ...draft, idempotency_key: draft.id }, false);
      const voluntary = await this.eligibility(tx, original, draft.kind, draft);
      await this.assertNoArchive(tx, original.id);
      return renderPdf(
        taxSupplementPdfText(original, { ...draft, voluntary }, true),
      );
    });
  }

  async finalizeDraft(
    invoiceId: string,
    id: string,
    dto: FinalizeTaxSupplementDraftDto,
  ): Promise<TaxSupplementDraft> {
    assertSupplementOwner();
    if (
      !dto ||
      !isUUID(dto.idempotency_key) ||
      dto.finalization_confirmed !== true
    )
      throw new BadRequestException({ error: 'invalid_tax_supplement' });
    validateVersion(dto.expected_version);
    return this.database.transaction(async (tx) => {
      const original = await this.lockedOriginal(tx, invoiceId);
      const draft = await this.draftRow(tx, original.id, id, true);
      const payload = {
        expected_version: dto.expected_version,
        finalization_confirmed: dto.finalization_confirmed,
      };
      const replay = await this.replay(
        tx,
        original,
        dto.idempotency_key,
        'finalize',
        payload,
        draft.id,
      );
      if (replay) return replay;
      this.assertEditable(draft, dto.expected_version);
      const voluntary = await this.eligibility(tx, original, draft.kind, draft);
      if (!draft.number_assignment_confirmed)
        throw new ConflictException({
          error: 'tax_supplement_number_unconfirmed',
        });
      const supplementId = await this.createArchive(tx, original, {
        ...draft,
        number_assignment_confirmed: true,
        idempotency_key: dto.idempotency_key,
      });
      await tx.execute(sql`update invoice_tax_supplement_drafts set status='finalized',finalized_supplement_id=${supplementId},voluntary=${voluntary},version=version+1,updated_at=clock_timestamp()
        where tenant_id=${tenantId()} and invoice_id=${original.id} and id=${draft.id}`);
      const finalized = await this.draftRow(tx, original.id, draft.id);
      await this.recordCommand(
        tx,
        finalized,
        dto.idempotency_key,
        'finalize',
        payload,
      );
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'invoice.tax_supplement.draft.finalize',
        entity: 'invoice_tax_supplement_draft',
        entityId: draft.id,
        reason: draft.reason,
        before: draft,
        after: finalized,
      });
      return finalized;
    });
  }

  async create(invoiceId: string, dto: CreateTaxSupplementDto) {
    assertSupplementOwner();
    validateInput(dto);
    const id = await this.database.transaction(async (tx) => {
      const original = await this.lockedOriginal(tx, invoiceId);
      // A draft/finalize command key cannot be reinterpreted as a legacy create.
      if (await this.commandRow(tx, dto.idempotency_key))
        throw new ConflictException({ error: 'idempotency_conflict' });
      const existing = await tx.execute(
        sql`select ${supplementColumns} from invoice_tax_supplements where tenant_id=${tenantId()} and idempotency_key=${dto.idempotency_key}`,
      );
      const prior = existing.rows[0] as SupplementRow | undefined;
      if (prior) {
        if (
          prior.invoice_id !== original.id ||
          !isDeepStrictEqual(draftPayload(prior), draftPayload(dto))
        )
          throw new ConflictException({ error: 'idempotency_conflict' });
        return prior.id;
      }
      await this.assertNoArchive(tx, original.id);
      const draft = await tx.execute(
        sql`select id from invoice_tax_supplement_drafts where tenant_id=${tenantId()} and invoice_id=${original.id}`,
      );
      if (draft.rows.length)
        throw new ConflictException({ error: 'tax_supplement_draft_exists' });
      return this.createArchive(tx, original, dto);
    });
    return this.get(invoiceId, id);
  }

  /** Schreibfrei: issued invoices without tax number whose supplement is not yet sent. */
  async listOpen(): Promise<{
    items: OpenTaxSupplement[];
    profile: { tax_number: string | null; vat_id: string | null };
  }> {
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      const rows =
        await tx.execute(sql`select i.id::text as invoice_id, i.number, i.issue_date, i.gross_total,
        nullif(trim(i.buyer_snapshot->>'name'),'') as customer, nullif(trim(i.buyer_snapshot->>'email'),'') as recipient,
        i.pending_tax->>'completion_due_date' as completion_due_date,
        s.id::text as supplement_id, d.id::text as draft_id,
        (select coalesce(o.status,case when a.started_at < clock_timestamp()-interval '60 seconds' then 'unknown' else 'sending' end)
          from invoice_tax_supplement_attempts a left join invoice_tax_supplement_outcomes o on o.tenant_id=a.tenant_id and o.attempt_id=a.id
          where a.tenant_id=s.tenant_id and a.supplement_id=s.id order by a.started_at desc,a.id desc limit 1) as delivery_status
        from invoices i
        left join invoice_tax_supplements s on s.tenant_id=i.tenant_id and s.invoice_id=i.id
        left join lateral (select d.id from invoice_tax_supplement_drafts d where d.tenant_id=i.tenant_id and d.invoice_id=i.id and d.status='draft' order by d.created_at,d.id limit 1) d on true
        where i.tenant_id=${tenantId()} and i.pending_tax is not null and coalesce(i.document_type,'invoice')='invoice'
          and i.status in ('final','sent','partial','paid','overdue') and not ${supplementAccepted}
          and ${workflowRecordFilter('invoice', sql`i.id`)}
        order by i.issue_date,i.number`);
      const profile =
        await tx.execute(sql`select nullif(trim(co.tax_number),'') as tax_number, nullif(trim(co.tax_id),'') as vat_id
        from contacts c join contact_type_links l on l.contact_id=c.id and l.type='own' and l.tenant_id=${tenantId()}
        left join company_details co on co.contact_id=c.id and co.tenant_id=${tenantId()}
        where c.tenant_id=${tenantId()} and ${workflowRecordFilter('contact', sql`c.id`)} order by c.id limit 1`);
      const own = profile.rows[0] as
        { tax_number: string | null; vat_id: string | null } | undefined;
      const items = (
        rows.rows as Array<{
          invoice_id: string;
          number: string;
          issue_date: string;
          gross_total: string | null;
          customer: string | null;
          recipient: string | null;
          completion_due_date: string | null;
          supplement_id: string | null;
          draft_id: string | null;
          delivery_status: Exclude<DeliveryStatus, 'not_sent'> | null;
        }>
      ).map((row): OpenTaxSupplement => ({
        invoice_id: row.invoice_id,
        number: row.number,
        issue_date: row.issue_date,
        customer: row.customer,
        gross_total: row.gross_total === null ? null : Number(row.gross_total),
        recipient: row.recipient,
        completion_due_date: row.completion_due_date,
        state: row.supplement_id
          ? row.delivery_status === 'unknown' ||
            row.delivery_status === 'sending'
            ? 'transmission_unknown'
            : 'needs_transmission'
          : row.draft_id
            ? 'draft_open'
            : 'needs_supplement',
        draft_id: row.supplement_id ? null : row.draft_id,
        supplement_id: row.supplement_id,
        delivery_status: row.delivery_status ?? 'not_sent',
      }));
      return {
        items,
        profile: {
          tax_number: own?.tax_number ?? null,
          vat_id: own?.vat_id ?? null,
        },
      };
    });
  }

  /**
   * One confirmation, then per invoice the ordinary draft → check → finalize
   * methods. Existing archives are reported, never rewritten; an open draft is
   * only continued when it carries exactly the confirmed values.
   */
  async batchFinalize(dto: BatchFinalizeTaxSupplementsDto) {
    assertSupplementOwner();
    const fields = {
      kind: dto?.kind,
      value: dto?.value,
      reason: dto?.reason,
      number_assignment_confirmed: dto?.number_assignment_confirmed,
    };
    validateInput({ ...fields, idempotency_key: dto?.idempotency_key });
    const results: TaxSupplementBatchResult[] = [];
    for (const invoiceId of batchIds(dto.invoice_ids))
      results.push(await this.batchFinalizeOne(invoiceId, dto));
    return { idempotency_key: dto.idempotency_key.toLowerCase(), results };
  }

  private async batchFinalizeOne(
    invoiceId: string,
    dto: BatchFinalizeTaxSupplementsDto,
  ): Promise<TaxSupplementBatchResult> {
    const result: TaxSupplementBatchResult = {
      invoice_id: invoiceId,
      number: null,
      outcome: 'error',
      error: null,
      supplement_id: null,
      delivery_status: null,
      to: null,
    };
    try {
      const original = await this.original(invoiceId);
      result.number = original.number;
      const finals = await this.list(invoiceId);
      if (finals.length) {
        const final = finals[finals.length - 1];
        return {
          ...result,
          outcome: 'already_done',
          supplement_id: final.id,
          delivery_status: final.delivery_status,
        };
      }
      const drafts = await this.listDrafts(invoiceId);
      let draft = drafts.find((entry) => entry.status === 'draft');
      if (draft) {
        if (
          draft.kind !== dto.kind ||
          draft.value !== dto.value ||
          draft.reason !== dto.reason ||
          !draft.number_assignment_confirmed
        )
          return { ...result, error: 'tax_supplement_draft_differs' };
      } else {
        draft = await this.createDraft(invoiceId, {
          kind: dto.kind,
          value: dto.value,
          reason: dto.reason,
          number_assignment_confirmed: true,
          idempotency_key: taxSupplementBatchKey(
            dto.idempotency_key,
            invoiceId,
            'create',
          ),
        });
      }
      if (draft.status === 'draft') {
        const check = await this.checkDraft(invoiceId, draft.id);
        if (!check.can_finalize)
          return {
            ...result,
            error:
              check.blocking_issues[0]?.code ?? 'tax_supplement_check_failed',
          };
        draft = await this.finalizeDraft(invoiceId, draft.id, {
          expected_version: draft.version,
          idempotency_key: taxSupplementBatchKey(
            dto.idempotency_key,
            invoiceId,
            `finalize:${draft.id}:${draft.version}`,
          ),
          finalization_confirmed: true,
        });
      }
      if (!draft.finalized_supplement_id)
        return { ...result, outcome: 'unclear', error: 'state_unknown' };
      const final = await this.get(invoiceId, draft.finalized_supplement_id);
      return {
        ...result,
        outcome: 'ok',
        supplement_id: final.id,
        delivery_status: final.delivery_status,
      };
    } catch (error) {
      const code = domainError(error);
      if (!code) this.logger.error(error);
      return code
        ? { ...result, error: code }
        : { ...result, outcome: 'unclear', error: 'state_unknown' };
    }
  }

  /** Each archived supplement goes through `send` unchanged, to the buyer address of its invoice. */
  async batchSend(dto: BatchSendTaxSupplementsDto) {
    assertSupplementOwner();
    if (!dto || !isUUID(dto.idempotency_key))
      throw new BadRequestException({ error: 'invalid_idempotency_key' });
    const results: TaxSupplementBatchResult[] = [];
    for (const invoiceId of batchIds(dto.invoice_ids))
      results.push(await this.batchSendOne(invoiceId, dto.idempotency_key));
    return { idempotency_key: dto.idempotency_key.toLowerCase(), results };
  }

  private async batchSendOne(
    invoiceId: string,
    key: string,
  ): Promise<TaxSupplementBatchResult> {
    const result: TaxSupplementBatchResult = {
      invoice_id: invoiceId,
      number: null,
      outcome: 'error',
      error: null,
      supplement_id: null,
      delivery_status: null,
      to: null,
    };
    try {
      const original = await this.original(invoiceId);
      result.number = original.number;
      result.to =
        typeof original.buyer_snapshot.email === 'string' &&
        original.buyer_snapshot.email.trim()
          ? original.buyer_snapshot.email.trim()
          : null;
      const finals = await this.list(invoiceId);
      const final = finals[finals.length - 1];
      if (!final) return { ...result, error: 'tax_supplement_missing' };
      const current = {
        ...result,
        supplement_id: final.id,
        delivery_status: final.delivery_status,
        to: final.send_attempts.at(-1)?.to ?? result.to,
      };
      if (final.delivery_status === 'smtp_accepted')
        return { ...current, outcome: 'already_done' };
      // A pending or unclear attempt is only read, never submitted again.
      if (
        final.delivery_status === 'sending' ||
        final.delivery_status === 'unknown'
      )
        return {
          ...current,
          outcome: 'unclear',
          error: 'email_delivery_state_unknown',
        };
      const sent = await this.send(invoiceId, final.id, {
        idempotency_key: taxSupplementBatchKey(
          key,
          invoiceId,
          `send:${final.id}:${final.send_attempts.length}`,
        ),
      });
      const status = sent.delivery_status;
      return {
        ...current,
        delivery_status: status,
        to: sent.send_attempts.at(-1)?.to ?? current.to,
        outcome:
          status === 'smtp_accepted'
            ? 'ok'
            : status === 'failed'
              ? 'error'
              : 'unclear',
        error:
          status === 'smtp_accepted'
            ? null
            : status === 'failed'
              ? 'email_send_failed'
              : 'email_delivery_state_unknown',
      };
    } catch (error) {
      const code = domainError(error);
      if (!code) this.logger.error(error);
      return !code || code === 'email_delivery_state_unknown'
        ? {
            ...result,
            outcome: 'unclear',
            error: code ?? 'email_delivery_state_unknown',
          }
        : { ...result, error: code };
    }
  }
}
