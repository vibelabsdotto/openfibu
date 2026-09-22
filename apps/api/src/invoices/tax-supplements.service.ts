import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import PDFDocument from 'pdfkit';
import { emailConfig, sendEmail } from '../common/unosend';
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
import { DatabaseService } from '../database/database.service';
import { currentTenant, tenantId } from '../common/tenant';
import { assertWorkflowRecordActive } from '../common/workflow-removal';
import { writeAudit, type DbExecutor } from '../common/audit';
import {
  assertInvoiceOriginal,
  assertPdfScope,
  berlinDate,
  sellerNumbers,
  SMALL_INVOICE_GROSS,
  TAX_NUMBER_RE,
  VAT_ID_RE,
  verifiedInvoicePdf,
  type PdfInvoiceSource,
} from './pdf-invoice-policy';
import type {
  CreateTaxSupplementDto,
  SendTaxSupplementDto,
} from './tax-supplements.dto';

import {
  isMonthlyInvoice,
  assertRegisteredMonthlyOriginal,
} from './monthly-lifecycle';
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
  finalized_pdf_b64: string;
  voluntary: boolean;
}
export type DeliveryStatus =
  'not_sent' | 'sending' | 'smtp_accepted' | 'failed' | 'unknown';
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
function validateInput(dto: CreateTaxSupplementDto): void {
  if (
    !dto ||
    !['tax_number', 'vat_id'].includes(dto.kind) ||
    typeof dto.value !== 'string' ||
    !(dto.kind === 'tax_number' ? TAX_NUMBER_RE : VAT_ID_RE).test(dto.value) ||
    typeof dto.reason !== 'string' ||
    dto.reason.trim().length < 10 ||
    dto.reason.length > 2000 ||
    dto.number_assignment_confirmed !== true ||
    !isUUID(dto.idempotency_key)
  ) {
    throw new BadRequestException({ error: 'invalid_tax_supplement' });
  }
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
    SupplementRow,
    'id' | 'kind' | 'value' | 'issue_date' | 'reason' | 'voluntary'
  >,
): string[] {
  return [
    'Ergänzung zur Rechnung',
    `Rechnung ${original.number} vom ${original.issue_date}`,
    `Ergänzungsbeleg ${supplement.id}`,
    `Ausgestellt am ${supplement.issue_date}`,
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
      info: { Title: 'Ergänzung zur Rechnung', Author: 'VibeAccounting' },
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
  constructor(private readonly database: DatabaseService) {}
  private async original(
    id: string,
    tx: DbExecutor = this.database.db,
    lock = false,
  ): Promise<Original> {
    if (!isUUID(id)) throw new NotFoundException({ error: 'not_found' });
    const result = await tx.execute(
      sql`select * from invoices where tenant_id=${tenantId()} and id=${id} ${lock ? sql`for update` : sql``}`,
    );
    const original = result.rows[0] as Original | undefined;
    if (!original) throw new NotFoundException({ error: 'not_found' });
    return original;
  }
  private async assertOriginalScope(tx: DbExecutor, original: Original) {
    if (
      original.pending_tax?.service_scope === 'monthly_services' ||
      (await isMonthlyInvoice(tx, original.id))
    ) {
      await assertRegisteredMonthlyOriginal(tx, original, undefined, true);
    } else if (original.pending_tax?.mode === 'owner_force') {
      const items =
        await tx.execute(sql`select service_period_start, service_period_end
        from invoice_items where tenant_id=${tenantId()} and invoice_id=${original.id}`);
      assertCompletedOriginal(original, items.rows as ConcretePeriod[]);
      assertCompletedPdfScope(original, items.rows as ConcretePeriod[]);
    } else {
      assertInvoiceOriginal(original);
      assertPdfScope(original);
    }
  }
  private async archived(
    invoiceId: string,
    id: string,
    tx: DbExecutor = this.database.db,
  ): Promise<SupplementRow> {
    if (!isUUID(id)) throw new NotFoundException({ error: 'not_found' });
    const result = await tx.execute(
      sql`select * from invoice_tax_supplements where tenant_id=${tenantId()} and invoice_id=${invoiceId} and id=${id}`,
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
      delivery_status: attempts.at(-1)?.status ?? 'not_sent',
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
      sql`select * from invoice_tax_supplements where tenant_id=${tenantId()} and invoice_id=${invoiceId} order by created_at,id`,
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
    verifiedInvoicePdf(original);
    const buffer = verifiedInvoicePdf(row);
    return {
      buffer,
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
      const originalBytes = verifiedInvoicePdf(original);
      const supplementBytes = verifiedInvoicePdf(supplement);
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
          provider: 'unosend',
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
        original,
        originalBytes,
        supplementBytes,
      };
    });
    if (!reservation) return this.get(invoiceId, id);
    // The reservation is committed before any provider operation. A crash here
    // leaves an unresolved attempt that blocks all retries, including new keys.
    const result = await sendEmail(reservation.config, {
      to: reservation.to,
      cc: reservation.copies.cc,
      bcc: reservation.copies.bcc,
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
            provider: 'unosend',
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
  async create(invoiceId: string, dto: CreateTaxSupplementDto) {
    assertSupplementOwner();
    validateInput(dto);
    const id = await this.database.transaction(async (tx) => {
      await assertWorkflowRecordActive(tx, 'invoice', invoiceId);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`tax-supplement-create:${tenantId()}`},0))`,
      );
      const original = await this.original(invoiceId, tx, true);
      if (original.pending_tax?.service_scope === 'monthly_services')
        await assertRegisteredMonthlyOriginal(tx, original);
      const existing = await tx.execute(
        sql`select *,idempotency_key=${dto.idempotency_key}::uuid same_key from invoice_tax_supplements where tenant_id=${tenantId()} and (invoice_id=${invoiceId} or idempotency_key=${dto.idempotency_key}) order by (idempotency_key=${dto.idempotency_key}::uuid) desc`,
      );
      const prior = existing.rows[0] as
        (SupplementRow & { same_key: boolean }) | undefined;
      if (prior) {
        if (!prior.same_key)
          throw new ConflictException({ error: 'tax_supplement_exists' });
        if (
          prior.invoice_id !== original.id ||
          prior.kind !== dto.kind ||
          prior.value !== dto.value ||
          prior.reason !== dto.reason ||
          prior.number_assignment_confirmed !== dto.number_assignment_confirmed
        )
          throw new ConflictException({ error: 'idempotency_conflict' });
        verifiedInvoicePdf(prior);
        return prior.id;
      }
      if (
        original.invoice_format !== 'pdf' ||
        !['final', 'sent', 'partial', 'paid', 'overdue'].includes(
          original.status,
        )
      )
        throw new BadRequestException({
          error: 'tax_supplement_unsupported_original',
        });
      await this.assertOriginalScope(tx, original);
      const numbers = sellerNumbers(original.seller_snapshot);
      if (numbers[dto.kind])
        throw new ConflictException({ error: 'tax_supplement_target_exists' });
      const items = await tx.execute(
        sql`select tax_rate from invoice_items where tenant_id=${tenantId()} and invoice_id=${invoiceId}`,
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
      const voluntary =
        Number(original.gross_total) <= SMALL_INVOICE_GROSS ||
        Boolean(numbers[dto.kind === 'tax_number' ? 'vat_id' : 'tax_number']);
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
      const hash = createHash('sha256').update(buffer).digest('hex');
      await tx.execute(sql`insert into invoice_tax_supplements(id,tenant_id,invoice_id,original_number,original_issue_date,original_pdf_sha256,kind,value,reason,number_assignment_confirmed,idempotency_key,issue_date,created_by,finalized_pdf_b64,pdf_sha256,voluntary)
        values(${id},${tenantId()},${invoiceId},${original.number},${original.issue_date},${original.pdf_sha256},${dto.kind},${dto.value},${dto.reason},true,${dto.idempotency_key},${issueDate},${actor},${buffer.toString('base64')},${hash},${voluntary})`);
      await writeAudit(tx, {
        actor,
        action: 'invoice.tax_supplement.create',
        entity: 'invoice_tax_supplement',
        entityId: id,
        reason: dto.reason,
        after: {
          invoice_id: invoiceId,
          kind: dto.kind,
          value: dto.value,
          original_pdf_sha256: original.pdf_sha256,
          pdf_sha256: hash,
          issue_date: issueDate,
          voluntary,
        },
      });
      return id;
    });
    return this.get(invoiceId, id);
  }
}
