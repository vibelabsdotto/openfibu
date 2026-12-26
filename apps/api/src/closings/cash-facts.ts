import type {
  CashFacts,
  CharityFacts,
  CommunityFacts,
} from '../annual-accounts/cash-closing';
import type { EuerEntry, PartnerAmount } from '../annual-accounts/cash-profit';
import { closingPrefix } from '../annual-accounts/proposals';
import { BilanzService } from '../bilanz/bilanz.service';
import { classifyAccount, isLiquidAccount } from '../common/account-class';
import type { DbExecutor } from '../common/audit';
import { closingEntries } from './closing-sources';
import { partnerWeights } from '../company-tax/forecast';
import type { DatabaseService } from '../database/database.service';
import { EuerService } from '../euer/euer.service';
import {
  LegalFormsService,
  type CompanyProfile,
} from '../legal-forms/legal-forms.service';
import {
  addDays,
  type fiscalYearRange,
  sphereScheme,
  taxProperties,
} from '../legal-forms/profile';
import type { LegalForm } from '../legal-forms/types';
import { CommunityService } from '../members/community.service';
import { toMinor } from '../money';
import { bodyFacts } from '../nonprofit/body-facts';
import { ReservesService } from '../nonprofit/reserves.service';
import {
  businessLimit,
  businessReceipts,
  RESERVE_KINDS,
  SPHERES,
  sphereTotals,
} from '../nonprofit/rules';
import { isAssignable, SpheresService } from '../nonprofit/spheres.service';

/** Facts of a year without a balance sheet. Everything comes from the services
 * behind the reports, read in the transaction of the closing. */

type Shared =
  | 'period'
  | 'company'
  | 'company_issues'
  | 'trade_tax_rate'
  | 'frozen_tax_rules'
  | 'dates'
  | 'assets'
  | 'asset_issues'
  | 'asset_gaps'
  | 'assets_pending'
  | 'drafts'
  | 'source_issues'
  | 'vat_status'
  | 'vat_method'
  | 'vat_special_prepayment'
  | 'vat'
  | 'vat_filed'
  | 'vat_issues'
  | 'answers'
  | 'items'
  | 'submitted';
interface CashInput {
  tx: DbExecutor;
  /** Its `db` is the transaction. */
  database: DatabaseService;
  range: NonNullable<ReturnType<typeof fiscalYearRange>>;
  profile: CompanyProfile;
  form: LegalForm;
  base: Pick<CashFacts, Shared> & {
    allowances: CashFacts['rules']['allowances'];
  };
  inputs: Record<string, Record<string, unknown> | undefined>;
}

/** Reasons the Anlage EÜR cannot count a booking; others come from the tax
 * case and are listed with the bookings as well. */
const EUER_ISSUES: Record<string, string> = {
  tax_component_provenance_invalid:
    'Bei einer Buchung passen die Steuerzeilen nicht oder der Beleg lässt sich nicht öffnen.',
  euer_reverse_charge_non_deductible_cash_allocation_unsupported:
    'Eine Buchung mit Reverse Charge ohne vollen Vorsteuerabzug fehlt in der EÜR.',
  asset_disposal_source_evidence_invalid:
    'Beim Verkauf einer Anlage fehlt der Beleg.',
  invoice_correction_refund_evidence_invalid:
    'Bei einer erstatteten Rechnung fehlt der Nachweis.',
  invoice_payment_source_allocation_missing:
    'Eine Zahlung passt zu keiner Rechnung.',
  euer_payable_payment:
    'Eine Zahlung steht auf einem Konto für Forderungen oder Verbindlichkeiten. Die Einnahme oder Ausgabe dazu fehlt in der EÜR. Storniere beide Buchungen und buche die Zahlung direkt auf das Konto der Einnahme oder Ausgabe.',
  cash_counteraccount_missing: 'Einer Zahlung fehlt das Gegenkonto.',
  monthly_cash_revenue_account_missing:
    'Einer Monatsrechnung fehlt das Erlöskonto.',
};

/** Without a business there is no trade tax return. */
const TRADE_TAX_FACTS = new Set(['municipality', 'trade_tax_rate']);

const counted = (messages: readonly string[]) =>
  [...new Set(messages)].map((message) => ({
    message,
    count: messages.filter((m) => m === message).length,
  }));

export async function cashFacts(input: CashInput): Promise<CashFacts> {
  const { tx, database, range, profile, form, base, inputs } = input;
  const { year, from, to } = range;
  const { allowances, ...shared } = base;
  const tax = taxProperties(profile)!;
  const legalForms = new LegalFormsService(database);
  const bilanz = new BilanzService(database);
  const euer = new EuerService(database, legalForms);
  const spheres = new SpheresService(database, legalForms, bilanz);

  const closing = await bilanz.trialBalance(to);
  const opening = new Map(
    (await bilanz.trialBalance(addDays(from, -1))).accounts.map((a) => [
      a.number,
      a.balance,
    ]),
  );
  const names = Object.fromEntries(
    closing.accounts.map((a) => [a.number, a.name]),
  );
  /** Debit less credit within the year. */
  const movement = (...ranges: Array<[number, number]>) =>
    closing.accounts
      .filter(
        (a) =>
          a.number.length === 4 &&
          ranges.some(
            ([x, y]) => Number(a.number) >= x && Number(a.number) <= y,
          ),
      )
      .map((a) => ({
        label: `${a.number} ${a.name}`,
        amount: a.balance - (opening.get(a.number) ?? 0),
      }))
      .filter((a) => a.amount !== 0);
  const sum = (list: Array<{ amount: number }>) =>
    list.reduce((n, a) => n + a.amount, 0);
  // Capital accounts take both directions, see common/capital-cases.
  const capital = movement([2000, 2019]);

  const all = await euer.getEuer(year);
  const issues = all.blocking_issues.map(
    (i) =>
      EUER_ISSUES[i.reason] ??
      'Bei einer Buchung fehlen Angaben zur Umsatzsteuer.',
  );

  const charity = profile.charitable
    ? await charityFacts(input, spheres, legalForms)
    : null;
  const separate =
    sphereScheme(profile) === 'separate_income'
      ? await bodyFacts(
          spheres,
          bilanz,
          await legalForms.profiles(),
          spheres.range(await legalForms.profiles(), year),
        )
      : null;
  const taxable = separate
    ? separate.facts.business
    : charity
      ? charity.facts.years.find((y) => y.year === year)!.receipts >
        businessLimit(year)
      : tax.income_tax !== 'none';
  let own: Awaited<ReturnType<EuerService['getEuer']>> | null = null;
  const part = charity ?? separate;
  if (part && ((taxable && profile.profit_method === 'euer') || separate)) {
    if (taxable && profile.profit_method === 'euer')
      own = await euer.getEuer(year, part.business);
    if (part.unsupported)
      issues.push(
        ...Array<string>(part.unsupported).fill(
          'Eine Monatsrechnung ist keinem Bereich zugeordnet und fehlt im Bericht.',
        ),
      );
  } else if (taxable && !part) own = all;

  return {
    ...shared,
    company_issues: [
      ...shared.company_issues.filter(
        (i) => !part || taxable || !TRADE_TAX_FACTS.has(i.code),
      ),
      ...(taxable && !own
        ? [
            {
              code: 'profit_method',
              message: separate
                ? 'Der wirtschaftliche Betrieb braucht eine EÜR. Wähle sie in den Einstellungen.'
                : `Der wirtschaftliche Geschäftsbetrieb liegt über ${(businessLimit(year) / 10_000).toLocaleString('de-DE')} €. Er braucht eine EÜR. Wähle sie in den Einstellungen.`,
            },
          ]
        : []),
    ],
    rules: {
      capital: form.capital,
      activity: profile.activity,
      income_tax: tax.income_tax,
      trade_tax: tax.trade_tax,
      allowances,
    },
    partners: await partnerBasis(legalForms, range),
    euer: own && {
      accounts: [...own.einnahmen, ...own.ausgaben, ...own.sonstige].map(
        ({ account, name, amount }) => ({ account, name, amount }),
      ),
      form: own.form,
      ten_days: own.ten_day_rule,
    },
    overview: {
      income: all.einnahmen.map(plain),
      expense: all.ausgaben.map(plain),
      other: all.sonstige.map(plain),
    },
    // Free withdrawals of goods and services, credit side.
    private_use_booked: -sum(movement([4600, 4689])) || 0,
    withdrawals:
      sum(movement([2100, 2179], [2200, 2349], [2500, 2579])) +
      sum(capital.filter((a) => a.amount > 0)),
    contributions:
      -sum([
        ...movement([2180, 2199], [2580, 2599]),
        ...capital.filter((a) => a.amount < 0),
      ]) || 0,
    banks: closing.accounts
      .filter(
        (a) =>
          a.balance !== 0 &&
          classifyAccount(a.number).kind !== 'neutral' &&
          isLiquidAccount(a.number),
      )
      .map((a) => ({ label: `${a.number} ${a.name}`, amount: a.balance })),
    asset_names: names,
    low_value: movement([670, 679], [6260, 6269], [6845, 6845]),
    source_issues: [...shared.source_issues, ...counted(issues)],
    foreign_currency: closing.skipped_foreign,
    entries: list<EuerEntry>(inputs.euer_lines, (e) => ({
      ...e,
      amount: toMinor(e.amount),
    })),
    partner_amounts: list<PartnerAmount>(inputs.partner_amounts, (p) => ({
      partner_id: p.partner_id,
      prior: toMinor(p.prior),
      special: toMinor(p.special),
      share: p.share === null ? null : toMinor(p.share),
    })),
    asset_groups: (inputs.account_positions ?? {}) as Record<string, string>,
    charity: charity?.facts ?? null,
    ...(separate
      ? {
          body: separate.facts,
          closing_entries: await closingEntries(tx, closingPrefix(range)),
        }
      : {}),
    community:
      form.capital === 'community'
        ? await communityFacts(
            new CommunityService(database, legalForms, spheres),
            tx,
            year,
          )
        : null,
  };
}

const plain = ({
  account,
  name,
  amount,
}: {
  account: string;
  name: string;
  amount: number;
}) => ({ account, name, amount });

/** null: nobody entered or confirmed anything yet. */
const list = <T>(
  data: Record<string, unknown> | undefined,
  read: (row: T) => T,
): T[] | null => (data ? (data.items as T[]).map(read) : null);

/** Everybody who took part during the year, leavers included. */
async function partnerBasis(
  legalForms: LegalFormsService,
  { from, to }: CashInput['range'],
): Promise<CashFacts['partners']> {
  const partners = (await legalForms.partners()).filter(
    (p) =>
      ['owner', 'general_partner', 'limited_partner'].includes(p.role) &&
      (!p.left_on || p.left_on >= from) &&
      (!p.joined_on || p.joined_on <= to),
  );
  const weights = partnerWeights(partners);
  return partners.map((p, i) => ({
    id: p.id,
    name: p.name,
    weight: weights[i],
    loss: p.loss_participation,
    joined_on: p.joined_on,
    left_on: p.left_on,
  }));
}

async function charityFacts(
  { tx, database, range, profile }: CashInput,
  spheres: SpheresService,
  legalForms: LegalFormsService,
): Promise<{
  facts: CharityFacts;
  /** Bookings of the taxable business. */
  business: Set<string>;
  unsupported: number;
}> {
  const { year } = range;
  const profiles = await legalForms.profiles();
  const reserves = await new ReservesService(database, spheres).overview(
    year,
    tx,
  );
  const years = [];
  for (const y of [year - 2, year - 1, year]) {
    const { facts, unsupported } = await spheres.facts(
      profiles,
      spheres.range(profiles, y),
    );
    years.push({ year: y, facts: facts.filter(isAssignable), unsupported });
  }
  const now = years[2];
  const totals = sphereTotals(now.facts);
  const funds = reserves.use_of_funds.find((f) => f.year === year);
  return {
    business: new Set(
      now.facts.filter((f) => f.sphere === 'business').map((f) => f.id),
    ),
    unsupported: now.unsupported.length,
    facts: {
      purposes: profile.charitable_purposes,
      years: years.map(({ year: y, facts }) => {
        const t = sphereTotals(facts);
        return {
          year: y,
          income: t.total.income,
          business: t.business.income,
          receipts: businessReceipts(facts),
          business_expense: t.business.expense,
          purpose: t.purpose.income,
          unassigned: facts.filter((f) => !f.sphere).length,
        };
      }),
      spheres: SPHERES.map(({ key, label }) => ({
        key,
        label,
        income: totals[key].income,
        expense: totals[key].expense,
      })),
      business_limit: businessLimit(year),
      reserves: RESERVE_KINDS.map(({ key, label, basis }) => ({
        key,
        label,
        basis,
        amount: reserves.reserves
          .filter((r) => r.kind === key)
          .reduce((n, r) => n + toMinor(r.left), 0),
      })).filter((r) => r.amount !== 0),
      assets_added: reserves.reserves
        .filter((r) => r.kind === 'assets' && !r.opening)
        .map((r) => ({ year: r.year, amount: toMinor(r.amount) })),
      free_reserve_exceeded: toMinor(reserves.free_reserve.exceeded),
      overdue_funds:
        !funds || funds.exempt
          ? 0
          : funds.open
              .filter((o) => o.overdue)
              .reduce((n, o) => n + toMinor(o.amount), 0),
      funds_exempt: funds?.exempt ?? true,
      overdue_plans: reserves.reserves.filter((r) => r.due).length,
      report: await spheres.reportDocument(year),
    },
  };
}

/** The statement the owners resolved, otherwise the newest draft. */
async function communityFacts(
  community: CommunityService,
  tx: DbExecutor,
  year: number,
): Promise<CommunityFacts> {
  const { data } = await community.list({ year, kind: 'statement' });
  const found =
    data.find((p) => p.status === 'resolved') ??
    data.find((p) => p.status === 'draft');
  if (!found)
    return {
      resolved_on: null,
      version: null,
      status: null,
      issues: [],
      reports: [],
    };
  const plan = await community.get(found.id);
  const reports: CommunityFacts['reports'] = [];
  if (plan.allocations.length) {
    reports.push({
      name: 'jahresabrechnung.pdf',
      label: 'Jahresabrechnung mit Vermögensbericht',
      report: await community.document(found.id),
    });
    for (const [i, a] of plan.allocations.entries())
      reports.push({
        name: `einzelabrechnung-${i + 1}.pdf`,
        label: `Einzelabrechnung ${[a.unit_label, a.name].filter(Boolean).join(', ')}`,
        report: await community.document(found.id, a.key),
      });
  }
  return {
    resolved_on: plan.resolved_on,
    version: plan.version,
    status: found.status === 'resolved' ? 'resolved' : 'draft',
    issues: plan.issues.map((i) => i.message),
    reports,
  };
}
