import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { tenants } from '../database/schema';
import { bookings } from './ledger';
import { contacts } from './sales';

// Company profile, partners and the records that depend on the legal form.
// Which legal form allows which value is decided by the API catalogue
// (src/legal-forms), never by SQL. Money is BIGINT, scale 10000 per EUR.

const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);

/** One row per state of the company, valid from `valid_from` until the next. */
export const companyProfiles = pgTable(
  'company_profiles',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantRef(),
    validFrom: date('valid_from').notNull(),
    /** Key of the API catalogue src/legal-forms/catalogue.ts. */
    legalForm: text('legal_form').notNull(),
    activity: text('activity').notNull(),
    profitMethod: text('profit_method').notNull(),
    foundedOn: date('founded_on'),
    fiscalYearStartMonth: integer('fiscal_year_start_month')
      .notNull()
      .default(1),
    vatStatus: text('vat_status').notNull(),
    vatMethod: text('vat_method').notNull(),
    vatPeriod: text('vat_period').notNull(),
    vatExtension: boolean('vat_extension').notNull().default(false),
    /** Hebesatz in percent, e.g. 410. */
    tradeTaxRate: numeric('trade_tax_rate', { precision: 6, scale: 2 }),
    municipality: text('municipality').notNull().default(''),
    /** Bundesland as two-letter code (ISO 3166-2:DE without prefix). */
    federalState: text('federal_state'),
    taxOffice: text('tax_office').notNull().default(''),
    /** Tax returns are prepared by a tax advisor (§ 149 Abs. 3 AO). */
    taxAdvisor: boolean('tax_advisor').notNull().default(false),
    charitable: boolean('charitable').notNull().default(false),
    /** exemption: Freistellungsbescheid; determination: § 60a AO. */
    charitableNoticeKind: text('charitable_notice_kind'),
    charitableNoticeDate: date('charitable_notice_date'),
    charitablePurposes: text('charitable_purposes').notNull().default(''),
    corporateTaxOption: boolean('corporate_tax_option')
      .notNull()
      .default(false),
    inFormation: boolean('in_formation').notNull().default(false),
    inLiquidation: boolean('in_liquidation').notNull().default(false),
    registerType: text('register_type'),
    registerCourt: text('register_court').notNull().default(''),
    registerNumber: text('register_number').notNull().default(''),
    registeredOffice: text('registered_office').notNull().default(''),
    /** [{ name, role, chair }] in the order shown on business letters. */
    management: jsonb('management')
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default([]),
    supervisoryBoardChair: text('supervisory_board_chair')
      .notNull()
      .default(''),
    shareCapital: bigint('share_capital', { mode: 'number' }),
    /** Share of the annual profit put into the legal reserve, in percent. */
    reserveRate: numeric('reserve_rate', { precision: 7, scale: 4 }),
    /** Amount up to which the legal reserve is filled (§ 7 Nr. 2 GenG). */
    reserveMinimum: bigint('reserve_minimum', { mode: 'number' }),
    /** Higher cap by articles, percent of share capital (§ 150 Abs. 2 AktG). */
    reserveCapRate: numeric('reserve_cap_rate', { precision: 7, scale: 4 }),
    sizeClass: text('size_class'),
    /** Rare facts without a column of their own. */
    extras: jsonb('extras')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('company_profiles_tenant_id_unique').on(t.tenantId, t.id),
    unique('company_profiles_tenant_valid_from_unique').on(
      t.tenantId,
      t.validFrom,
    ),
    check('company_profiles_legal_form_check', sql`btrim(${t.legalForm})<>''`),
    check(
      'company_profiles_activity_check',
      sql`${t.activity} IN ('commercial','freelance','agriculture','asset_management','nonprofit','public','community')`,
    ),
    check(
      'company_profiles_profit_method_check',
      sql`${t.profitMethod} IN ('euer','balance','records')`,
    ),
    check(
      'company_profiles_fiscal_year_check',
      sql`${t.fiscalYearStartMonth} BETWEEN 1 AND 12`,
    ),
    check(
      'company_profiles_vat_status_check',
      sql`${t.vatStatus} IN ('regular','small_business','exempt')`,
    ),
    check(
      'company_profiles_vat_method_check',
      sql`${t.vatMethod} IN ('soll','ist')`,
    ),
    check(
      'company_profiles_vat_period_check',
      sql`${t.vatPeriod} IN ('monthly','quarterly','yearly')`,
    ),
    check(
      'company_profiles_trade_tax_rate_check',
      sql`${t.tradeTaxRate} IS NULL OR ${t.tradeTaxRate} BETWEEN 0 AND 2000`,
    ),
    check(
      'company_profiles_federal_state_check',
      sql`${t.federalState} IS NULL OR ${t.federalState} IN ('BW','BY','BE','BB','HB','HH','HE','MV','NI','NW','RP','SL','SN','ST','SH','TH')`,
    ),
    check(
      'company_profiles_charitable_notice_check',
      sql`${t.charitableNoticeKind} IS NULL OR ${t.charitableNoticeKind} IN ('exemption','determination')`,
    ),
    check(
      'company_profiles_register_type_check',
      sql`${t.registerType} IS NULL OR ${t.registerType} IN ('HRA','HRB','GnR','PR','GsR','VR','StiftR')`,
    ),
    check(
      'company_profiles_amounts_check',
      sql`(${t.shareCapital} IS NULL OR ${t.shareCapital}>=0) AND (${t.reserveMinimum} IS NULL OR ${t.reserveMinimum}>=0) AND (${t.reserveRate} IS NULL OR ${t.reserveRate} BETWEEN 0 AND 100) AND (${t.reserveCapRate} IS NULL OR ${t.reserveCapRate} BETWEEN 0 AND 100)`,
    ),
    check(
      'company_profiles_size_class_check',
      sql`${t.sizeClass} IS NULL OR ${t.sizeClass} IN ('micro','small','medium','large')`,
    ),
    check(
      'company_profiles_json_check',
      sql`jsonb_typeof(${t.management})='array' AND jsonb_typeof(${t.extras})='object'`,
    ),
    check(
      'company_profiles_dates_check',
      sql`isfinite(${t.validFrom}) AND (${t.foundedOn} IS NULL OR isfinite(${t.foundedOn}))`,
    ),
  ],
);

/** Owners, partners, shareholders, members, unit owners, silent partners. */
export const companyPartners = pgTable(
  'company_partners',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantRef(),
    role: text('role').notNull(),
    name: text('name').notNull(),
    contactId: uuid('contact_id'),
    naturalPerson: boolean('natural_person').notNull().default(true),
    /** Allowed to manage and represent the company. */
    managing: boolean('managing').notNull().default(false),
    memberNumber: text('member_number').notNull().default(''),
    /** Last digit of the partner's SKR04 accounts. */
    accountDigit: integer('account_digit'),
    /** Own accounts by purpose, e.g. {"variable":"2010"}; wins over digit. */
    accounts: jsonb('accounts')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    /** Agreed contribution (Einlage, Stammeinlage, Geschäftsguthaben). */
    contribution: bigint('contribution', { mode: 'number' })
      .notNull()
      .default(0),
    contributionPaid: bigint('contribution_paid', { mode: 'number' }),
    /** Haftsumme of a limited partner or cooperative member. */
    liabilityAmount: bigint('liability_amount', { mode: 'number' }),
    /** Parts of the total: profit share, or co-ownership share (WEG). */
    shareParts: bigint('share_parts', { mode: 'number' }),
    /** Number of cooperative shares or nominal shares held. */
    shareCount: integer('share_count'),
    lossParticipation: boolean('loss_participation').notNull().default(true),
    /** Flat or unit of a co-owner (WEG), and its number of units. */
    unitLabel: text('unit_label').notNull().default(''),
    unitCount: numeric('unit_count', { precision: 12, scale: 4 }),
    /** Regular fee (membership fee, Hausgeld) per interval. */
    feeAmount: bigint('fee_amount', { mode: 'number' }),
    feeInterval: text('fee_interval'),
    joinedOn: date('joined_on'),
    leftOn: date('left_on'),
    extras: jsonb('extras')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('company_partners_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'company_partners_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    index('company_partners_contact_idx').on(t.tenantId, t.contactId),
    check(
      'company_partners_role_check',
      sql`${t.role} IN ('owner','general_partner','limited_partner','shareholder','member','unit_owner','silent')`,
    ),
    check('company_partners_name_check', sql`btrim(${t.name})<>''`),
    check(
      'company_partners_digit_check',
      sql`${t.accountDigit} IS NULL OR ${t.accountDigit} BETWEEN 0 AND 9`,
    ),
    check(
      'company_partners_amounts_check',
      sql`${t.contribution}>=0 AND (${t.contributionPaid} IS NULL OR ${t.contributionPaid}>=0) AND (${t.liabilityAmount} IS NULL OR ${t.liabilityAmount}>=0) AND (${t.shareParts} IS NULL OR ${t.shareParts}>=0) AND (${t.shareCount} IS NULL OR ${t.shareCount}>=0) AND (${t.unitCount} IS NULL OR ${t.unitCount}>=0) AND (${t.feeAmount} IS NULL OR ${t.feeAmount}>=0)`,
    ),
    check(
      'company_partners_fee_interval_check',
      sql`${t.feeInterval} IS NULL OR ${t.feeInterval} IN ('monthly','quarterly','half_yearly','yearly')`,
    ),
    check(
      'company_partners_dates_check',
      sql`${t.joinedOn} IS NULL OR ${t.leftOn} IS NULL OR ${t.joinedOn}<=${t.leftOn}`,
    ),
    check(
      'company_partners_json_check',
      sql`jsonb_typeof(${t.accounts})='object' AND jsonb_typeof(${t.extras})='object'`,
    ),
  ],
);

/** Appropriation of the annual result, for every legal form. */
export const profitAppropriations = pgTable(
  'profit_appropriations',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantRef(),
    /** Calendar year in which the fiscal year ends. */
    fiscalYear: integer('fiscal_year').notNull(),
    /** Place among the fiscal years ending in that year. */
    fiscalYearPart: integer('fiscal_year_part').notNull().default(0),
    /** annual: result of the year; distribution/reserve/interim: others. */
    kind: text('kind').notNull().default('annual'),
    status: text('status').notNull().default('draft'),
    resultAmount: bigint('result_amount', { mode: 'number' }).notNull(),
    /** Figures the proposal was computed from. */
    basis: jsonb('basis')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    /** Lines: reserves, carry-forward, distribution, shares per partner. */
    distribution: jsonb('distribution').notNull().default([]),
    resolvedOn: date('resolved_on'),
    /** Date the distribution was paid (§ 44 Abs. 1 EStG). */
    paidOn: date('paid_on'),
    note: text('note').notNull().default(''),
    reversalOf: uuid('reversal_of'),
    reversalReason: text('reversal_reason').notNull().default(''),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('profit_appropriations_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'profit_appropriations_reversal_fk',
      columns: [t.tenantId, t.reversalOf],
      foreignColumns: [t.tenantId as AnyPgColumn, t.id as AnyPgColumn],
    }),
    uniqueIndex('profit_appropriations_one_reversal_unique')
      .on(t.tenantId, t.reversalOf)
      .where(sql`${t.reversalOf} IS NOT NULL`),
    uniqueIndex('profit_appropriations_one_annual_unique')
      .on(t.tenantId, t.fiscalYear, t.fiscalYearPart)
      .where(
        sql`${t.kind}='annual' AND ${t.status} IN ('draft','posted') AND ${t.reversalOf} IS NULL`,
      ),
    check(
      'profit_appropriations_year_check',
      sql`${t.fiscalYear} BETWEEN 1900 AND 9999`,
    ),
    check(
      'profit_appropriations_kind_check',
      sql`${t.kind} IN ('annual','interim','distribution','reserve')`,
    ),
    check(
      'profit_appropriations_status_check',
      sql`${t.status} IN ('draft','posted','reversed')`,
    ),
    check(
      'profit_appropriations_json_check',
      sql`jsonb_typeof(${t.basis})='object' AND jsonb_typeof(${t.distribution}) IN ('array','object')`,
    ),
  ],
);

/** Bookings created by an appropriation or by its reversal. */
export const profitAppropriationBookings = pgTable(
  'profit_appropriation_bookings',
  {
    tenantId: tenantRef(),
    appropriationId: uuid('appropriation_id').notNull(),
    bookingId: uuid('booking_id').notNull(),
    partnerId: uuid('partner_id'),
    purpose: text('purpose').notNull().default(''),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.appropriationId, t.bookingId] }),
    foreignKey({
      name: 'profit_appropriation_bookings_parent_fk',
      columns: [t.tenantId, t.appropriationId],
      foreignColumns: [profitAppropriations.tenantId, profitAppropriations.id],
    }),
    foreignKey({
      name: 'profit_appropriation_bookings_booking_fk',
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
    foreignKey({
      name: 'profit_appropriation_bookings_partner_fk',
      columns: [t.tenantId, t.partnerId],
      foreignColumns: [companyPartners.tenantId, companyPartners.id],
    }),
    index('profit_appropriation_bookings_booking_idx').on(
      t.tenantId,
      t.bookingId,
    ),
  ],
);

/** Charity sphere of a booking; separate, so posted bookings stay unchanged. */
export const bookingSpheres = pgTable(
  'booking_spheres',
  {
    tenantId: tenantRef(),
    bookingId: uuid('booking_id').notNull(),
    sphere: text('sphere').notNull(),
    assignedBy: text('assigned_by').notNull(),
    assignedAt: timestamp('assigned_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.bookingId] }),
    foreignKey({
      name: 'booking_spheres_booking_fk',
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }).onDelete('cascade'),
    check(
      'booking_spheres_sphere_check',
      sql`${t.sphere} IN ('ideal','assets','purpose','business')`,
    ),
  ],
);

/** Reserves under § 62 AO. A release is its own row pointing to the reserve. */
export const charitableReserves = pgTable(
  'charitable_reserves',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantRef(),
    year: integer('year').notNull(),
    kind: text('kind').notNull(),
    purpose: text('purpose').notNull().default(''),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    plannedUntil: integer('planned_until'),
    releaseOf: uuid('release_of'),
    note: text('note').notNull().default(''),
    /** Inputs of the maximum calculation, for later review. */
    basis: jsonb('basis')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('charitable_reserves_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'charitable_reserves_release_fk',
      columns: [t.tenantId, t.releaseOf],
      foreignColumns: [t.tenantId as AnyPgColumn, t.id as AnyPgColumn],
    }),
    index('charitable_reserves_year_idx').on(t.tenantId, t.year),
    check(
      'charitable_reserves_kind_check',
      sql`${t.kind} IN ('project','replacement','free','shareholding','assets','foundation')`,
    ),
    check('charitable_reserves_amount_check', sql`${t.amount}>0`),
    check(
      'charitable_reserves_year_check',
      sql`${t.year} BETWEEN 1900 AND 9999`,
    ),
  ],
);

/** Zuwendungsbestätigungen (§ 50 EStDV). Content is frozen when issued. */
export const donationReceipts = pgTable(
  'donation_receipts',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantRef(),
    /** NULL while draft. */
    number: text('number'),
    kind: text('kind').notNull(),
    /** Several donations of one period in one receipt. */
    collective: boolean('collective').notNull().default(false),
    status: text('status').notNull().default('draft'),
    contactId: uuid('contact_id'),
    partnerId: uuid('partner_id'),
    donorName: text('donor_name').notNull(),
    donorAddress: text('donor_address').notNull().default(''),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    donatedOn: date('donated_on'),
    periodFrom: date('period_from'),
    periodTo: date('period_to'),
    content: jsonb('content')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    issuedOn: date('issued_on'),
    issuedBy: text('issued_by'),
    /** Only files from before 0080 that `files-move` has not moved yet. */
    pdfB64: text('pdf_b64'),
    pdfSha256: text('pdf_sha256'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: text('voided_by'),
    voidReason: text('void_reason').notNull().default(''),
    replacesId: uuid('replaces_id'),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('donation_receipts_tenant_id_unique').on(t.tenantId, t.id),
    unique('donation_receipts_number_unique').on(t.tenantId, t.number),
    foreignKey({
      name: 'donation_receipts_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    foreignKey({
      name: 'donation_receipts_partner_fk',
      columns: [t.tenantId, t.partnerId],
      foreignColumns: [companyPartners.tenantId, companyPartners.id],
    }),
    foreignKey({
      name: 'donation_receipts_replaces_fk',
      columns: [t.tenantId, t.replacesId],
      foreignColumns: [t.tenantId as AnyPgColumn, t.id as AnyPgColumn],
    }),
    check(
      'donation_receipts_kind_check',
      sql`${t.kind} IN ('money','goods','waiver')`,
    ),
    check(
      'donation_receipts_status_check',
      sql`${t.status} IN ('draft','issued','void')`,
    ),
    check(
      'donation_receipts_issued_check',
      sql`${t.status}='draft' OR (${t.number} IS NOT NULL AND ${t.issuedOn} IS NOT NULL)`,
    ),
    check('donation_receipts_donor_check', sql`btrim(${t.donorName})<>''`),
    check('donation_receipts_amount_check', sql`${t.amount}>0`),
  ],
);

export const donationReceiptBookings = pgTable(
  'donation_receipt_bookings',
  {
    tenantId: tenantRef(),
    receiptId: uuid('receipt_id').notNull(),
    bookingId: uuid('booking_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.receiptId, t.bookingId] }),
    foreignKey({
      name: 'donation_receipt_bookings_receipt_fk',
      columns: [t.tenantId, t.receiptId],
      foreignColumns: [donationReceipts.tenantId, donationReceipts.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'donation_receipt_bookings_booking_fk',
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
    index('donation_receipt_bookings_booking_idx').on(t.tenantId, t.bookingId),
  ],
);

/** WEG: Wirtschaftsplan and Jahresabrechnung (§ 28 WEG). */
export const communityPlans = pgTable(
  'community_plans',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantRef(),
    year: integer('year').notNull(),
    kind: text('kind').notNull(),
    version: integer('version').notNull().default(1),
    status: text('status').notNull().default('draft'),
    /** [{ cost_type, amount, distribution_key, values }] */
    positions: jsonb('positions')
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default([]),
    /** Planned or actual contribution to the maintenance reserve. */
    reserveAmount: bigint('reserve_amount', { mode: 'number' })
      .notNull()
      .default(0),
    /** Result per co-owner, frozen with the resolution. */
    allocations: jsonb('allocations').notNull().default([]),
    /** Vermögensbericht (§ 28 Abs. 4 WEG) and other figures. */
    report: jsonb('report')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    resolvedOn: date('resolved_on'),
    note: text('note').notNull().default(''),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('community_plans_tenant_id_unique').on(t.tenantId, t.id),
    unique('community_plans_version_unique').on(
      t.tenantId,
      t.year,
      t.kind,
      t.version,
    ),
    check(
      'community_plans_kind_check',
      sql`${t.kind} IN ('budget','statement')`,
    ),
    check(
      'community_plans_status_check',
      sql`${t.status} IN ('draft','resolved','void')`,
    ),
    check(
      'community_plans_values_check',
      sql`${t.version}>0 AND ${t.year} BETWEEN 1900 AND 9999 AND jsonb_typeof(${t.positions})='array' AND jsonb_typeof(${t.allocations})='array' AND jsonb_typeof(${t.report})='object'`,
    ),
    check(
      'community_plans_resolved_check',
      sql`${t.status}<>'resolved' OR ${t.resolvedOn} IS NOT NULL`,
    ),
  ],
);

/** Fee run for members or co-owners; items become receivables. */
export const feeRuns = pgTable(
  'fee_runs',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantRef(),
    kind: text('kind').notNull(),
    label: text('label').notNull(),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    dueOn: date('due_on').notNull(),
    status: text('status').notNull().default('draft'),
    planId: uuid('plan_id'),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('fee_runs_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'fee_runs_plan_fk',
      columns: [t.tenantId, t.planId],
      foreignColumns: [communityPlans.tenantId, communityPlans.id],
    }),
    check(
      'fee_runs_kind_check',
      sql`${t.kind} IN ('membership','housing','share')`,
    ),
    check(
      'fee_runs_status_check',
      sql`${t.status} IN ('draft','posted','reversed')`,
    ),
    check('fee_runs_label_check', sql`btrim(${t.label})<>''`),
    check('fee_runs_period_check', sql`${t.periodFrom}<=${t.periodTo}`),
  ],
);

export const feeRunItems = pgTable(
  'fee_run_items',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantRef(),
    runId: uuid('run_id').notNull(),
    partnerId: uuid('partner_id').notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    /** Receivable created for this item. */
    bookingId: uuid('booking_id'),
    /** Payment booking that settled it. */
    paymentBookingId: uuid('payment_booking_id'),
    paidOn: date('paid_on'),
    note: text('note').notNull().default(''),
  },
  (t) => [
    unique('fee_run_items_tenant_id_unique').on(t.tenantId, t.id),
    unique('fee_run_items_partner_unique').on(t.tenantId, t.runId, t.partnerId),
    foreignKey({
      name: 'fee_run_items_run_fk',
      columns: [t.tenantId, t.runId],
      foreignColumns: [feeRuns.tenantId, feeRuns.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'fee_run_items_partner_fk',
      columns: [t.tenantId, t.partnerId],
      foreignColumns: [companyPartners.tenantId, companyPartners.id],
    }),
    foreignKey({
      name: 'fee_run_items_booking_fk',
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
    foreignKey({
      name: 'fee_run_items_payment_fk',
      columns: [t.tenantId, t.paymentBookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
    index('fee_run_items_booking_idx').on(t.tenantId, t.bookingId),
    index('fee_run_items_payment_idx').on(t.tenantId, t.paymentBookingId),
    check('fee_run_items_amount_check', sql`${t.amount}>=0`),
  ],
);

/** Deadlines ticked off by the user. The dates themselves are computed. */
export const deadlineStates = pgTable(
  'deadline_states',
  {
    tenantId: tenantRef(),
    deadlineKey: text('deadline_key').notNull(),
    period: text('period').notNull(),
    doneAt: timestamp('done_at', { withTimezone: true }).notNull().defaultNow(),
    doneBy: text('done_by').notNull(),
    note: text('note').notNull().default(''),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.deadlineKey, t.period] }),
    check(
      'deadline_states_key_check',
      sql`btrim(${t.deadlineKey})<>'' AND btrim(${t.period})<>''`,
    ),
  ],
);

export const legalFormSchema = {
  companyProfiles,
  companyPartners,
  profitAppropriations,
  profitAppropriationBookings,
  bookingSpheres,
  charitableReserves,
  donationReceipts,
  donationReceiptBookings,
  communityPlans,
  feeRuns,
  feeRunItems,
  deadlineStates,
};
