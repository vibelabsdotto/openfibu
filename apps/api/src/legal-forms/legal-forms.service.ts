import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { type DbExecutor, writeAudit } from '../common/audit';
import type { CaseProfile } from '../common/capital-cases';
import { masterdataWrite } from '../common/masterdata-history';
import { currentTenant, tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { DatabaseService } from '../database/database.service';
import { fromMinor, toMinor } from '../money';
import {
  type AccountNeed,
  digitSeries,
  PARTNER_ACCOUNT_PURPOSES,
  partnerAccounts,
  requiredAccounts,
} from './accounts';
import { findLegalForm, profileForm, LEGAL_FORMS } from './catalogue';
import { type Letterhead, letterhead } from './letterhead';
import {
  type CreatePartnerDto,
  FEDERAL_STATES,
  type PutProfileDto,
  type SaveProfileDto,
  type UpdatePartnerDto,
} from './dto';
import {
  defaultVatPeriod,
  vatPeriodIn,
  calendarYearOnly,
  explainingProfile,
  fiscalYearAt,
  profileAt,
  profileIssues,
  profitMethodRule,
  sphereScheme,
  suggestLegalForm,
  taxProperties,
} from './profile';
import {
  ACTIVITIES,
  type Activity,
  LEGAL_FORM_GROUPS,
  type LegalForm,
  type PartnerRole,
  type ProfitMethod,
  type RegisterType,
} from './types';

export interface ManagerShape {
  name: string;
  role: string;
  chair: boolean;
}

/** One state of the company. Money in EUR, rates in percent. */
export interface CompanyProfile {
  id: string;
  valid_from: string;
  legal_form: string;
  activity: Activity;
  profit_method: ProfitMethod;
  founded_on: string | null;
  fiscal_year_start_month: number;
  vat_status: 'regular' | 'small_business' | 'exempt';
  vat_method: 'soll' | 'ist';
  vat_period: 'monthly' | 'quarterly' | 'yearly';
  vat_extension: boolean;
  trade_tax_rate: number | null;
  municipality: string;
  federal_state: string | null;
  tax_office: string;
  tax_advisor: boolean;
  charitable: boolean;
  charitable_notice_kind: 'exemption' | 'determination' | null;
  charitable_notice_date: string | null;
  charitable_purposes: string;
  corporate_tax_option: boolean;
  in_formation: boolean;
  in_liquidation: boolean;
  register_type: RegisterType | null;
  register_court: string;
  register_number: string;
  registered_office: string;
  management: ManagerShape[];
  supervisory_board_chair: string;
  share_capital: number | null;
  reserve_rate: number | null;
  reserve_minimum: number | null;
  reserve_cap_rate: number | null;
  size_class: 'micro' | 'small' | 'medium' | 'large' | null;
  extras: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}
type ProfileValues = Omit<CompanyProfile, 'id' | 'created_at' | 'updated_at'>;

export interface CompanyPartner {
  id: string;
  role: PartnerRole;
  name: string;
  contact_id: string | null;
  natural_person: boolean;
  managing: boolean;
  member_number: string;
  account_digit: number | null;
  accounts: Partial<Record<string, string>>;
  contribution: number;
  contribution_paid: number | null;
  liability_amount: number | null;
  share_parts: number | null;
  share_count: number | null;
  loss_participation: boolean;
  unit_label: string;
  unit_count: number | null;
  fee_amount: number | null;
  fee_interval: string | null;
  joined_on: string | null;
  left_on: string | null;
  extras: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

type Row = Record<string, unknown>;
const numberOrNull = (v: unknown) =>
  v === null || v === undefined ? null : Number(v);
const eurOrNull = (v: unknown) =>
  v === null || v === undefined ? null : fromMinor(Number(v));
const minorOrNull = (v: number | null | undefined) =>
  v === null || v === undefined ? null : toMinor(v);
const instant = (v: unknown) => new Date(v as string | Date).toISOString();

function mapProfile(r: Row): CompanyProfile {
  return {
    ...(r as unknown as CompanyProfile),
    trade_tax_rate: numberOrNull(r.trade_tax_rate),
    share_capital: eurOrNull(r.share_capital),
    reserve_rate: numberOrNull(r.reserve_rate),
    reserve_minimum: eurOrNull(r.reserve_minimum),
    reserve_cap_rate: numberOrNull(r.reserve_cap_rate),
    created_at: instant(r.created_at),
    updated_at: instant(r.updated_at),
  };
}

function mapPartner(r: Row): CompanyPartner {
  return {
    ...(r as unknown as CompanyPartner),
    contribution: fromMinor(Number(r.contribution)),
    contribution_paid: eurOrNull(r.contribution_paid),
    liability_amount: eurOrNull(r.liability_amount),
    share_parts: numberOrNull(r.share_parts),
    unit_count: numberOrNull(r.unit_count),
    fee_amount: eurOrNull(r.fee_amount),
    created_at: instant(r.created_at),
    updated_at: instant(r.updated_at),
  };
}

const PROFILE_COLUMNS = sql`id, valid_from::text, legal_form, activity,
  profit_method, founded_on::text, fiscal_year_start_month, vat_status,
  vat_method, vat_period, vat_extension, trade_tax_rate, municipality,
  federal_state, tax_office, tax_advisor, charitable, charitable_notice_kind,
  charitable_notice_date::text, charitable_purposes, corporate_tax_option,
  in_formation, in_liquidation, register_type, register_court,
  register_number, registered_office, management, supervisory_board_chair,
  share_capital, reserve_rate, reserve_minimum, reserve_cap_rate, size_class,
  extras, created_at, updated_at`;
const PARTNER_COLUMNS = sql`id, role, name, contact_id, natural_person,
  managing, member_number, account_digit, accounts, contribution,
  contribution_paid, liability_amount, share_parts, share_count,
  loss_participation, unit_label, unit_count, fee_amount, fee_interval,
  joined_on::text, left_on::text, extras, created_at, updated_at`;

export function today(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
}

const partnerActive = (p: { left_on: string | null }, date: string) =>
  !p.left_on || p.left_on >= date;

/** Block below the company name of an e-mail; empty without a profile. */
export async function letterDetails(
  exec: DbExecutor,
  company: Record<string, unknown>,
): Promise<string> {
  const found = await new LegalFormsService({
    db: exec,
  } as DatabaseService).letterhead(company);
  if (!found) return '';
  const address = [
    company.street,
    [company.zip, company.city].filter(Boolean).join(' '),
  ];
  return [...address, ...found.lines]
    .filter(Boolean)
    .map((line) => `\n${String(line)}`)
    .join('');
}

/**
 * Company profile (states with valid_from), partners and the accounts they
 * need. Reading for everyone, writing for the owner. Without a profile the
 * readers return null and every other module keeps its previous behaviour.
 */
@Injectable()
export class LegalFormsService {
  constructor(private readonly databaseService: DatabaseService) {}

  private get db(): DbExecutor {
    return this.databaseService.db;
  }

  catalogue() {
    return {
      groups: LEGAL_FORM_GROUPS,
      activities: ACTIVITIES,
      federal_states: FEDERAL_STATES,
      forms: LEGAL_FORMS.map((form) => ({
        ...form,
        /** Tax properties per possible activity. */
        tax: Object.fromEntries(
          form.activities.map((activity) => [
            activity,
            taxProperties({ legal_form: form.key, activity }),
          ]),
        ),
      })),
    };
  }

  // -- readers for other modules -----------------------------------------

  /** All states, oldest first. Empty: no legal form chosen yet. */
  async profiles(exec: DbExecutor = this.db): Promise<CompanyProfile[]> {
    const res = await exec.execute(
      sql`select ${PROFILE_COLUMNS} from company_profiles
        where tenant_id = ${tenantId()} order by valid_from asc`,
    );
    return (res.rows as Row[]).map(mapProfile);
  }

  /** State on a date together with its catalogue entry, or null. */
  async profileOn(
    date: string = today(),
    exec: DbExecutor = this.db,
  ): Promise<{ profile: CompanyProfile; form: LegalForm } | null> {
    const profile = profileAt(await this.profiles(exec), date);
    const form = profileForm(profile);
    return profile && form ? { profile, form } : null;
  }

  /** What decides which booking cases fit on a date. Days before the first
   * state belong to that state; null without any profile. */
  async caseProfile(
    date: string = today(),
    exec: DbExecutor = this.db,
  ): Promise<(CaseProfile & { label: string }) | null> {
    const profile = explainingProfile(await this.profiles(exec), date);
    const form = profileForm(profile);
    if (!profile || !form) return null;
    return {
      label: form.label,
      capital: form.capital,
      charitable: profile.charitable,
      private_accounts: taxProperties(profile)?.private_accounts ?? false,
    };
  }

  async partners(exec: DbExecutor = this.db): Promise<CompanyPartner[]> {
    const res = await exec.execute(
      sql`select ${PARTNER_COLUMNS} from company_partners
        where tenant_id = ${tenantId()}
        order by account_digit asc nulls last, created_at asc, id asc`,
    );
    return (res.rows as Row[]).map(mapPartner);
  }

  /** Details for letters, invoices and e-mails; null without a profile. */
  async letterhead(
    company: Record<string, unknown>,
    date: string = today(),
    exec: DbExecutor = this.db,
  ): Promise<Letterhead | null> {
    const state = await this.profileOn(date, exec);
    if (!state) return null;
    const res = await exec.execute(
      sql`select p.role, p.natural_person, p.left_on::text, p.name,
          d.registered_office, d.commercial_register, d.managing_director
        from company_partners p
        left join company_details d on d.tenant_id = p.tenant_id
          and d.contact_id = p.contact_id
        where p.tenant_id = ${tenantId()}
        order by p.account_digit asc nulls last, p.created_at asc, p.id asc`,
    );
    const text = (v: unknown) => (typeof v === 'string' ? v : '');
    return letterhead(
      state.form,
      state.profile,
      {
        name: text(company.name),
        registered_office: text(company.registered_office),
        commercial_register: text(company.commercial_register),
        managing_director: text(company.managing_director),
      },
      (res.rows as Row[])
        .filter((p) => partnerActive(p as { left_on: string | null }, date))
        .map((p) => ({
          role: text(p.role),
          natural_person: p.natural_person === true,
          name: text(p.name),
          registered_office: text(p.registered_office),
          commercial_register: text(p.commercial_register),
          managing_director: text(p.managing_director),
        })),
    );
  }

  // -- profile -----------------------------------------------------------

  async get(date: string = today()) {
    const profiles = await this.profiles();
    const settings = await this.db.execute(
      sql`select onboarding_completed_at from tenant_settings
        where tenant_id = ${tenantId()}`,
    );
    const completed = (settings.rows as Row[])[0]?.onboarding_completed_at;
    // The first state may start in the future, e.g. a planned change.
    const current = profileAt(profiles, date) ?? null;
    return {
      date,
      current,
      profiles,
      properties: current ? (taxProperties(current) ?? null) : null,
      fiscal_year: current ? fiscalYearAt(profiles, date) : null,
      suggestion: profiles.length === 0 ? await this.suggestion() : null,
      onboarding_completed_at: completed ? instant(completed) : null,
      onboarding_due:
        profiles.length === 0 && !completed && (await this.isUnused()),
    };
  }

  /** No own data yet; the seeded accounts and cash account do not count. */
  private async isUnused(): Promise<boolean> {
    const t = tenantId();
    const res = await this.db.execute(
      sql`select not (
        exists(select 1 from contacts where tenant_id = ${t})
        or exists(select 1 from invoices where tenant_id = ${t})
        or exists(select 1 from documents where tenant_id = ${t})
        or exists(select 1 from bookings where tenant_id = ${t})
        or exists(select 1 from bank_transactions where tenant_id = ${t})
        or exists(select 1 from bank_accounts where tenant_id = ${t} and not is_cash)
      ) as unused`,
    );
    return (res.rows as { unused: boolean }[])[0]?.unused === true;
  }

  /** Proposal from the name of the own company; never applied by itself. */
  private async suggestion() {
    const res = await this.db.execute(
      sql`select coalesce(nullif(d.legal_name, ''), c.display_name) as name
        from contacts c
        join contact_type_links l on l.tenant_id = c.tenant_id
          and l.contact_id = c.id and l.type = 'own'
        left join company_details d on d.tenant_id = c.tenant_id
          and d.contact_id = c.id
        where c.tenant_id = ${tenantId()}
          and ${workflowRecordFilter('contact', sql`c.id`)}
        order by c.created_at asc limit 1`,
    );
    const name = (res.rows as { name: string }[])[0]?.name;
    const found = name ? suggestLegalForm(name, LEGAL_FORMS) : null;
    return found
      ? { ...found, label: findLegalForm(found.legal_form)!.label }
      : null;
  }

  async save(dto: SaveProfileDto) {
    const { dry_run, expected_updated_at, ...values } = dto;
    if (dry_run) return this.preview(values);
    return masterdataWrite(this.databaseService, (tx) =>
      this.saveProfile(tx, values, expected_updated_at),
    );
  }

  /** The caller holds the tenant lock (masterdataWrite). */
  async saveProfile(
    tx: DbExecutor,
    dto: PutProfileDto,
    expectedUpdatedAt?: string,
  ) {
    const plan = await this.plan(tx, dto);
    if (plan.open.length > 0)
      throw new BadRequestException({
        error: 'profile_invalid',
        message: plan.open[0].message,
        fields: plan.open.map((issue) => ({ field: 'vat_status', ...issue })),
      });
    if (
      expectedUpdatedAt !== undefined &&
      plan.stored?.updated_at !== new Date(expectedUpdatedAt).toISOString()
    )
      throw new ConflictException({
        error: 'stale_record',
        message: 'Das Profil wurde inzwischen geändert. Bitte neu laden.',
      });
    const actor = currentTenant().email;
    const v = plan.values;
    const id = plan.stored?.id ?? randomUUID();
    if (!plan.stored || plan.changes.length > 0) {
      const columns = {
        legal_form: v.legal_form,
        activity: v.activity,
        profit_method: v.profit_method,
        founded_on: v.founded_on,
        fiscal_year_start_month: v.fiscal_year_start_month,
        vat_status: v.vat_status,
        vat_method: v.vat_method,
        vat_period: v.vat_period,
        vat_extension: v.vat_extension,
        trade_tax_rate: v.trade_tax_rate,
        municipality: v.municipality,
        federal_state: v.federal_state,
        tax_office: v.tax_office,
        tax_advisor: v.tax_advisor,
        charitable: v.charitable,
        charitable_notice_kind: v.charitable_notice_kind,
        charitable_notice_date: v.charitable_notice_date,
        charitable_purposes: v.charitable_purposes,
        corporate_tax_option: v.corporate_tax_option,
        in_formation: v.in_formation,
        in_liquidation: v.in_liquidation,
        register_type: v.register_type,
        register_court: v.register_court,
        register_number: v.register_number,
        registered_office: v.registered_office,
        management: JSON.stringify(v.management),
        supervisory_board_chair: v.supervisory_board_chair,
        share_capital: minorOrNull(v.share_capital),
        reserve_rate: v.reserve_rate,
        reserve_minimum: minorOrNull(v.reserve_minimum),
        reserve_cap_rate: v.reserve_cap_rate,
        size_class: v.size_class,
        extras: JSON.stringify(v.extras),
        updated_by: actor,
      };
      if (plan.stored) {
        await tx.execute(
          sql`update company_profiles set ${assignments(columns)}, updated_at = clock_timestamp()
            where tenant_id = ${tenantId()} and id = ${id}`,
        );
      } else {
        await insertRow(tx, 'company_profiles', {
          id,
          tenant_id: tenantId(),
          valid_from: v.valid_from,
          created_by: actor,
          ...columns,
        });
      }
      const saved = (await this.profiles(tx)).find((p) => p.id === id);
      await writeAudit(tx, {
        actor,
        action: plan.stored
          ? 'company_profile.update'
          : 'company_profile.create',
        entity: 'company_profile',
        entityId: id,
        before: plan.stored ?? null,
        after: saved,
      });
    }
    const accounts = await this.ensureAccounts(tx, plan.accounts);
    const profile = (await this.profiles(tx)).find((p) => p.id === id)!;
    return {
      dry_run: false,
      profile,
      changes: plan.changes,
      accounts_created: accounts,
      warnings: plan.warnings,
    };
  }

  private async preview(dto: PutProfileDto) {
    const plan = await this.plan(this.db, dto);
    return {
      dry_run: true,
      profile: plan.values,
      properties: taxProperties(plan.values) ?? null,
      changes: plan.changes,
      accounts_created: await this.missingAccounts(this.db, plan.accounts),
      warnings: plan.warnings,
    };
  }

  /** Shared by preview and save, so both always show the same effect. */
  private async plan(exec: DbExecutor, dto: PutProfileDto) {
    const form = findLegalForm(dto.legal_form);
    if (!form)
      throw new BadRequestException({
        error: 'profile_invalid',
        message: 'Diese Unternehmensform gibt es nicht.',
        fields: [
          {
            field: 'legal_form',
            code: 'unknown_legal_form',
            message: 'Diese Unternehmensform gibt es nicht.',
          },
        ],
      });
    const profiles = await this.profiles(exec);
    const stored = profiles.find((p) => p.valid_from === dto.valid_from);
    const before = stored ?? profileAt(profiles, dto.valid_from);
    const values = this.withDefaults(form, dto, before);
    const issues = profileIssues(values);
    const others = profiles.filter((p) => p !== stored);
    const previous = profileAt(others, values.valid_from);
    // A new start month opens a new fiscal year, so it begins on day one of it.
    if (
      previous &&
      previous.fiscal_year_start_month !== values.fiscal_year_start_month &&
      values.valid_from.slice(5) !==
        `${String(values.fiscal_year_start_month).padStart(2, '0')}-01`
    )
      issues.push({
        field: 'fiscal_year_start_month',
        code: 'change_at_start_of_year',
        message:
          'Ein anderes Geschäftsjahr kann nur an seinem ersten Tag beginnen. Setze „gilt ab“ auf diesen Tag.',
      });
    if (issues.length > 0)
      throw new BadRequestException({
        error: 'profile_invalid',
        message: issues[0].message,
        fields: issues,
      });
    // The preview shows an open answer as a warning, saving needs it.
    const open =
      form.vat_default === null &&
      dto.vat_status === undefined &&
      before?.legal_form !== form.key
        ? [
            {
              code: 'vat_status_required',
              message:
                'Bitte angeben, ob Umsatzsteuer berechnet wird: ja, nein als Kleinunternehmer oder nein, weil alles steuerfrei ist.',
            },
          ]
        : [];
    const partners = await this.partners(exec);
    const active = partners.filter((p) => partnerActive(p, values.valid_from));
    return {
      stored,
      values,
      changes: diff(before, values),
      warnings: [...open, ...partnerWarnings(form, active)],
      open,
      accounts: requiredAccounts(form, active, {
        charitable: values.charitable,
        separate_income: sphereScheme(values) === 'separate_income',
      }),
    };
  }

  /** Omitted fields keep the value of the state that applied before; on a
   * change of the legal form only values the new form allows are kept. */
  private withDefaults(
    form: LegalForm,
    dto: PutProfileDto,
    before: CompanyProfile | undefined,
  ): ProfileValues {
    const activity =
      dto.activity ??
      (before && form.activities.includes(before.activity)
        ? before.activity
        : form.activities[0]);
    const methods = profitMethodRule(form, activity);
    const profitMethod =
      dto.profit_method ??
      (before && methods?.allowed.includes(before.profit_method)
        ? before.profit_method
        : (methods?.default ?? 'balance'));
    const sameForm = before?.legal_form === form.key;
    const vatStatus =
      dto.vat_status ??
      (form.vat
        ? (before?.vat_status ?? form.vat_default ?? 'exempt')
        : form.vat_option && sameForm
          ? before.vat_status
          : 'exempt');
    const foundedOn = keep(dto.founded_on, before?.founded_on ?? null);
    const vatPeriod =
      dto.vat_period ??
      (before
        ? vatPeriodIn({ ...before, founded_on: foundedOn }, dto.valid_from)
        : defaultVatPeriod(foundedOn, dto.valid_from));
    return {
      valid_from: dto.valid_from,
      legal_form: form.key,
      activity,
      profit_method: profitMethod,
      founded_on: foundedOn,
      fiscal_year_start_month:
        dto.fiscal_year_start_month ??
        (calendarYearOnly(form, activity)
          ? 1
          : before && (sameForm || form.fiscal_year === 'registered')
            ? before.fiscal_year_start_month
            : form.fiscal_year === 'agriculture'
              ? 7
              : 1),
      vat_status: vatStatus,
      vat_method:
        dto.vat_method ??
        before?.vat_method ??
        (profitMethod === 'balance' ? 'soll' : 'ist'),
      vat_period: vatPeriod,
      vat_extension:
        dto.vat_extension ??
        (vatStatus === 'regular' && vatPeriod !== 'yearly'
          ? (before?.vat_extension ?? false)
          : false),
      trade_tax_rate: keep(dto.trade_tax_rate, before?.trade_tax_rate ?? null),
      municipality: dto.municipality ?? before?.municipality ?? '',
      federal_state: keep(dto.federal_state, before?.federal_state ?? null),
      tax_office: dto.tax_office ?? before?.tax_office ?? '',
      tax_advisor: dto.tax_advisor ?? before?.tax_advisor ?? false,
      charitable:
        dto.charitable ??
        (form.charitable_possible ? (before?.charitable ?? false) : false),
      charitable_notice_kind: keep(
        dto.charitable_notice_kind,
        before?.charitable_notice_kind ?? null,
      ),
      charitable_notice_date: keep(
        dto.charitable_notice_date,
        before?.charitable_notice_date ?? null,
      ),
      charitable_purposes:
        dto.charitable_purposes ?? before?.charitable_purposes ?? '',
      corporate_tax_option:
        dto.corporate_tax_option ??
        (form.corporate_tax_option_possible
          ? (before?.corporate_tax_option ?? false)
          : false),
      in_formation:
        dto.in_formation ??
        (form.in_formation_possible ? (before?.in_formation ?? false) : false),
      in_liquidation:
        dto.in_liquidation ??
        (form.liquidation_possible ? (before?.in_liquidation ?? false) : false),
      register_type: (dto.register_type ??
        form.register) as RegisterType | null,
      register_court: dto.register_court ?? before?.register_court ?? '',
      register_number:
        dto.register_number ??
        (sameForm ? (before?.register_number ?? '') : ''),
      registered_office:
        dto.registered_office ?? before?.registered_office ?? '',
      management:
        dto.management?.map((m) => ({
          name: m.name,
          role: m.role ?? '',
          chair: m.chair ?? false,
        })) ??
        before?.management ??
        [],
      supervisory_board_chair:
        dto.supervisory_board_chair ?? before?.supervisory_board_chair ?? '',
      share_capital: keep(
        dto.share_capital,
        sameForm ? (before?.share_capital ?? null) : null,
      ),
      reserve_rate: keep(
        dto.reserve_rate,
        sameForm ? (before?.reserve_rate ?? null) : null,
      ),
      reserve_minimum: keep(
        dto.reserve_minimum,
        sameForm ? (before?.reserve_minimum ?? null) : null,
      ),
      reserve_cap_rate: keep(
        dto.reserve_cap_rate,
        sameForm ? (before?.reserve_cap_rate ?? null) : null,
      ),
      size_class: keep(dto.size_class, before?.size_class ?? null),
      extras: dto.extras ?? before?.extras ?? {},
    };
  }

  /** Takes back a state entered by mistake. Accounts stay. */
  async removeProfile(id: string) {
    return masterdataWrite(this.databaseService, async (tx) => {
      const before = (await this.profiles(tx)).find((p) => p.id === id);
      if (!before) throw new NotFoundException({ error: 'not_found' });
      await tx.execute(
        sql`delete from company_profiles where tenant_id = ${tenantId()} and id = ${id}`,
      );
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'company_profile.delete',
        entity: 'company_profile',
        entityId: id,
        before,
      });
      return { ok: true };
    });
  }

  // -- partners ----------------------------------------------------------

  async listPartners() {
    const partners = await this.partners();
    return {
      data: partners.map((p) => ({ ...p, account_numbers: numbersOf(p) })),
      total: partners.length,
    };
  }

  async createPartner(dto: CreatePartnerDto) {
    return masterdataWrite(this.databaseService, (tx) =>
      this.insertPartner(tx, dto),
    );
  }

  /** The caller holds the tenant lock (masterdataWrite). */
  async insertPartner(tx: DbExecutor, dto: CreatePartnerDto) {
    const id = randomUUID();
    const values = await this.partnerValues(tx, dto, undefined);
    await insertRow(tx, 'company_partners', {
      id,
      tenant_id: tenantId(),
      created_by: currentTenant().email,
      ...partnerColumns(values),
    });
    return this.finishPartner(tx, id, 'create', null);
  }

  async updatePartner(id: string, dto: UpdatePartnerDto) {
    return masterdataWrite(this.databaseService, async (tx) => {
      const before = (await this.partners(tx)).find((p) => p.id === id);
      if (!before) throw new NotFoundException({ error: 'not_found' });
      const values = await this.partnerValues(tx, dto, before);
      await tx.execute(
        sql`update company_partners set ${assignments(partnerColumns(values))}, updated_at = clock_timestamp()
          where tenant_id = ${tenantId()} and id = ${id}`,
      );
      return this.finishPartner(tx, id, 'update', before);
    });
  }

  async removePartner(id: string) {
    try {
      return await masterdataWrite(this.databaseService, async (tx) => {
        const before = (await this.partners(tx)).find((p) => p.id === id);
        if (!before) throw new NotFoundException({ error: 'not_found' });
        await tx.execute(
          sql`delete from company_partners where tenant_id = ${tenantId()} and id = ${id}`,
        );
        await writeAudit(tx, {
          actor: currentTenant().email,
          action: 'company_partner.delete',
          entity: 'company_partner',
          entityId: id,
          before,
        });
        return { ok: true };
      });
    } catch (error) {
      if (
        error instanceof ConflictException &&
        (error.getResponse() as { error?: string }).error ===
          'masterdata_conflict'
      )
        throw new ConflictException({
          error: 'partner_in_use',
          message:
            'Zu dieser Person gibt es schon Vorgänge. Trage stattdessen das Austrittsdatum ein.',
        });
      throw error;
    }
  }

  private async finishPartner(
    tx: DbExecutor,
    id: string,
    action: 'create' | 'update',
    before: CompanyPartner | null,
  ) {
    const partner = (await this.partners(tx)).find((p) => p.id === id)!;
    await writeAudit(tx, {
      actor: currentTenant().email,
      action: `company_partner.${action}`,
      entity: 'company_partner',
      entityId: id,
      before,
      after: partner,
    });
    const profile = await this.latestForm(tx);
    const accounts = await this.ensureAccounts(
      tx,
      requiredAccounts(profile, [partner]),
    );
    return {
      partner: { ...partner, account_numbers: numbersOf(partner) },
      accounts_created: accounts,
    };
  }

  /** Newest state, also when it only starts in the future. */
  private async latestForm(exec: DbExecutor): Promise<LegalForm> {
    const form = findLegalForm((await this.profiles(exec)).at(-1)?.legal_form);
    if (!form)
      throw new ConflictException({
        error: 'profile_required',
        message: 'Lege zuerst die Unternehmensform fest.',
      });
    return form;
  }

  private async partnerValues(
    tx: DbExecutor,
    dto: UpdatePartnerDto,
    before: CompanyPartner | undefined,
  ) {
    const form = await this.latestForm(tx);
    const values = {
      role: dto.role ?? before!.role,
      name: dto.name ?? before!.name,
      contact_id: keep(dto.contact_id, before?.contact_id ?? null),
      natural_person: dto.natural_person ?? before?.natural_person ?? true,
      managing: dto.managing ?? before?.managing ?? false,
      member_number: dto.member_number ?? before?.member_number ?? '',
      account_digit: keep(dto.account_digit, before?.account_digit ?? null),
      accounts: dto.accounts ?? before?.accounts ?? {},
      contribution: dto.contribution ?? before?.contribution ?? 0,
      contribution_paid: keep(
        dto.contribution_paid,
        before?.contribution_paid ?? null,
      ),
      liability_amount: keep(
        dto.liability_amount,
        before?.liability_amount ?? null,
      ),
      share_parts: keep(dto.share_parts, before?.share_parts ?? null),
      share_count: keep(dto.share_count, before?.share_count ?? null),
      loss_participation:
        dto.loss_participation ?? before?.loss_participation ?? true,
      unit_label: dto.unit_label ?? before?.unit_label ?? '',
      unit_count: keep(dto.unit_count, before?.unit_count ?? null),
      fee_amount: keep(dto.fee_amount, before?.fee_amount ?? null),
      fee_interval: keep(dto.fee_interval, before?.fee_interval ?? null),
      joined_on: keep(dto.joined_on, before?.joined_on ?? null),
      left_on: keep(dto.left_on, before?.left_on ?? null),
      extras: dto.extras ?? before?.extras ?? {},
    };
    const fail = (field: string, code: string, message: string): never => {
      throw new BadRequestException({
        error: 'partner_invalid',
        message,
        fields: [{ field, code, message }],
      });
    };
    const rule = form.partner_roles.find((r) => r.role === values.role);
    if (!rule && values.role !== before?.role)
      fail(
        'role',
        'role_not_allowed',
        `Diese Rolle gibt es bei ${form.label} nicht.`,
      );
    if (values.joined_on && values.left_on && values.left_on < values.joined_on)
      fail('left_on', 'before_joining', 'Der Austritt liegt vor dem Eintritt.');
    for (const [purpose, number] of Object.entries(values.accounts))
      if (
        !(PARTNER_ACCOUNT_PURPOSES as readonly string[]).includes(purpose) ||
        typeof number !== 'string' ||
        !/^2\d{3}$/.test(number)
      )
        fail(
          'accounts',
          'account_invalid',
          'Eigene Konten liegen zwischen 2000 und 2999.',
        );
    if (values.contact_id && values.contact_id !== before?.contact_id) {
      const contact = await tx.execute(
        sql`select 1 from contacts where tenant_id = ${tenantId()} and id = ${values.contact_id}`,
      );
      if (contact.rows.length === 0)
        fail(
          'contact_id',
          'contact_not_found',
          'Diesen Kontakt gibt es nicht.',
        );
    }
    const others = (await this.partners(tx)).filter((p) => p.id !== before?.id);
    if (
      rule?.max &&
      others.filter((p) => p.role === values.role && !p.left_on).length >=
        rule.max &&
      !values.left_on &&
      (!before || before.role !== values.role || before.left_on)
    )
      fail(
        'role',
        'too_many',
        `Bei ${form.label} gibt es davon nur ${rule.max}.`,
      );
    const series = digitSeries(values.role);
    if (!series) {
      values.account_digit = null;
      return values;
    }
    const taken = new Set(
      others
        .filter((p) => digitSeries(p.role) === series)
        .map((p) => p.account_digit),
    );
    if (values.account_digit !== null && taken.has(values.account_digit)) {
      // A changed role may collide in the new series; take a free digit then.
      if (dto.account_digit !== undefined)
        fail(
          'account_digit',
          'digit_taken',
          'Diese Kontoziffer ist schon vergeben.',
        );
      values.account_digit = null;
    }
    if (values.account_digit === null && dto.account_digit !== null) {
      const free = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].find((d) => !taken.has(d));
      values.account_digit = free ?? null;
    }
    return values;
  }

  // -- accounts ----------------------------------------------------------

  /** Adds only what is missing; existing accounts keep their name. */
  async ensureAccounts(
    tx: DbExecutor,
    needs: AccountNeed[],
  ): Promise<AccountNeed[]> {
    const missing = await this.missingAccounts(tx, needs);
    for (const account of missing)
      await tx.execute(
        sql`insert into chart_of_accounts (id, tenant_id, framework, number, name, is_default, show_in_menu)
          values (${randomUUID()}, ${tenantId()}, '04', ${account.number}, ${account.name}, false, true)
          on conflict (tenant_id, framework, number) do nothing`,
      );
    return missing;
  }

  private async missingAccounts(
    exec: DbExecutor,
    needs: AccountNeed[],
  ): Promise<AccountNeed[]> {
    const res = await exec.execute(
      sql`select number from chart_of_accounts
        where tenant_id = ${tenantId()} and framework = '04'`,
    );
    const known = new Set(
      (res.rows as { number: string }[]).map((r) => r.number),
    );
    return needs.filter((n) => !known.has(n.number));
  }
}

/** undefined keeps, null clears. */
function keep<T>(value: T | undefined, before: T): T {
  return value === undefined ? before : value;
}

function numbersOf(p: CompanyPartner) {
  return Object.fromEntries(
    Object.entries(partnerAccounts(p)).map(([key, a]) => [key, a.number]),
  );
}

function partnerWarnings(form: LegalForm, partners: CompanyPartner[]) {
  const warnings: { code: string; message: string }[] = [];
  const roles = new Set(form.partner_roles.map((r) => r.role));
  for (const p of partners)
    if (!roles.has(p.role))
      warnings.push({
        code: 'partner_role_mismatch',
        message: `${p.name}: Die Rolle passt nicht zu ${form.label}.`,
      });
  return warnings;
}

function diff(before: CompanyProfile | undefined, after: ProfileValues) {
  return (Object.keys(after) as (keyof ProfileValues)[])
    .filter((field) => field !== 'valid_from')
    .filter(
      (field) =>
        stable(before?.[field] ?? null) !== stable(after[field] ?? null) &&
        // A first state lists what is set, not every empty field.
        (before ||
          !['null', '""', 'false', '[]', '{}'].includes(stable(after[field]))),
    )
    .map((field) => ({
      field,
      before: before?.[field] ?? null,
      after: after[field],
    }));
}

/** JSON independent of key order: jsonb does not keep it. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );
}

function partnerColumns(
  values: Omit<CompanyPartner, 'id' | 'created_at' | 'updated_at'>,
) {
  return {
    ...values,
    accounts: JSON.stringify(values.accounts),
    contribution: toMinor(values.contribution),
    contribution_paid: minorOrNull(values.contribution_paid),
    liability_amount: minorOrNull(values.liability_amount),
    fee_amount: minorOrNull(values.fee_amount),
    extras: JSON.stringify(values.extras),
  };
}

type Columns = Record<string, string | number | boolean | null>;

/** Column names come from the literals above, never from a request. */
function assignments(columns: Columns) {
  return sql.join(
    Object.entries(columns).map(
      ([name, value]) => sql`${sql.identifier(name)} = ${value}`,
    ),
    sql`, `,
  );
}

/** Statement time, so rows of one transaction keep their order. */
async function insertRow(tx: DbExecutor, table: string, columns: Columns) {
  const entries = Object.entries(columns);
  await tx.execute(
    sql`insert into ${sql.identifier(table)} (${sql.join(
      entries.map(([name]) => sql.identifier(name)),
      sql`, `,
    )}, created_at) values (${sql.join(
      entries.map(([, value]) => sql`${value}`),
      sql`, `,
    )}, clock_timestamp())`,
  );
}
