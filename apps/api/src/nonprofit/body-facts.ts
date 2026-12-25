import type {
  BodyFacts,
  SphereAccount,
} from '../annual-accounts/separate-income';
import { taxRole, type TaxRole } from '../annual-accounts/tax-accounts';
import type { BilanzService } from '../bilanz/bilanz.service';
import { profileForm } from '../legal-forms/catalogue';
import type { CompanyProfile } from '../legal-forms/legal-forms.service';
import { profileAt } from '../legal-forms/profile';
import { toMinor } from '../money';
import { type LedgerFact, VAT_ACCOUNT } from './facts';
import { sphereTotals } from './rules';
import {
  type FiscalRange,
  isAssignable,
  type SpheresService,
} from './spheres.service';

const between = (from: number, to: number) => (f: { account: string }) =>
  Number(f.account) >= from && Number(f.account) <= to;
const isCapital = between(7100, 7199);
const isRental = between(4860, 4869);
/** Exchange gains and sales of assets. */
const isSale = between(4840, 4859);

/** Income taxes and their side payments, never a cost of the income. */
const TAX_ROLES = new Set<TaxRole | undefined>([
  'corporate_tax',
  'corporate_tax_previous',
  'solidarity',
  'solidarity_previous',
  'capital_yields_tax',
  'capital_yields_solidarity',
  'trade_tax',
  'trade_tax_previous',
  'tax_penalty',
]);

/** Spheres of a year of an association or foundation that is not charitable,
 * with the bookings of its business. */
export async function bodyFacts(
  spheres: SpheresService,
  bilanz: BilanzService,
  profiles: CompanyProfile[],
  range: FiscalRange,
): Promise<{
  facts: BodyFacts;
  business: Set<string>;
  unsupported: number;
  /** Bookings that already have a sphere. */
  assigned: number;
}> {
  const profile = profileAt(profiles, range.to)!;
  const rule = profileForm(profile)!.separate_income!;
  const { facts: all, unsupported } = await spheres.facts(profiles, range);
  const facts = all.filter(isAssignable);
  const totals = sphereTotals(facts);
  const sums = (list: LedgerFact[]): SphereAccount[] => {
    const byAccount = new Map<string, SphereAccount>();
    for (const f of list) {
      const known = byAccount.get(f.account);
      if (known) known.amount += f.gross;
      else
        byAccount.set(f.account, {
          account: f.account,
          name: f.account_name,
          amount: f.gross,
        });
    }
    return [...byAccount.values()]
      .filter((a) => a.amount !== 0)
      .sort((a, b) => a.account.localeCompare(b.account));
  };
  const isTax = (f: LedgerFact) => TAX_ROLES.has(taxRole(f.account));
  const isVat = (f: LedgerFact) => VAT_ACCOUNT.test(f.account);
  const of = (sphere: string, direction: LedgerFact['direction']) =>
    facts.filter((f) => f.sphere === sphere && f.direction === direction);

  const purpose = of('ideal', 'income');
  const isFee = (f: LedgerFact) => rule.members && f.account === '4090';
  const isGift = (f: LedgerFact) => /^409[12]$/.test(f.account);
  const income = of('assets', 'income').filter((f) => !isVat(f));
  const participation = (f: LedgerFact) =>
    taxRole(f.account) === 'participation';
  const interest = (f: LedgerFact) => isCapital(f) && !participation(f);
  const open = (f: LedgerFact) =>
    participation(f) ||
    isSale(f) ||
    (Number(f.account) >= 7000 && !isCapital(f));

  const business = facts.some((f) => f.sphere === 'business' && !isTax(f));

  const { accounts } = await bilanz.trialBalance(range.to);
  const held = (...numbers: string[]) => {
    const found = accounts.filter(
      (a) => numbers.includes(a.number) && a.balance !== 0,
    );
    return found.length ? -found.reduce((n, a) => n + a.balance, 0) : null;
  };
  const document = await spheres.reportDocument(range.year);
  return {
    business: new Set(
      facts.filter((f) => f.sphere === 'business').map((f) => f.id),
    ),
    unsupported: unsupported.length,
    assigned: facts.filter((f) => f.sphere && !f.second).length,
    facts: {
      members: rule.members,
      registered: rule.economic_purpose,
      unassigned: facts.filter((f) => !f.sphere && !f.second).length,
      spheres: spheres.rules(profiles, range.to).spheres.map((s) => ({
        key: s.key,
        label: s.label,
        income: totals[s.key].income,
        expense: totals[s.key].expense,
      })),
      business,
      fees: purpose.filter(isFee).reduce((n, f) => n + f.gross, 0),
      ideal_open: sums(purpose.filter((f) => !isFee(f) && !isGift(f))),
      capital: sums(income.filter(interest)),
      rental: sums(income.filter(isRental)),
      other: sums(
        income.filter((f) => !interest(f) && !isRental(f) && !open(f)),
      ),
      asset_open: sums(income.filter(open)),
      asset_costs: sums(
        of('assets', 'expense').filter((f) => !isTax(f) && !isVat(f)),
      ),
      asset_vat: facts.some(
        (f) => f.sphere === 'assets' && (f.tax !== 0 || isVat(f)),
      ),
      taxes: sums(
        facts.filter(
          (f) =>
            f.direction === 'expense' &&
            isTax(f) &&
            // The Anlage EÜR of the business holds its own.
            !(business && f.sphere === 'business'),
        ),
      ),
      net_assets: toMinor((await spheres.assets(range.to)).net),
      endowment: held('2040', '2041'),
      exchange_reserve: held('2045') ?? 0,
      federal_state: profile.federal_state,
      report: document,
    },
  };
}
