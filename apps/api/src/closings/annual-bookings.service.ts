import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { CashClosing } from '../annual-accounts/cash-closing';
import type { AnnualClosing } from '../annual-accounts/closing';
import type { BookingProposal } from '../annual-accounts/proposals';
import { BookingsService } from '../bookings/bookings.service';
import { type DbExecutor, writeAudit } from '../common/audit';
import { isWithheldInterest } from '../common/tax-cases';
import { masterdataWrite } from '../common/masterdata-history';
import { monthName } from '../common/periods';
import { currentTenant, tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { DatabaseService } from '../database/database.service';
import { deleteDocumentOriginal } from '../documents/document-storage';
import { DocumentsService } from '../documents/documents.service';
import { fromMinor } from '../money';
import {
  commitPeriodLock,
  inspectPeriodLock,
  PERIOD_LOCK_VERSION,
} from '../periods/period-lock';
import { SkrService } from '../skr/skr.service';
import { closingFile } from './annual-files';
import { AnnualService, type ClosingKey } from './annual.service';

/** Costs, then taxes, then the reserve: each waits for the one before. */
const MAX_ROUNDS = 6;

export interface BookedProposal {
  title: string;
  date: string;
  debit: string;
  credit: string;
  amount: number;
}

/** Turns proposals into entries on the normal booking path: own voucher,
 * missing accounts, draft with its tax case, lock of the month. */
@Injectable()
export class AnnualBookingsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly annual: AnnualService,
    private readonly documents: DocumentsService,
    private readonly accounts: SkrService,
    private readonly bookings: BookingsService,
  ) {}

  /** One draft. Posting stays a separate step. */
  async draft(year: ClosingKey, key: string): Promise<void> {
    await this.write(async (tx, files) => {
      const { annual } = await this.annual.withProposals(tx, year);
      const proposal = annual.proposals!.find((p) => p.key === key);
      if (!proposal) throw new NotFoundException({ error: 'not_found' });
      if (proposal.status !== 'open')
        throw new ConflictException({
          error: `closing_proposal_${proposal.status}`,
          message:
            proposal.note ??
            'Der Entwurf ist schon angelegt. Bitte prüfen und festschreiben.',
          booking_id: proposal.booking_id,
        });
      if (proposal.replaces)
        throw new ConflictException({
          error: 'closing_proposal_replaces',
          message: `${proposal.title}: ${proposal.note} Das geht nur mit „Alles buchen“, damit Storno und neue Buchung zusammen entstehen.`,
          booking_id: proposal.replaces,
        });
      await this.create(tx, annual, proposal, files);
    });
  }

  /** All closing entries at once. A locked month is opened and locked again in
   * the same transaction, so either everything is booked or nothing. */
  async bookAll(
    year: ClosingKey,
    reason: string,
    /** Refuses if something else would be booked than what was confirmed. */
    expected?: readonly string[],
  ): Promise<{ booked: BookedProposal[]; months: string[] }> {
    return this.write(async (tx, files) => {
      const actor = currentTenant().email;
      const booked: BookedProposal[] = [];
      const months = new Set<string>();
      const reopened = new Set<string>();
      let { annual } = await this.annual.withProposals(tx, year);
      const first = annual;
      await this.assertNoOtherDrafts(tx, annual);
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        const ready = annual.proposals!.filter(bookable);
        const wrong = annual.proposals!.find(
          (p) => p.status === 'draft' && p.differs,
        );
        if (wrong)
          throw new ConflictException({
            error: 'closing_draft_differs',
            message: `${wrong.title}: ${wrong.note}`,
            booking_id: wrong.booking_id,
          });
        if (
          round === 0 &&
          expected &&
          ready
            .map((p) => `${p.key}:${p.amount}`)
            .sort()
            .join() !== [...expected].sort().join()
        )
          throw new ConflictException({
            error: 'closing_proposals_changed',
            message:
              'Die Abschlussbuchungen haben sich inzwischen geändert. Es ist nichts gebucht. Bitte die neuen Beträge prüfen und noch einmal bestätigen.',
          });
        if (!ready.length) break;
        const touched = [...new Set(ready.map((p) => p.date.slice(0, 7)))];
        for (const month of await this.unlock(tx, touched, reason))
          reopened.add(month);
        for (const proposal of ready) {
          if (proposal.replaces)
            await this.bookings.reverseInTransaction(
              tx,
              proposal.replaces,
              actor,
              `Ersetzt durch neue Abschlussbuchung${reason ? `: ${reason}` : ''}`,
            );
          if (proposal.status !== 'draft' && !proposal.cancels)
            await this.create(tx, annual, proposal, files);
          const { title, date, debit, credit, amount } = proposal;
          booked.push({ title, date, debit, credit, amount });
        }
        const { period } = annual;
        for (const month of touched.sort()) {
          months.add(month);
          await this.lock(
            tx,
            month,
            reason || `Abschlussbuchungen ${period.year}`,
          );
        }
        annual = await this.annual.carryConfirmations(
          tx,
          annual,
          await this.annual.withProposals(tx, year),
        );
      }
      if (!booked.length)
        throw new ConflictException({
          error: 'closing_nothing_to_book',
          message: nothingToBook(annual),
        });
      await writeAudit(tx, {
        actor,
        action: 'closing.book',
        entity: 'closing',
        entityId: randomUUID(),
        reason: reason || `Abschlussbuchungen ${first.period.year}`,
        after: {
          year: first.period.year,
          reopened: [...reopened].sort(),
          locked: [...months].sort(),
          entries: booked,
        },
      });
      return { booked, months: [...months].sort() };
    });
  }

  /** One transaction for all services. The vouchers lie outside the database
   * and go again if it rolls back. */
  private async write<T>(
    fn: (tx: DbExecutor, files: string[]) => Promise<T>,
  ): Promise<T> {
    if (currentTenant().role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
    const files: string[] = [];
    let finished = false;
    try {
      return await masterdataWrite(this.database, async (tx) => {
        const result = await this.database.joining(tx, () => fn(tx, files));
        finished = true;
        return result;
      });
    } catch (error) {
      // Once everything is written the commit may have worked all the same.
      if (!finished)
        for (const path of files)
          await deleteDocumentOriginal(path).catch(() => undefined);
      throw error;
    }
  }

  private async create(
    tx: DbExecutor,
    annual: AnnualClosing | CashClosing,
    proposal: BookingProposal,
    files: string[],
  ): Promise<void> {
    for (const { number, name } of proposal.new_accounts)
      if (!(await this.accountIds(tx, [number])).size)
        await this.accounts.create({ framework: '04', number, name });
    const ids = await this.accountIds(tx, [proposal.debit, proposal.credit]);
    const voucher = await closingFile(
      annual,
      `eigenbeleg-${proposal.key}.pdf`,
      {
        draft: false,
        unsigned: false,
        created: new Date(),
      },
    );
    const document = await this.documents.create(
      {
        date: proposal.date,
        info: `Eigenbeleg ${proposal.document_number}: ${proposal.title}`,
      },
      {
        filename: `${proposal.document_number.replace('/', '-')}.pdf`,
        buffer: voucher!.content,
      },
    );
    const stored = await tx.execute(
      sql`select path from documents where tenant_id=${tenantId()} and id=${document.id}::uuid`,
    );
    files.push((stored.rows as Array<{ path: string }>)[0].path);
    await this.bookings.createInTransaction(
      tx,
      {
        type: 'entry',
        booking_date: proposal.date,
        coa_id: ids.get(proposal.debit),
        counter_coa_id: ids.get(proposal.credit),
        amount_eur: fromMinor(proposal.amount),
        currency: 'EUR',
        document_id: document.id,
        document_number: proposal.document_number,
        notes: proposal.title,
        rationale: proposal.reason,
        posting_kind: 'manual',
        ...(isWithheldInterest(proposal.debit, proposal.credit)
          ? {
              tax_category: 'exempt-sale-without-deduction',
              tax_subcase: 'section-4-nos-8-following',
              tax_context: { legal_basis: '§ 4 Nr. 8 UStG' },
              sphere: 'assets' as const,
            }
          : {
              tax_category: 'non-taxable-outside-exchange',
              tax_subcase: 'closing-entry',
            }),
        tax_rate_status: 'not-applicable',
        tax_rate: null,
        tax_amount_eur: 0,
        input_tax_deduction: 'not-applicable',
      },
      currentTenant().email,
    );
  }

  private async accountIds(tx: DbExecutor, numbers: readonly string[]) {
    const { rows } = await tx.execute(
      sql`select id, number from chart_of_accounts where tenant_id=${tenantId()}
        and framework='04' and number in (${sql.join(
          numbers.map((n) => sql`${n}`),
          sql`, `,
        )})`,
    );
    return new Map(
      (rows as Array<{ id: string; number: string }>).map((a) => [
        a.number,
        a.id,
      ]),
    );
  }

  /** The lock posts every draft of the month. Drafts of the daily business
   * must have been looked at before. */
  private async assertNoOtherDrafts(
    tx: DbExecutor,
    annual: AnnualClosing | CashClosing,
  ) {
    const own = new Set(annual.proposals!.map((p) => p.booking_id));
    const { from, to } = annual.period;
    const { rows } = await tx.execute(
      sql`select b.id, b.booking_date::text as day from bookings b
        where b.tenant_id=${tenantId()} and b.type='entry' and b.status='draft'
          and ${workflowRecordFilter('booking', sql`b.id`)}
          and coalesce(b.tax_date,b.booking_date)>=${from}::date
          and least(b.booking_date,coalesce(b.tax_date,b.booking_date))<=${to}::date
        order by b.booking_date`,
    );
    const other = (rows as Array<{ id: string; day: string }>).filter(
      (b) => !own.has(b.id),
    );
    if (other.length)
      throw new ConflictException({
        error: 'closing_drafts_open',
        message: `${other.length === 1 ? 'Ein Entwurf ist' : `${other.length} Entwürfe sind`} noch nicht festgeschrieben, ab ${monthName(other[0].day)}. Prüfe sie und sperre die Monate. Danach kannst du die Abschlussbuchungen buchen.`,
        ids: other.map((b) => b.id),
      });
  }

  /** Months that were locked. The reason is demanded as for any unlock. */
  private async unlock(
    tx: DbExecutor,
    months: readonly string[],
    reason: string,
  ): Promise<string[]> {
    const { rows } = await tx.execute(
      sql`select period from accounting_periods where tenant_id=${tenantId()} and locked
        and period in (${sql.join(
          months.map((m) => sql`${m}`),
          sql`, `,
        )}) order by period`,
    );
    const locked = (rows as Array<{ period: string }>).map((r) => r.period);
    if (!locked.length) return [];
    if (!reason)
      throw new BadRequestException({
        error: 'period_reason_required',
        message: `${locked.map(monthName).join(', ')} ist gesperrt. Schreib einen Grund dazu, dann wird der Monat geöffnet, gebucht und wieder gesperrt.`,
      });
    await tx.execute(
      sql`update accounting_periods set locked=false,locked_at=null,locked_by=null,note=${reason}
        where tenant_id=${tenantId()} and period in (${sql.join(
          locked.map((m) => sql`${m}`),
          sql`, `,
        )})`,
    );
    return locked;
  }

  private async lock(tx: DbExecutor, month: string, note: string) {
    const { preview } = await inspectPeriodLock(tx, tenantId(), month);
    if (!preview.can_lock)
      throw new ConflictException({
        error: 'period_lock_blocked',
        message: `${monthName(month)} lässt sich nicht sperren, deshalb ist nichts gebucht: ${[...new Set(preview.blocking_issues.map((i) => i.message))].join(' ')}`,
        blocking_issues: preview.blocking_issues,
      });
    await commitPeriodLock(
      tx,
      tenantId(),
      month,
      {
        version: PERIOD_LOCK_VERSION,
        expected_fingerprint: preview.fingerprint,
        idempotency_key: randomUUID(),
        note,
      },
      currentTenant().email,
    );
    // The mark of the lock ends with it: the next round writes drafts again.
    await tx.execute(
      sql`select set_config('accounting.period_lock','off',true)`,
    );
  }
}

/** A draft that stands as proposed only needs the lock. */
const bookable = (p: BookingProposal) =>
  p.status === 'open' ||
  (p.status === 'waiting' && !!p.locked_period) ||
  (p.status === 'draft' && !p.differs);

function nothingToBook(annual: AnnualClosing | CashClosing): string {
  const waiting = annual.proposals!;
  if (!waiting.length) return 'Es ist alles gebucht.';
  const before = annual.items.filter(
    (i) => i.before_taxes && i.status === 'open',
  );
  return [
    'Noch kann nichts gebucht werden.',
    ...new Set(waiting.map((p) => `${p.title}: ${p.note ?? ''}`.trim())),
    ...(before.length
      ? [`Offen sind: ${before.map((i) => i.title).join(', ')}.`]
      : []),
  ].join(' ');
}
