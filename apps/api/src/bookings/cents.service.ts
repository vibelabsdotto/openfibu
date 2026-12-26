import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { DbExecutor } from '../common/audit';
import { masterdataWrite } from '../common/masterdata-history';
import { readOwnCompany } from '../common/own-company';
import { assertPeriodOpen } from '../common/periods';
import { deDate, reportPdf } from '../common/report-output';
import { ROUNDING_DIFFERENCE_SUBCASE } from '../common/tax-cases';
import { tenantId } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { DocumentsService } from '../documents/documents.service';
import { formatDe, formatPlain } from '../money';
import { BookingsService } from './bookings.service';
import { applyWholeCents, roundingResidues, wholeCentsPreview } from './cents';
import type { RoundingDifferenceDto } from './dto';
import { kontierungDigest } from './kontierung-preview';

const ACCOUNT = '6300';

/** Whole cents in the journal: open drafts are rounded, posted remainders get
 * a booking of their own. */
@Injectable()
export class CentsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly documents: DocumentsService,
    private readonly bookings: BookingsService,
  ) {}

  private read<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      return fn(tx);
    });
  }

  wholeCents() {
    return this.read((tx) => wholeCentsPreview(tx, tenantId()));
  }

  applyWholeCents(expectedFingerprint: string, actor: string) {
    return masterdataWrite(this.database, (tx) =>
      applyWholeCents(tx, tenantId(), expectedFingerprint, actor),
    );
  }

  roundingDifference(period: string) {
    return this.read((tx) => this.plan(tx, period));
  }

  private async plan(tx: DbExecutor, period: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period))
      throw new BadRequestException({ error: 'bad_period' });
    const [year, month] = period.split('-').map(Number);
    const date = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    const { fiscal_year, accounts } = await roundingResidues(
      tx,
      tenantId(),
      date,
    );
    const items = accounts.filter((a) => a.account_number !== ACCOUNT);
    const target = (
      await tx.execute(
        sql`select id,number,name from chart_of_accounts where tenant_id=${tenantId()} and framework='04' and number=${ACCOUNT}`,
      )
    ).rows[0] as { id: string; number: string; name: string } | undefined;
    const blocking_issues: Array<{ code: string; message: string }> = [];
    if (items.some((a) => a.framework !== '04'))
      blocking_issues.push({
        code: 'rounding_difference_framework_unsupported',
        message: 'Rundungsdifferenzen lassen sich nur im SKR04 buchen.',
      });
    if (items.length && !target)
      blocking_issues.push({
        code: 'rounding_difference_account_missing',
        message: `Das Konto ${ACCOUNT} (Sonstige betriebliche Aufwendungen) fehlt. Bitte im Kontenplan anlegen.`,
      });
    return {
      period,
      date,
      fiscal_year,
      account_number: ACCOUNT,
      account_id: target?.id ?? null,
      account_name: target?.name ?? null,
      items: items.map((a) => ({
        ...a,
        difference_eur: formatPlain(a.difference, 4),
      })),
      blocking_issues,
      fingerprint: kontierungDigest({
        version: 'rounding-difference-v1',
        tenant: tenantId(),
        date,
        target,
        items,
      }),
    };
  }

  /** One draft per account, all with the same voucher. */
  async bookRoundingDifference(dto: RoundingDifferenceDto, actor: string) {
    const check = async (tx: DbExecutor) => {
      const plan = await this.plan(tx, dto.period);
      if (plan.fingerprint !== dto.expected_fingerprint)
        throw new ConflictException({
          error: 'rounding_difference_changed',
          message:
            'Die Salden haben sich inzwischen geändert. Bitte die Vorschau neu laden.',
        });
      if (plan.blocking_issues.length)
        throw new ConflictException({
          error: plan.blocking_issues[0].code,
          message: plan.blocking_issues[0].message,
          blocking_issues: plan.blocking_issues,
        });
      if (!plan.items.length)
        throw new ConflictException({
          error: 'rounding_difference_none',
          message: 'Alle Konten stehen auf ganzen Cent. Es ist nichts zu tun.',
        });
      await assertPeriodOpen(tx, plan.date);
      return plan;
    };
    const plan = await this.read(check);
    const own = await readOwnCompany(this.database.db);
    const number = `RD-${plan.date}-${randomUUID().slice(0, 8)}`;
    const document = await this.documents.create(
      { date: plan.date, number, info: 'Eigenbeleg Rundungsdifferenzen' },
      {
        filename: `${number}.pdf`,
        buffer: await reportPdf({
          title: 'Eigenbeleg Rundungsdifferenzen',
          issuer: own.name,
          subtitle: `Stand ${deDate(plan.date)}, ${number}`,
          sections: [
            {
              heading: 'Salden mit Bruchteilen eines Cents',
              note: `Frühere Buchungen enthielten mehr als zwei Nachkommastellen. Die Salden werden über Konto ${ACCOUNT} auf ganze Cent gestellt.`,
              columns: ['Konto', 'Saldo', 'Differenz'],
              rows: plan.items.map((a) => ({
                cells: [
                  `${a.account_number} ${a.account_name}`,
                  formatDe(a.balance, 4),
                  formatDe(a.difference, 4),
                ],
              })),
            },
          ],
        }),
      },
    );
    return masterdataWrite(this.database, async (tx) => {
      const { items, date, account_id } = await check(tx);
      const ids: string[] = [];
      for (const item of items) {
        const up = item.difference > 0;
        ids.push(
          await this.bookings.createInTransaction(
            tx,
            {
              type: 'entry',
              booking_date: date,
              coa_id: up ? item.account_id : account_id,
              counter_coa_id: up ? account_id : item.account_id,
              amount_eur: formatPlain(Math.abs(item.difference), 4),
              currency: 'EUR',
              document_id: document.id,
              document_number: number,
              notes: `Rundungsdifferenz Konto ${item.account_number}`,
              posting_kind: 'manual',
              tax_category: 'non-taxable-outside-exchange',
              tax_subcase: ROUNDING_DIFFERENCE_SUBCASE,
              tax_rate_status: 'not-applicable',
              tax_rate: null,
              tax_amount: 0,
              input_tax_deduction: 'not-applicable',
            },
            actor,
            true,
          ),
        );
      }
      return { period: dto.period, date, ids, document_id: document.id };
    });
  }
}
