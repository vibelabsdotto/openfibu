import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { BookingsService } from '../bookings/bookings.service';
import { isWithheldInterest } from '../common/tax-cases';
import { masterdataWrite } from '../common/masterdata-history';
import { currentTenant, tenantId } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { DocumentsService } from '../documents/documents.service';
import { fromMinor } from '../money';
import { SkrService } from '../skr/skr.service';
import { closingFile } from './annual-files';
import { AnnualService, type ClosingKey } from './annual.service';

/** Turns a proposal into a draft on the normal booking path: own voucher,
 * missing accounts, draft with its tax case. Posting stays a separate step. */
@Injectable()
export class AnnualBookingsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly annual: AnnualService,
    private readonly documents: DocumentsService,
    private readonly accounts: SkrService,
    private readonly bookings: BookingsService,
  ) {}

  async draft(year: ClosingKey, key: string): Promise<void> {
    if (currentTenant().role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
    const annual = await this.annual.read((tx) =>
      this.annual.withProposals(tx, year),
    );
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
    for (const { number, name } of proposal.new_accounts)
      await this.accounts.create({ framework: '04', number, name });
    const result = await this.database.db.execute(
      sql`select id, number from chart_of_accounts where tenant_id=${tenantId()}
        and framework='04' and number in (${proposal.debit}, ${proposal.credit})`,
    );
    const ids = new Map(
      (result.rows as Array<{ id: string; number: string }>).map((a) => [
        a.number,
        a.id,
      ]),
    );
    const voucher = await closingFile(annual, `eigenbeleg-${key}.pdf`, {
      draft: false,
      created: new Date(),
    });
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
    // Same lock as the use of the result: whoever comes second sees the draft
    // of the first and stops.
    await masterdataWrite(this.database, async (tx) => {
      const now = (await this.annual.withProposals(tx, year)).proposals!.find(
        (p) => p.key === key,
      );
      if (now?.status !== 'open' || now.amount !== proposal.amount)
        throw new ConflictException({
          error: 'closing_proposal_changed',
          message:
            now?.note ??
            'Der Vorschlag hat sich inzwischen geändert. Bitte neu laden.',
          booking_id: now?.booking_id,
        });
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
    });
  }
}
