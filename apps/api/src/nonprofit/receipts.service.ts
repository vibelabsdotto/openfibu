import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { type DbExecutor, writeAudit } from '../common/audit';
import { masterdataWrite } from '../common/masterdata-history';
import { type OwnCompany, readOwnCompany } from '../common/own-company';
import { currentTenant, tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { DatabaseService } from '../database/database.service';
import { LegalFormsService, today } from '../legal-forms/legal-forms.service';
import { formatDe, fromMinor, toMinor } from '../money';
import { NumberRangesService } from '../number-ranges/number-ranges.service';
import type {
  IssueReceiptDto,
  ReceiptListQueryDto,
  SaveReceiptDto,
} from './dto';
import {
  issuerLabel,
  RECEIPT_SOURCE,
  type ReceiptContent,
  receiptLayout,
} from './receipt-content';
import { ReceiptTooLongError, renderReceiptPdf } from './receipt-pdf';
import { amountInWords, noticeValidUntil } from './rules';

type Status = 'draft' | 'issued' | 'void';
interface ReceiptRow {
  id: string;
  number: string | null;
  kind: 'money' | 'goods' | 'waiver';
  collective: boolean;
  status: Status;
  contact_id: string | null;
  partner_id: string | null;
  donor_name: string;
  donor_address: string;
  amount: string;
  donated_on: string | null;
  period_from: string | null;
  period_to: string | null;
  content: ReceiptContent;
  issued_on: string | null;
  issued_by: string | null;
  pdf_sha256: string | null;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  booking_ids: string[];
}
/** Without the PDF bytes; they are only read for the download. */
const COLUMNS = sql`r.id, r.number, r.kind, r.collective, r.status, r.contact_id,
  r.partner_id, r.donor_name, r.donor_address, r.amount, r.donated_on::text,
  r.period_from::text, r.period_to::text, r.content, r.issued_on::text,
  r.issued_by, r.pdf_sha256, r.voided_at, r.voided_by, r.void_reason,
  r.created_by, r.created_at, r.updated_at,
  array(select l.booking_id::text from donation_receipt_bookings l
    where l.tenant_id = r.tenant_id and l.receipt_id = r.id order by 1) as booking_ids`;

/** Zuwendungsbestätigungen (§ 50 EStDV, § 63 Abs. 5 AO). */
@Injectable()
export class ReceiptsService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly legalForms: LegalFormsService,
    private readonly numbers: NumberRangesService,
  ) {}

  private get db(): DbExecutor {
    return this.databaseService.db;
  }

  /** Who issues, and whether receipts are allowed on a day. */
  async permission(date: string = today(), exec: DbExecutor = this.db) {
    const state = await this.legalForms.profileOn(date, exec);
    const issuer = state?.form.donation_issuer;
    // § 63 Abs. 5 AO covers bodies under § 5 Abs. 1 Nr. 9 KStG only.
    const needsNotice = issuer === 'body' || issuer === 'foundation';
    if (!state || !issuer || (needsNotice && !state.profile.charitable))
      return {
        issuer_type: null,
        purposes: '',
        allowed: false,
        valid_until: null,
        reason: 'not_charitable',
        message:
          'Zuwendungsbestätigungen gibt es nur bei gemeinnützigen und öffentlichen Einrichtungen und Parteien.',
        notice: null,
      };
    const { profile } = state;
    const base = {
      issuer_type: issuer,
      issuer_label: issuerLabel(issuer),
      purposes: profile.charitable_purposes,
    };
    if (!needsNotice)
      return { ...base, allowed: true, valid_until: null, notice: null };
    const kind = profile.charitable_notice_kind;
    const noticeDate = profile.charitable_notice_date;
    if (!kind || !noticeDate)
      return {
        ...base,
        allowed: false,
        valid_until: null,
        reason: 'notice_missing',
        message:
          'Trage zuerst den Freistellungs- oder Feststellungsbescheid in den Einstellungen ein (§ 63 Abs. 5 AO).',
        notice: null,
      };
    const validUntil = noticeValidUntil(kind, noticeDate);
    const notice = {
      kind,
      date: noticeDate,
      tax_office: profile.tax_office,
    };
    if (date > validUntil || date < noticeDate)
      return {
        ...base,
        allowed: false,
        valid_until: validUntil,
        reason: 'notice_expired',
        message: `Der Bescheid gilt für Bestätigungen nur bis ${validUntil.split('-').reverse().join('.')} (§ 63 Abs. 5 AO). Trage den neuen Bescheid ein.`,
        notice,
      };
    return { ...base, allowed: true, valid_until: validUntil, notice };
  }

  async options() {
    const permission = await this.permission();
    const own = await readOwnCompany(this.db);
    const last = await this.db.execute(
      sql`select content->'notice'->>'assessment_period' as assessment_period, content->>'purpose' as purpose
        from donation_receipts where tenant_id = ${tenantId()}
        order by created_at desc limit 1`,
    );
    const previous = last.rows[0] as
      { assessment_period: string | null; purpose: string } | undefined;
    return {
      ...permission,
      source: RECEIPT_SOURCE,
      kinds: permission.issuer_type
        ? [
            { key: 'money', label: 'Geldspende', collective: true },
            { key: 'goods', label: 'Sachspende', collective: false },
            {
              key: 'waiver',
              label: 'Verzicht auf Erstattung',
              collective: false,
            },
          ]
        : [],
      issuer: own,
      defaults: {
        purpose: previous?.purpose ?? permission.purposes ?? '',
        assessment_period: previous?.assessment_period ?? '',
        place: own.city,
      },
    };
  }

  /** Donations and fees with a donor that no valid receipt covers yet. */
  async candidates(year: number) {
    const res = await this.db.execute(sql`
      select b.id, b.booking_date::text as date, b.amount, b.notes as text,
        a.number as account, b.contact_id, c.display_name as contact
      from bookings b
      join chart_of_accounts a on a.tenant_id = b.tenant_id and a.id = b.counter_coa_id
      join contacts c on c.tenant_id = b.tenant_id and c.id = b.contact_id
      where b.tenant_id = ${tenantId()} and b.type = 'entry' and b.currency = 'EUR'
        and b.booking_date between ${`${year}-01-01`}::date and ${`${year}-12-31`}::date
        and a.number in ('4090', '4091', '2041') and b.amount > 0
        and b.status <> 'reversed' and b.reversal_of is null
        and ${workflowRecordFilter('booking', sql`b.id`)}
        and not exists (select 1 from donation_receipt_bookings l
          join donation_receipts r on r.tenant_id = l.tenant_id and r.id = l.receipt_id
          where l.tenant_id = b.tenant_id and l.booking_id = b.id and r.status <> 'void')
      order by c.display_name, b.booking_date, b.id`);
    return {
      year,
      data: (res.rows as Record<string, unknown>[]).map((r) => ({
        ...r,
        amount: fromMinor(Number(r.amount)),
        fee: r.account === '4090',
        endowment: r.account === '2041',
      })),
    };
  }

  async list(query: ReceiptListQueryDto) {
    const res = await this.db
      .execute(sql`select ${COLUMNS} from donation_receipts r
      where r.tenant_id = ${tenantId()}
        ${query.status ? sql`and r.status = ${query.status}` : sql``}
        ${query.year ? sql`and extract(year from coalesce(r.donated_on, r.period_to)) = ${query.year}` : sql``}
      order by r.created_at desc, r.id`);
    const rows = res.rows as ReceiptRow[];
    return { data: rows.map(shape), total: rows.length };
  }

  private async row(id: string, exec: DbExecutor, lock = false) {
    const res =
      await exec.execute(sql`select ${COLUMNS} from donation_receipts r
      where r.tenant_id = ${tenantId()} and r.id = ${id} ${lock ? sql`for update` : sql``}`);
    const row = res.rows[0] as ReceiptRow | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return row;
  }

  async get(id: string) {
    return shape(await this.row(id, this.db));
  }

  async save(dto: SaveReceiptDto, id?: string) {
    return masterdataWrite(this.databaseService, async (tx) => {
      const before = id ? await this.row(id, tx, true) : null;
      if (before && before.status !== 'draft') throw notDraft();
      const own = await readOwnCompany(tx);
      const { content, bookingIds } = await this.content(tx, dto, own, id);
      const receiptId = id ?? randomUUID();
      const actor = currentTenant().email;
      const single = content.collective ? null : content.items[0].date;
      const values = {
        kind: dto.kind,
        collective: content.collective,
        contact_id: dto.contact_id ?? null,
        partner_id: dto.partner_id ?? null,
        donor_name: content.donor.name,
        donor_address: content.donor.address,
        amount: content.amount,
        donated_on: single,
        period_from: content.period_from,
        period_to: content.period_to,
        content: JSON.stringify(content),
      };
      if (before)
        await tx.execute(sql`update donation_receipts set
          ${sql.join(
            Object.entries(values).map(
              ([key, value]) => sql`${sql.identifier(key)} = ${value}`,
            ),
            sql`, `,
          )}, updated_at = clock_timestamp()
          where tenant_id = ${tenantId()} and id = ${receiptId}`);
      else
        await tx.execute(sql`insert into donation_receipts
          (id, tenant_id, created_by, ${sql.join(
            Object.keys(values).map((key) => sql.identifier(key)),
            sql`, `,
          )}) values (${receiptId}, ${tenantId()}, ${actor}, ${sql.join(
            Object.values(values).map((value) => sql`${value}`),
            sql`, `,
          )})`);
      await tx.execute(
        sql`delete from donation_receipt_bookings where tenant_id = ${tenantId()} and receipt_id = ${receiptId}`,
      );
      for (const bookingId of bookingIds)
        await tx.execute(
          sql`insert into donation_receipt_bookings (tenant_id, receipt_id, booking_id)
            values (${tenantId()}, ${receiptId}, ${bookingId})`,
        );
      const after = await this.row(receiptId, tx);
      await writeAudit(tx, {
        actor,
        action: before ? 'donation_receipt.update' : 'donation_receipt.create',
        entity: 'donation_receipt',
        entityId: receiptId,
        before,
        after,
      });
      return shape(after);
    });
  }

  private async content(
    tx: DbExecutor,
    dto: SaveReceiptDto,
    own: OwnCompany,
    receiptId?: string,
  ): Promise<{ content: ReceiptContent; bookingIds: string[] }> {
    const fail = (field: string, message: string): never => {
      throw new BadRequestException({
        error: 'receipt_invalid',
        message,
        fields: [{ field, message }],
      });
    };
    const permission = await this.permission(today(), tx);
    if (!permission.issuer_type)
      throw new ConflictException({
        error: permission.reason,
        message: permission.message,
      });
    const collective = dto.collective === true;
    if (collective && dto.kind !== 'money')
      fail('collective', 'Eine Sammelbestätigung gibt es nur für Geldspenden.');
    if (!collective && dto.items.length !== 1)
      fail('items', 'Eine Einzelbestätigung gilt für genau eine Zuwendung.');
    const items = [...dto.items].sort((a, b) => a.date.localeCompare(b.date));
    if (items.some((i) => i.date > today()))
      fail('items', 'Der Tag der Zuwendung liegt in der Zukunft.');
    if (dto.no_excluded_fee && items.some((i) => i.fee))
      fail(
        'no_excluded_fee',
        'In der Bestätigung steckt ein Mitgliedsbeitrag. Entferne ihn oder den Haken.',
      );
    if (dto.kind === 'goods') {
      if (!dto.goods_description)
        fail(
          'goods_description',
          'Beschreibe die Sache genau, mit Alter, Zustand und Kaufpreis.',
        );
      if (!dto.goods_origin)
        fail('goods_origin', 'Woher stammt die Sache: Betrieb oder privat?');
      if (!dto.value_basis)
        fail(
          'value_basis',
          'Schreib dazu, wie der Wert ermittelt wurde (§ 50 Abs. 7 EStDV).',
        );
    }
    if (dto.kind === 'waiver' && !dto.waiver_basis)
      fail(
        'waiver_basis',
        'Aus welchem Vertrag oder welcher Satzung kommt der Anspruch (§ 10b Abs. 3 EStG)?',
      );
    let name = dto.donor_name ?? '';
    let address = dto.donor_address ?? '';
    if (dto.contact_id) {
      const res =
        await tx.execute(sql`select c.display_name, a.street, a.zip, a.city
        from contacts c left join lateral (select * from contact_addresses a
          where a.tenant_id = c.tenant_id and a.contact_id = c.id
          order by (a.street <> '') desc, a.id limit 1) a on true
        where c.tenant_id = ${tenantId()} and c.id = ${dto.contact_id}`);
      const contact = res.rows[0] as Record<string, string | null> | undefined;
      if (!contact) return fail('contact_id', 'Diesen Kontakt gibt es nicht.');
      name ||= contact.display_name ?? '';
      address ||= [
        contact.street,
        [contact.zip, contact.city].filter(Boolean).join(' '),
      ]
        .filter(Boolean)
        .join('\n');
    }
    if (!name) fail('donor_name', 'Wer hat gespendet?');
    if (!address)
      fail(
        'donor_address',
        'Die Anschrift des Spenders muss auf die Bestätigung.',
      );
    const purpose = dto.purpose ?? permission.purposes ?? '';
    // A party confirms the purposes of its statutes, nothing else.
    if (!purpose && permission.issuer_type !== 'party')
      fail('purpose', 'Wofür wird die Zuwendung verwendet?');
    const bookingIds = await this.checkBookings(tx, dto, receiptId);
    const amount = items.reduce((sum, i) => sum + toMinor(i.amount), 0);
    const { notice } = permission;
    return {
      bookingIds,
      content: {
        issuer_type: permission.issuer_type,
        kind: dto.kind,
        collective,
        issuer: {
          name: own.name,
          street: own.street,
          zip: own.zip,
          city: own.city,
        },
        donor: { name, address },
        amount,
        amount_words: amountInWords(amount),
        period_from: collective ? (dto.period_from ?? items[0].date) : null,
        period_to: collective ? (dto.period_to ?? items.at(-1)!.date) : null,
        items: items.map((i) => ({
          date: i.date,
          amount: toMinor(i.amount),
          fee: i.fee === true,
          waiver: dto.kind === 'waiver' || i.waiver === true,
          endowment: i.endowment === true,
          ...(i.booking_id ? { booking_id: i.booking_id.toLowerCase() } : {}),
        })),
        purpose,
        notice: notice && {
          ...notice,
          tax_number: own.tax_number,
          assessment_period: dto.assessment_period ?? '',
          purposes: permission.purposes,
        },
        no_excluded_fee: dto.no_excluded_fee === true,
        not_consumable: dto.not_consumable === true,
        goods:
          dto.kind === 'goods'
            ? {
                description: dto.goods_description!,
                origin: dto.goods_origin!,
                documents: dto.goods_documents === true,
              }
            : null,
        records: {
          value_basis: dto.value_basis ?? '',
          waiver_basis: dto.waiver_basis ?? '',
        },
        place: own.city,
        issued_on: null,
      },
    };
  }

  /** A booking is confirmed once only, and never above its amount. */
  private async checkBookings(
    tx: DbExecutor,
    dto: SaveReceiptDto,
    receiptId?: string,
  ): Promise<string[]> {
    const ids = dto.items.flatMap((i) =>
      i.booking_id ? [i.booking_id.toLowerCase()] : [],
    );
    if (!ids.length) return [];
    if (new Set(ids).size !== ids.length)
      throw new BadRequestException({ error: 'booking_twice' });
    const res =
      await tx.execute(sql`select b.id, b.amount, b.status, b.reversal_of,
        (select coalesce(r.number, 'Entwurf') from donation_receipt_bookings l
          join donation_receipts r on r.tenant_id = l.tenant_id and r.id = l.receipt_id
          where l.tenant_id = b.tenant_id and l.booking_id = b.id and r.status <> 'void'
            ${receiptId ? sql`and r.id <> ${receiptId}` : sql``} limit 1) as receipt
      from bookings b where b.tenant_id = ${tenantId()} and b.type = 'entry'
        and b.id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`);
    const found = new Map(
      (
        res.rows as {
          id: string;
          amount: string;
          status: string;
          reversal_of: string | null;
          receipt: string | null;
        }[]
      ).map((r) => [r.id, r]),
    );
    for (const item of dto.items) {
      if (!item.booking_id) continue;
      const booking = found.get(item.booking_id.toLowerCase());
      if (!booking || booking.status === 'reversed' || booking.reversal_of)
        throw new ConflictException({
          error: 'booking_not_available',
          message:
            'Eine der Buchungen gibt es nicht mehr oder sie ist storniert.',
        });
      if (booking.receipt)
        throw new ConflictException({
          error: 'donation_already_confirmed',
          message: `Diese Zuwendung steht schon in der Bestätigung ${booking.receipt}.`,
        });
      if (toMinor(item.amount) > Number(booking.amount))
        throw new ConflictException({
          error: 'amount_above_booking',
          message: `Gebucht sind nur ${formatDe(Number(booking.amount))} €.`,
        });
    }
    return ids;
  }

  async issue(id: string, dto: IssueReceiptDto) {
    return masterdataWrite(this.databaseService, async (tx) => {
      const row = await this.row(id, tx, true);
      if (row.status !== 'draft') throw notDraft();
      const issuedOn = dto.issued_on ?? today();
      if (issuedOn > today())
        throw new BadRequestException({
          error: 'issue_date_in_future',
          message: 'Das Datum der Bestätigung liegt in der Zukunft.',
        });
      const permission = await this.permission(issuedOn, tx);
      if (!permission.allowed)
        throw new ConflictException({
          error: permission.reason,
          message: permission.message,
        });
      const own = await readOwnCompany(tx);
      const stored = row.content;
      const content: ReceiptContent = {
        ...stored,
        // Issuer and notice as they are on the day of issue.
        issuer: {
          name: own.name,
          street: own.street,
          zip: own.zip,
          city: own.city,
        },
        notice: permission.notice && {
          ...permission.notice,
          tax_number: own.tax_number,
          assessment_period: stored.notice?.assessment_period ?? '',
          purposes: permission.purposes ?? '',
        },
        place: dto.place || own.city,
        issued_on: issuedOn,
      };
      const last = content.items.at(-1)!.date;
      const missing = [
        !own.street || !own.city ? 'eure Anschrift' : '',
        content.notice && !own.tax_number ? 'eure Steuernummer' : '',
        content.notice && !content.notice.tax_office ? 'euer Finanzamt' : '',
        content.notice && !content.notice.purposes
          ? 'die Zwecke aus dem Bescheid'
          : '',
        content.notice?.kind === 'exemption' &&
        !content.notice.assessment_period
          ? 'der Zeitraum aus dem Freistellungsbescheid'
          : '',
        !content.place ? 'der Ort' : '',
      ].filter(Boolean);
      if (missing.length)
        throw new ConflictException({
          error: 'receipt_incomplete',
          message: `Es fehlt noch: ${missing.join(', ')}.`,
          missing,
        });
      if (issuedOn < last)
        throw new BadRequestException({
          error: 'issue_date_before_donation',
          message:
            'Die Bestätigung kann nicht vor der Zuwendung ausgestellt werden.',
        });
      // A linked booking may have been reversed since the draft.
      if (row.booking_ids.length) {
        const gone = await tx.execute(sql`select 1 from bookings
          where tenant_id = ${tenantId()} and (status = 'reversed' or reversal_of is not null)
            and id in (${sql.join(
              row.booking_ids.map((b) => sql`${b}::uuid`),
              sql`, `,
            )}) limit 1`);
        if (gone.rows.length)
          throw new ConflictException({
            error: 'booking_not_available',
            message:
              'Eine der Buchungen wurde storniert. Passe den Entwurf an.',
          });
      }
      const number = await this.nextNumber(tx, Number(issuedOn.slice(0, 4)));
      const pdf = await this.render(content, number);
      const actor = currentTenant().email;
      await tx.execute(sql`update donation_receipts set status = 'issued', number = ${number},
        content = ${JSON.stringify({ ...content, source: RECEIPT_SOURCE, sample: receiptLayout(content).sample })}::jsonb,
        issued_on = ${issuedOn}, issued_by = ${actor}, pdf_b64 = ${pdf.toString('base64')},
        pdf_sha256 = ${createHash('sha256').update(pdf).digest('hex')}, updated_at = clock_timestamp()
        where tenant_id = ${tenantId()} and id = ${id}`);
      const after = await this.row(id, tx);
      await writeAudit(tx, {
        actor,
        action: 'donation_receipt.issue',
        entity: 'donation_receipt',
        entityId: id,
        before: row,
        after,
      });
      return shape(after);
    });
  }

  /** Continuous numbers per year; the first receipt creates the range. */
  private async nextNumber(tx: DbExecutor, year: number): Promise<string> {
    const known = await tx.execute(sql`select 1 from number_ranges
      where tenant_id = ${tenantId()} and kind = 'donation'
        and (year = ${year} or (year is null and ${year} = extract(year from now())))
        and ${workflowRecordFilter('number_range', sql`number_ranges.id`)} limit 1`);
    if (!known.rows.length)
      await tx.execute(sql`insert into number_ranges (id, tenant_id, kind, prefix, letter, year, current)
        values (${randomUUID()}, ${tenantId()}, 'donation', '', 'Z', ${year}, 0) on conflict do nothing`);
    return this.numbers.nextNumber('donation', tx, year);
  }

  private async render(content: ReceiptContent, number: string | null) {
    try {
      return await renderReceiptPdf(content, number);
    } catch (error) {
      if (error instanceof ReceiptTooLongError)
        throw new ConflictException({
          error: 'receipt_too_long',
          message:
            'Die Bestätigung darf nur eine Seite lang sein. Kürze die Beschreibung oder den Zweck.',
        });
      throw error;
    }
  }

  async pdf(id: string): Promise<{ filename: string; bytes: Buffer }> {
    const row = await this.row(id, this.db);
    if (row.status === 'draft')
      return {
        filename: 'Zuwendungsbestaetigung-Entwurf.pdf',
        bytes: await this.render(row.content, null),
      };
    const res = await this.db.execute(
      sql`select pdf_b64 from donation_receipts where tenant_id = ${tenantId()} and id = ${id}`,
    );
    const bytes = Buffer.from(
      (res.rows[0] as { pdf_b64: string | null }).pdf_b64 ?? '',
      'base64',
    );
    if (
      createHash('sha256').update(bytes).digest('hex') !== row.pdf_sha256 ||
      !bytes.length
    )
      throw new ConflictException({ error: 'document_integrity_failed' });
    return { filename: `Zuwendungsbestaetigung-${row.number}.pdf`, bytes };
  }

  /** Number, content and copy stay; the donations become free again. */
  async void(id: string, reason: string) {
    return masterdataWrite(this.databaseService, async (tx) => {
      const before = await this.row(id, tx, true);
      if (before.status !== 'issued')
        throw new ConflictException({
          error: 'receipt_not_issued',
          message: 'Nur eine ausgestellte Bestätigung kann ungültig werden.',
        });
      const actor = currentTenant().email;
      await tx.execute(sql`update donation_receipts set status = 'void', voided_at = clock_timestamp(),
        voided_by = ${actor}, void_reason = ${reason}, updated_at = clock_timestamp()
        where tenant_id = ${tenantId()} and id = ${id}`);
      const after = await this.row(id, tx);
      await writeAudit(tx, {
        actor,
        action: 'donation_receipt.void',
        entity: 'donation_receipt',
        entityId: id,
        reason,
        before,
        after,
      });
      return shape(after);
    });
  }

  async remove(id: string) {
    return masterdataWrite(this.databaseService, async (tx) => {
      const before = await this.row(id, tx, true);
      if (before.status !== 'draft') throw notDraft();
      await tx.execute(
        sql`delete from donation_receipts where tenant_id = ${tenantId()} and id = ${id}`,
      );
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'donation_receipt.delete',
        entity: 'donation_receipt',
        entityId: id,
        before,
      });
      return { ok: true };
    });
  }
}

const notDraft = () =>
  new ConflictException({
    error: 'receipt_not_draft',
    message:
      'Die Bestätigung ist schon ausgestellt. Mach sie ungültig und stelle eine neue aus.',
  });

function shape(row: ReceiptRow) {
  const time = (v: string | null) => (v ? new Date(v).toISOString() : null);
  return {
    ...row,
    amount: fromMinor(Number(row.amount)),
    content: {
      ...row.content,
      amount: fromMinor(row.content.amount),
      items: row.content.items.map((i) => ({
        ...i,
        amount: fromMinor(i.amount),
      })),
    },
    voided_at: time(row.voided_at),
    created_at: time(row.created_at),
    updated_at: time(row.updated_at),
  };
}
