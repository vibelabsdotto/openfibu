import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import {
  sizeAtDate,
  sizeClass,
  type AccountBalance,
  type SizeClass,
} from '../annual-accounts/statements';
import {
  partnerShares,
  splitByPartner,
} from '../annual-accounts/partner-balances';
import { BilanzService } from '../bilanz/bilanz.service';
import { BookingsService } from '../bookings/bookings.service';
import { type DbExecutor, writeAudit } from '../common/audit';
import { masterdataWrite } from '../common/masterdata-history';
import { assertPeriodOpen } from '../common/periods';
import { currentTenant, tenantId } from '../common/tenant';
import {
  deleteWorkflowRecord,
  workflowRecordFilter,
} from '../common/workflow-removal';
import { DatabaseService } from '../database/database.service';
import {
  addDays,
  pickFiscalYear,
  fiscalYearAt,
  previousFiscalYear,
  type FiscalYear,
  profileAt,
} from '../legal-forms/profile';
import { findLegalForm } from '../legal-forms/catalogue';
import {
  type CompanyPartner,
  type CompanyProfile,
  LegalFormsService,
  today,
} from '../legal-forms/legal-forms.service';
import type { LegalForm } from '../legal-forms/types';
import { formatPlain, toEur, toMinor } from '../money';
import { capitalDevelopment, type CapitalPartner } from './capital-development';
import {
  activeInYear,
  propose,
  type AppropriationFacts,
  type AppropriationRequest,
  type Finding,
  type PartnerFacts,
  type PlannedBooking,
} from './compute';
import type {
  AppropriationPreviewDto,
  CreateAppropriationDto,
  YearQueryDto,
} from './dto';
import {
  formLayout,
  formStatements,
  type FormFacts,
  type FormStatements,
} from './form-statements';

const RULE_VERSION = 'appropriation-v1';
type Row = Record<string, unknown>;

interface Company {
  profile: CompanyProfile;
  form: LegalForm;
  facts: FormFacts;
  profiles: CompanyProfile[];
  partners: CompanyPartner[];
  year: FiscalYear;
}

const minorOrNull = (v: number | null) => (v === null ? null : toMinor(v));

const partnerFacts = (p: CompanyPartner): PartnerFacts & CapitalPartner => ({
  id: p.id,
  role: p.role,
  name: p.name,
  account_digit: p.account_digit,
  accounts: p.accounts,
  share_parts: p.share_parts,
  contribution: toMinor(p.contribution),
  contribution_paid: minorOrNull(p.contribution_paid),
  liability_amount: minorOrNull(p.liability_amount),
  loss_participation: p.loss_participation,
  natural_person: p.natural_person,
  joined_on: p.joined_on,
  left_on: p.left_on,
});
/** A business with one owner works without an entry in the partner list. */
const SOLE_OWNER: PartnerFacts & CapitalPartner = {
  id: null,
  role: 'owner',
  name: '',
  account_digit: 0,
  accounts: {},
  share_parts: null,
  contribution: 0,
  contribution_paid: null,
  liability_amount: null,
  loss_participation: true,
  natural_person: true,
  joined_on: null,
  left_on: null,
};

const requestOf = (dto: AppropriationPreviewDto): AppropriationRequest => ({
  reserves: (dto.reserves ?? []).map((r) => ({
    key: r.key,
    ...(r.add === undefined ? {} : { add: toMinor(r.add) }),
    ...(r.release === undefined ? {} : { release: toMinor(r.release) }),
  })),
  advances: (dto.advances ?? []).map((a) => ({
    partner_id: a.partner_id,
    amount: toMinor(a.amount),
  })),
  shares: (dto.shares ?? []).map((a) => ({
    partner_id: a.partner_id,
    amount: toMinor(a.amount),
  })),
  general_partners_share: toMinor(dto.general_partners_share ?? 0),
  distribution: toMinor(dto.distribution ?? 0),
  credit_to_shares: dto.credit_to_shares ?? false,
  resolved_on: dto.resolved_on ?? null,
  payout_on: dto.payout_on ?? null,
  ...(dto.church_tax?.length
    ? {
        church_tax: dto.church_tax.map((c) => ({
          partner_id: c.partner_id,
          rate: c.rate,
          community: c.community ?? '',
        })),
      }
    : {}),
});

type Wanted = Pick<YearQueryDto, 'year' | 'ends_on'>;

/** Annual accounts by legal form, capital accounts of the partners and the
 * one way to use the result: proposal, check, booking, reversal. Bookings go
 * through the generic writer and are posted by the lock of their month. */
@Injectable()
export class AppropriationsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly legalForms: LegalFormsService,
    private readonly bilanz: BilanzService,
    private readonly bookings: BookingsService,
  ) {}

  // -- reports -------------------------------------------------------------

  /** Balance sheet and income statement in the order of the legal form. */
  async statements(
    wanted: Wanted,
    options: { full?: boolean; includeDrafts?: boolean } = {},
  ) {
    const company = await this.company(wanted);
    const now = await this.figures(company, company.year, options);
    const size = await this.size(company, now.statements);
    const layout =
      options.full || !size.applied
        ? ({ balance: 'full', income: 'full' } as const)
        : size.applied === 'micro'
          ? ({ balance: 'micro', income: 'micro' } as const)
          : size.applied === 'small'
            ? ({ balance: 'small', income: 'full' } as const)
            : ({ balance: 'full', income: 'full' } as const);
    const { statements } = now;
    return {
      fiscal_year: company.year,
      legal_form: company.form.key,
      legal_form_label: company.form.label,
      profit_method: company.profile.profit_method,
      size_class: size,
      layout: options.full ? 'full' : 'statutory',
      equity_basis: statements.equity_basis,
      lines_version: statements.lines_version,
      ...formLayout(statements, company.facts, layout),
      // § 158 Abs. 3 AktG: not with the shortened income statement.
      result_use:
        layout.income === 'micro' && statements.figures.used === 0
          ? []
          : statements.result_use,
      equity: statements.equity,
      totals: statements.totals,
      figures: statements.figures,
      issues: statements.issues,
      includes_drafts: options.includeDrafts ?? false,
      draft_issues: now.draft_issues.length,
      skipped_foreign: now.skipped_foreign,
    };
  }

  /** §§ 267, 267a HGB. The number of employees is not known here, so both
   * other limits must be kept; an entry in the profile always wins. */
  private async size(company: Company, current: FormStatements) {
    if (!company.form.closing.size_classes)
      return { applied: null, source: 'none' as const, computed: null };
    const sizeFacts = (s: FormStatements) => ({
      total: s.totals.size_total,
      revenue: s.totals.revenue,
      employees: Infinity,
    });
    const before = previousFiscalYear(company.profiles, company.year);
    let computed: SizeClass;
    if (before) {
      const previous = await this.figures(company, before, {});
      const facts = sizeFacts(previous.statements);
      computed = sizeClass(sizeFacts(current), {
        facts,
        // The class that applied then, as kept with the closing of that year.
        applied: (await this.closedSize(before)) ?? sizeAtDate(facts),
      });
    } else computed = sizeClass(sizeFacts(current), null);
    const stored = company.profile.size_class;
    return {
      applied: stored ?? computed,
      source: stored ? ('profile' as const) : ('computed' as const),
      computed,
    };
  }

  private async closedSize(year: FiscalYear): Promise<SizeClass | null> {
    const res = await this.database.db.execute<{ size: SizeClass | null }>(
      sql`select c.snapshot->'annual'->'size'->>'class' as size
        from closing_records c
        where c.tenant_id = ${tenantId()} and c.year = ${year.year}
          and c.part = ${year.part ?? 0}
          and c.snapshot->>'artifact_type' = 'annual-close'
          and not exists (select 1 from closing_events e
            where e.tenant_id = c.tenant_id and e.closing_id = c.id
              and e.type = 'rejected')
        order by c.version desc limit 1`,
    );
    return res.rows[0]?.size ?? null;
  }

  /** Development of the capital accounts per owner or partner. */
  async capitalAccounts(wanted: Wanted, includeDrafts = false) {
    const company = await this.company(wanted);
    const now = await this.figures(company, company.year, { includeDrafts });
    const supported = ['owner', 'partners', 'limited_partners'].includes(
      company.form.capital,
    );
    const withPartners =
      supported || company.form.capital === 'share_capital_with_partners';
    const partners = withPartners ? this.capitalPartners(company) : [];
    const result = now.statements.figures.result;
    const development = capitalDevelopment({
      from: company.year.from,
      to: company.year.to,
      result: supported ? result : 0,
      partners,
      postings: withPartners
        ? [...now.postings.values()]
            .flat()
            .filter((p) => p.account.startsWith('2'))
        : [],
    });
    const warnings: Finding[] = [];
    if (supported && company.profile.profit_method !== 'balance')
      warnings.push({
        code: 'cash_method',
        message:
          'Das Ergebnis stammt aus den Buchungen. Die EÜR kann davon abweichen, weil sie nach Zahlung rechnet.',
      });
    if (development.unassigned.length > 0)
      warnings.push({
        code: 'accounts_unassigned',
        message: `Diese Kapitalkonten gehören zu niemandem: ${development.unassigned.join(', ')}.`,
      });
    if (now.draft_issues.length > 0)
      warnings.push({
        code: 'drafts_incomplete',
        message: `${now.draft_issues.length} unfertige Entwürfe sind nicht enthalten.`,
      });
    return {
      supported: withPartners,
      fiscal_year: company.year,
      legal_form_label: company.form.label,
      partners_label: company.form.organs.partners,
      result,
      includes_drafts: includeDrafts,
      ...development,
      // A KGaA only shows what its general partners got.
      undistributed: supported ? development.undistributed : 0,
      warnings,
    };
  }

  async capitalAccountsCsv(wanted: Wanted, includeDrafts = false) {
    const report = await this.capitalAccounts(wanted, includeDrafts);
    const lines = [
      'geschaeftsjahr;von;bis;name;rolle;bereich;konten;anfang;einlagen;entnahmen;verguetung;ergebnisanteil;ende',
    ];
    const { year: y, from, to } = report.fiscal_year;
    for (const p of report.partners)
      for (const [area, columns, accounts] of [
        ['kapital', p.capital, p.accounts],
        ...(p.current
          ? [['verrechnung', p.current, p.current.accounts] as const]
          : []),
      ] as const)
        lines.push(
          [
            y,
            from,
            to,
            csvCell(p.name || 'Inhaber'),
            p.role,
            area,
            accounts.join(' '),
            ...[
              columns.opening,
              columns.contributions,
              columns.withdrawals,
              columns.remuneration,
              columns.result,
              columns.closing,
            ].map(toEur),
          ].join(';'),
        );
    return lines.join('\n') + '\n';
  }

  // -- appropriation -------------------------------------------------------

  async list(wanted: Wanted) {
    const company = await this.company(wanted);
    const [records, preview] = await Promise.all([
      this.records(this.database.db, company.year),
      this.preview({ year: wanted.year, ends_on: wanted.ends_on }),
    ]);
    return {
      fiscal_year: company.year,
      data: records.map((r) => ({
        ...r,
        // The result moved after the resolution was booked.
        stale:
          r.status === 'posted' &&
          r.kind === 'annual' &&
          r.result_amount !== preview.figures.result,
      })),
      total: records.length,
      proposal: preview,
    };
  }

  async preview(dto: AppropriationPreviewDto) {
    return (await this.plan(this.database.db, dto)).preview;
  }

  private async plan(exec: DbExecutor, dto: AppropriationPreviewDto) {
    const company = await this.company(dto, exec);
    const now = await this.figures(company, company.year, {
      includeDrafts: true,
      exec,
    });
    const records = await this.records(exec, company.year);
    const annualOpen = !records.some(
      (r) => r.kind === 'annual' && r.status === 'posted',
    );
    const closing = new Map(now.balances.map((b) => [b.number, b.closing]));
    const booked = new Map(
      now.balances
        .filter((b) => /^7(?:7[3-9]|8\d)\d$/.test(b.number))
        .map((b) => [b.number, b.closing - b.opening]),
    );
    const facts: AppropriationFacts = {
      capital: company.form.capital,
      reserve: company.form.reserve,
      charitable: company.profile.charitable,
      fiscal_year: company.year,
      result: now.statements.figures.result,
      carry: now.statements.figures.carry,
      booked,
      used_after_year_end: await this.usedAfter(exec, company.year.to),
      balances: closing,
      share_capital: minorOrNull(company.profile.share_capital),
      reserve_rate: company.profile.reserve_rate,
      reserve_minimum: minorOrNull(company.profile.reserve_minimum),
      reserve_cap_rate: company.profile.reserve_cap_rate,
      partners: this.appropriationPartners(company),
      annual_open: annualOpen,
    };
    const request = requestOf(dto);
    const proposal = propose(facts, request);
    const blockers = [...proposal.blockers];
    if (company.year.to >= today())
      blockers.push({
        code: 'year_not_ended',
        message: `Das Geschäftsjahr läuft noch bis ${german(company.year.to)}.`,
      });
    if (now.draft_issues.length > 0)
      blockers.push({
        code: 'drafts_incomplete',
        message: `${now.draft_issues.length} Entwürfe in diesem Zeitraum sind unfertig. Vervollständige sie zuerst, sonst stimmt das Ergebnis nicht.`,
      });
    if (now.skipped_foreign > 0)
      blockers.push({
        code: 'foreign_currency_open',
        message: `${now.skipped_foreign} Buchungen in fremder Währung haben noch keinen Euro-Betrag.`,
      });
    const accounts = await this.accountIds(exec, proposal.bookings);
    if (accounts.missing.length > 0)
      blockers.push({
        code: 'account_missing',
        message: `Diese Konten fehlen noch: ${accounts.missing.join(', ')}. Speichere das Unternehmensprofil erneut, dann werden sie angelegt.`,
      });
    const locked = await this.lockedMonths(
      exec,
      proposal.bookings.map((b) => b.date),
    );
    if (locked.length > 0)
      blockers.push({
        code: 'period_locked',
        message: `Der Monat ${locked.join(', ')} ist gesperrt. Entsperre ihn für diese Buchungen.`,
      });
    const kind = annualOpen ? ('annual' as const) : ('distribution' as const);
    if (!annualOpen && proposal.bookings.length === 0)
      blockers.push({
        code: 'nothing_to_book',
        message:
          'Trage einen Betrag ein, den du ausschütten oder zurücklegen willst.',
      });
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          version: RULE_VERSION,
          tenant: tenantId(),
          kind,
          year: company.year,
          request,
          figures: proposal.figures,
          bookings: proposal.bookings,
          blockers: blockers.map((b) => b.code),
        }),
      )
      .digest('hex');
    return {
      accounts: accounts.ids,
      request,
      preview: {
        ...proposal,
        blockers,
        can_book: proposal.supported && blockers.length === 0,
        kind,
        rule_version: RULE_VERSION,
        fingerprint,
        fiscal_year: company.year,
        legal_form: company.form.key,
        legal_form_label: company.form.label,
        assembly: company.form.organs.assembly,
        partners_label: company.form.organs.partners,
        warnings:
          company.profile.profit_method === 'balance'
            ? proposal.warnings
            : [
                ...proposal.warnings,
                {
                  code: 'cash_method',
                  message:
                    'Das Ergebnis stammt aus den Buchungen. Die EÜR kann davon abweichen, weil sie nach Zahlung rechnet.',
                },
              ],
      },
    };
  }

  /** Writes drafts through the generic booking writer. The lock of their
   * month checks evidence and posts them, like every other booking. */
  async create(dto: CreateAppropriationDto) {
    const {
      expected_fingerprint,
      idempotency_key,
      document_id,
      note = '',
      ...input
    } = dto;
    const actor = currentTenant().email;
    const id = idempotency_key.toLowerCase();
    await masterdataWrite(this.database, async (tx) => {
      const existing = await tx.execute(
        sql`select basis->>'fingerprint' as fingerprint from profit_appropriations
          where tenant_id = ${tenantId()} and id = ${id}`,
      );
      if (existing.rows.length > 0) {
        if (
          (existing.rows[0] as { fingerprint: string }).fingerprint !==
          expected_fingerprint
        )
          throw new ConflictException({ error: 'idempotency_conflict' });
        return;
      }
      const { preview, accounts, request } = await this.plan(tx, input);
      if (preview.fingerprint !== expected_fingerprint)
        throw new ConflictException({
          error: 'appropriation_changed',
          message: 'Die Zahlen haben sich geändert. Bitte neu prüfen.',
        });
      if (!preview.can_book)
        throw new ConflictException({
          error: 'appropriation_blocked',
          message: preview.blockers[0]?.message,
          blocking_issues: preview.blockers,
        });
      const basis = {
        rule_version: RULE_VERSION,
        fingerprint: preview.fingerprint,
        fiscal_year: preview.fiscal_year,
        legal_form: preview.legal_form,
        figures: preview.figures,
        share_basis: preview.share_basis,
        request,
      };
      const distribution = {
        reserves: preview.reserves,
        partners: preview.partners,
        distribution: preview.distribution,
      };
      await tx.execute(
        sql`insert into profit_appropriations (id, tenant_id, fiscal_year, fiscal_year_part, kind, status,
            result_amount, basis, distribution, resolved_on, paid_on, note, posted_at, created_by)
          values (${id}, ${tenantId()}, ${input.year}, ${preview.fiscal_year.part ?? 0}, ${preview.kind}, 'posted',
            ${preview.figures.result}, ${JSON.stringify(basis)}::jsonb,
            ${JSON.stringify(distribution)}::jsonb, ${request.resolved_on},
            ${request.payout_on}, ${note}, clock_timestamp(), ${actor})`,
      );
      // One group per day, so a month posts its own lines and no others.
      const groups = new Map<string, string>();
      for (const planned of preview.bookings) {
        await assertPeriodOpen(tx, planned.date);
        const bookingId = await this.bookings.createInTransaction(
          tx,
          {
            type: 'entry',
            booking_date: planned.date,
            coa_id: accounts.get(planned.debit),
            counter_coa_id: accounts.get(planned.credit),
            amount_eur: formatPlain(planned.amount, 4),
            currency: 'EUR',
            posting_kind: 'manual',
            tax_category: 'non-taxable-outside-exchange',
            tax_subcase: 'profit-appropriation',
            tax_rate_status: 'not-applicable',
            tax_rate: null,
            input_tax_deduction: 'not-applicable',
            document_number: `EV-${input.year}`,
            document_id,
            notes: planned.text,
          },
          actor,
        );
        const groupId = groups.get(planned.date) ?? randomUUID();
        groups.set(planned.date, groupId);
        // Changed only as a whole, by reversing the appropriation.
        await tx.execute(
          sql`update bookings set journal_draft_version = 'period-lock-v1',
              journal_group_id = ${groupId}
            where tenant_id = ${tenantId()} and id = ${bookingId}`,
        );
        await this.link(tx, id, bookingId, planned.partner_id, planned.purpose);
      }
      await writeAudit(tx, {
        actor,
        action: 'profit_appropriation.create',
        entity: 'profit_appropriation',
        entityId: id,
        reason: note,
        after: { year: input.year, kind: preview.kind, ...basis },
      });
    });
    return this.record(id);
  }

  /** Drafts disappear, posted lines get a reversal draft. Lines of a finished
   * fiscal year are reversed on their own day, so that its result is free
   * again and the following year stays as it is. */
  async reverse(id: string, reason: string) {
    const actor = currentTenant().email;
    await masterdataWrite(this.database, async (tx) => {
      const found = (
        await tx.execute(
          sql`select fiscal_year, fiscal_year_part, kind, status, result_amount, reversal_of
            from profit_appropriations
            where tenant_id = ${tenantId()} and id = ${id} for update`,
        )
      ).rows[0] as Row | undefined;
      if (!found) throw new NotFoundException({ error: 'not_found' });
      if (found.status !== 'posted' || found.reversal_of)
        throw new ConflictException({
          error: 'already_reversed',
          message: 'Diese Ergebnisverwendung ist bereits storniert.',
        });
      const later = await tx.execute(
        sql`select 1 from profit_appropriations
          where tenant_id = ${tenantId()} and fiscal_year = ${Number(found.fiscal_year)}
            and fiscal_year_part = ${Number(found.fiscal_year_part)}
            and status = 'posted' and reversal_of is null and id <> ${id}
            and ${String(found.kind)} = 'annual' limit 1`,
      );
      if (later.rows.length > 0)
        throw new ConflictException({
          error: 'later_appropriation',
          message:
            'Storniere zuerst die spätere Ausschüttung dieses Geschäftsjahres.',
        });
      const linked = (
        await tx.execute(
          sql`select b.id, b.status, b.booking_date::text, l.partner_id, l.purpose
            from profit_appropriation_bookings l
            join bookings b on b.tenant_id = l.tenant_id and b.id = l.booking_id
            where l.tenant_id = ${tenantId()} and l.appropriation_id = ${id}
            order by b.booking_date, b.created_at, b.id`,
        )
      ).rows as {
        id: string;
        status: string;
        booking_date: string;
        partner_id: string | null;
        purpose: string;
      }[];
      const current = fiscalYearAt(await this.legalForms.profiles(tx), today());
      const dayOf = (date: string) =>
        (current && date < current.from) || date > today() ? date : today();
      const locked = await this.lockedMonths(
        tx,
        linked
          .filter((b) => b.status !== 'draft')
          .map((b) => dayOf(b.booking_date)),
      );
      if (locked.length > 0)
        throw new ConflictException({
          error: 'appropriation_month_locked',
          message: `Der Monat ${locked.join(', ')} ist gesperrt. Entsperre ihn, dann kannst du stornieren.`,
        });
      const reversal = randomUUID();
      await tx.execute(
        sql`insert into profit_appropriations (id, tenant_id, fiscal_year, fiscal_year_part, kind, status,
            result_amount, reversal_of, reversal_reason, posted_at, created_by)
          values (${reversal}, ${tenantId()}, ${Number(found.fiscal_year)},
            ${Number(found.fiscal_year_part)}, ${String(found.kind)},
            'posted', ${-Number(found.result_amount) || 0}, ${id}, ${reason},
            clock_timestamp(), ${actor})`,
      );
      for (const booking of linked) {
        if (booking.status === 'draft') {
          await tx.execute(
            sql`delete from profit_appropriation_bookings
              where tenant_id = ${tenantId()} and booking_id = ${booking.id}`,
          );
          await tx.execute(
            sql`update bookings set journal_draft_version = null, journal_group_id = null
              where tenant_id = ${tenantId()} and id = ${booking.id}`,
          );
          await deleteWorkflowRecord(tx, 'booking', booking.id, actor);
          continue;
        }
        const reversed = await this.bookings.reverseInTransaction(
          tx,
          booking.id,
          actor,
          reason,
          dayOf(booking.booking_date),
        );
        await this.link(
          tx,
          reversal,
          reversed.id,
          booking.partner_id,
          booking.purpose,
        );
      }
      await tx.execute(
        sql`update profit_appropriations set status = 'reversed',
            reversal_reason = ${reason}, updated_at = clock_timestamp()
          where tenant_id = ${tenantId()} and id = ${id}`,
      );
      await writeAudit(tx, {
        actor,
        action: 'profit_appropriation.reverse',
        entity: 'profit_appropriation',
        entityId: id,
        reason,
        before: { status: 'posted' },
        after: { status: 'reversed', reversal },
      });
    });
    return this.record(id);
  }

  async record(id: string) {
    const found = (await this.records(this.database.db, null, id))[0];
    if (!found) throw new NotFoundException({ error: 'not_found' });
    return found;
  }

  /** Newest first, without the technical reversal rows. */
  private async records(
    exec: DbExecutor,
    year: FiscalYear | null,
    id: string | null = null,
  ) {
    const res = await exec.execute(
      sql`select a.id, a.fiscal_year, a.kind, a.status, a.result_amount, a.basis,
          a.distribution, a.resolved_on::text, a.paid_on::text as payout_on, a.note,
          a.reversal_reason, a.created_by, a.created_at, r.id as reversed_by,
          r.created_at as reversed_at, r.created_by as reversed_by_user,
          coalesce((select jsonb_agg(jsonb_build_object(
              'id', b.id, 'date', b.booking_date::text, 'status', b.status,
              'debit', d.number, 'credit', c.number, 'amount', b.amount,
              'partner_id', l.partner_id, 'purpose', l.purpose, 'text', b.notes,
              'reversal', l.appropriation_id <> a.id,
              'documents', (select count(*) from booking_documents x
                where x.tenant_id = b.tenant_id and x.booking_id = b.id))
              order by l.appropriation_id <> a.id, b.booking_date, d.number, c.number, b.id)
            from profit_appropriation_bookings l
            join bookings b on b.tenant_id = l.tenant_id and b.id = l.booking_id
            left join chart_of_accounts d on d.tenant_id = b.tenant_id and d.id = b.coa_id
            left join chart_of_accounts c on c.tenant_id = b.tenant_id and c.id = b.counter_coa_id
            where l.tenant_id = a.tenant_id and l.appropriation_id in (a.id, r.id)), '[]'::jsonb) as bookings
        from profit_appropriations a
        left join profit_appropriations r on r.tenant_id = a.tenant_id and r.reversal_of = a.id
        where a.tenant_id = ${tenantId()} and a.reversal_of is null
          and (${year?.year ?? null}::int is null or (a.fiscal_year = ${year?.year ?? null}::int
            and a.fiscal_year_part = ${year?.part ?? 0}::int))
          and (${id}::uuid is null or a.id = ${id}::uuid)
        order by a.created_at desc, a.id`,
    );
    return (res.rows as Row[]).map((r) => {
      const bookings = r.bookings as {
        id: string;
        date: string;
        status: string;
        debit: string;
        credit: string;
        amount: number;
        partner_id: string | null;
        purpose: string;
        text: string;
        reversal: boolean;
        documents: number;
      }[];
      return {
        id: String(r.id),
        fiscal_year: Number(r.fiscal_year),
        kind: r.kind as 'annual' | 'interim' | 'distribution' | 'reserve',
        status: r.status as 'draft' | 'posted' | 'reversed',
        /** Posted only once the month of every line is locked. */
        journal_status: bookings.some((b) => b.status === 'draft')
          ? ('pending' as const)
          : ('posted' as const),
        evidence_missing: bookings.some(
          (b) => b.status === 'draft' && !b.reversal && b.documents === 0,
        ),
        result_amount: Number(r.result_amount),
        basis: r.basis as Record<string, unknown>,
        distribution: r.distribution as Record<string, unknown>,
        resolved_on: r.resolved_on as string | null,
        payout_on: r.payout_on as string | null,
        note: r.note as string,
        reversal_reason: r.reversal_reason as string,
        reversed_at: r.reversed_at
          ? new Date(r.reversed_at as string).toISOString()
          : null,
        created_by: r.created_by as string,
        created_at: new Date(r.created_at as string).toISOString(),
        bookings,
      };
    });
  }

  // -- readers -------------------------------------------------------------

  private async company(
    { year, ends_on }: Wanted,
    exec: DbExecutor = this.database.db,
  ): Promise<Company> {
    const profiles = await this.legalForms.profiles(exec);
    if (profiles.length === 0)
      throw new ConflictException({
        error: 'profile_required',
        message: 'Lege zuerst die Unternehmensform fest.',
      });
    const range = pickFiscalYear(profiles, year, ends_on);
    if (!range)
      throw new BadRequestException({
        error: 'fiscal_year_unknown',
        message: ends_on
          ? `Am ${german(ends_on)} endet kein Geschäftsjahr.`
          : `${year} endet kein Geschäftsjahr.`,
      });
    const profile = profileAt(profiles, range.to);
    if (!profile)
      throw new ConflictException({
        error: 'profile_missing_for_year',
        message: `Für ${year} ist keine Unternehmensform festgelegt.`,
      });
    const form = findLegalForm(profile.legal_form)!;
    return {
      profile,
      form,
      profiles,
      partners: await this.legalForms.partners(exec),
      year: range,
      facts: {
        capital: form.capital,
        reserve: form.reserve,
        charitable: profile.charitable,
        no_natural_full_partner: form.no_natural_full_partner,
      },
    };
  }

  /** Balances and statements of one fiscal year from a single read. */
  private async figures(
    company: Company,
    year: FiscalYear,
    options: { includeDrafts?: boolean; exec?: DbExecutor },
  ) {
    const read = await this.bilanz.accountPostings(year.to, options);
    const balances: AccountBalance[] = [];
    for (const [number, postings] of read.postings) {
      let opening = 0;
      let closing = 0;
      for (const p of postings) {
        closing += p.soll - p.haben;
        if (p.date < year.from) opening += p.soll - p.haben;
      }
      balances.push({
        number,
        name: read.names.get(number) ?? `Konto ${number}`,
        opening,
        closing,
      });
    }
    balances.sort((a, b) => (a.number < b.number ? -1 : 1));
    const entries = await (
      options.exec ? this.bilanz.within(options.exec) : this.bilanz
    ).partnerEntries(year.to, read.postings);
    return {
      balances,
      postings: read.postings,
      draft_issues: read.draft_issues,
      skipped_foreign: read.skipped_foreign,
      statements: formStatements(
        splitByPartner(
          balances,
          partnerShares(entries, addDays(year.from, -1)).opposite,
          partnerShares(entries, year.to).opposite,
        ),
        company.facts,
        this.capitalPartners(company),
      ),
    };
  }

  private capitalPartners(company: Company): CapitalPartner[] {
    const list = company.partners
      .filter(
        (p) =>
          ['owner', 'general_partner', 'limited_partner'].includes(p.role) &&
          (!p.joined_on || p.joined_on <= company.year.to),
      )
      .map(partnerFacts);
    return company.form.capital === 'owner' &&
      !list.some((p) => p.role === 'owner')
      ? [SOLE_OWNER]
      : list;
  }

  private appropriationPartners(company: Company): PartnerFacts[] {
    const list = company.partners.map(partnerFacts);
    return company.form.capital === 'owner' &&
      !list.some((p) => p.role === 'owner' && activeInYear(p, company.year))
      ? [SOLE_OWNER]
      : list;
  }

  /** Debit moves of the profit brought forward after the year end. */
  private async usedAfter(exec: DbExecutor, to: string): Promise<number> {
    const res = await exec.execute(
      sql`select coalesce(sum(case when d.number between '2970' and '2979' then b.amount else 0 end)
          - sum(case when c.number between '2970' and '2979' then b.amount else 0 end), 0) as used
        from bookings b
        left join chart_of_accounts d on d.tenant_id = b.tenant_id and d.id = b.coa_id
        left join chart_of_accounts c on c.tenant_id = b.tenant_id and c.id = b.counter_coa_id
        where b.tenant_id = ${tenantId()} and b.type = 'entry' and b.booking_date > ${to}
          and b.status in ('draft', 'posted', 'reversed')
          and ${workflowRecordFilter('booking', sql`b.id`)}`,
    );
    return Number((res.rows[0] as { used: string }).used);
  }

  private async accountIds(
    exec: DbExecutor,
    bookings: readonly PlannedBooking[],
  ) {
    const res = await exec.execute(
      sql`select id, number from chart_of_accounts
        where tenant_id = ${tenantId()} and framework = '04' and number ~ '^[237]'`,
    );
    const ids = new Map(
      (res.rows as { id: string; number: string }[]).map((r) => [
        r.number,
        r.id,
      ]),
    );
    const used = new Set(bookings.flatMap((b) => [b.debit, b.credit]));
    return { ids, missing: [...used].filter((n) => !ids.has(n)).sort() };
  }

  private async lockedMonths(
    exec: DbExecutor,
    days: readonly string[],
  ): Promise<string[]> {
    const months = new Set(days.map((day) => day.slice(0, 7)));
    const res = await exec.execute(
      sql`select period from accounting_periods
        where tenant_id = ${tenantId()} and locked order by period`,
    );
    return (res.rows as { period: string }[])
      .map((r) => r.period)
      .filter((p) => months.has(p))
      .map((p) => `${p.slice(5)}/${p.slice(0, 4)}`);
  }

  private link(
    tx: DbExecutor,
    appropriation: string,
    booking: string,
    partner: string | null,
    purpose: string,
  ) {
    return tx.execute(
      sql`insert into profit_appropriation_bookings
          (tenant_id, appropriation_id, booking_id, partner_id, purpose)
        values (${tenantId()}, ${appropriation}, ${booking}, ${partner}, ${purpose})`,
    );
  }
}

const german = (date: string) =>
  `${date.slice(8)}.${date.slice(5, 7)}.${date.slice(0, 4)}`;
const csvCell = (v: string) => {
  // Names never start a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[;"\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
