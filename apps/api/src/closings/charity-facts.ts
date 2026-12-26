import type { CharityFacts } from '../annual-accounts/closing-taxes';
import type { BilanzService } from '../bilanz/bilanz.service';
import type { DbExecutor } from '../common/audit';
import type { DatabaseService } from '../database/database.service';
import type {
  CompanyProfile,
  LegalFormsService,
} from '../legal-forms/legal-forms.service';
import { toMinor } from '../money';
import { ReservesService } from '../nonprofit/reserves.service';
import {
  businessLimit,
  businessReceipts,
  SPHERES,
  sphereTotals,
} from '../nonprofit/rules';
import {
  type FiscalRange,
  isAssignable,
  SpheresService,
} from '../nonprofit/spheres.service';

/** Taxes on the income only concern the taxable business. */
const INCOME_TAX = /^76[0-5]\d$/;

/** Spheres of a charitable body with a balance sheet, § 64 AO, and the use of
 * its funds, § 55 Abs. 1 Nr. 5, § 62 AO. */
export async function charityFacts(input: {
  tx: DbExecutor;
  database: DatabaseService;
  legalForms: LegalFormsService;
  bilanz: BilanzService;
  profiles: CompanyProfile[];
  range: FiscalRange;
}): Promise<CharityFacts> {
  const { tx, profiles, range, bilanz } = input;
  const spheres = new SpheresService(input.database, input.legalForms, bilanz);
  const { facts } = await spheres.facts(profiles, range, tx);
  const posted = facts.filter((f) => !f.draft).filter(isAssignable);
  const totals = sphereTotals(posted);
  const sphereOf = new Map(posted.map((f) => [f.id, f.sphere]));
  const { postings, names } = await bilanz.accountPostings(range.to);
  const business: CharityFacts['business'] = [];
  for (const [number, list] of postings) {
    // Income, expenses and taxes; the use of the result is no income.
    if (!/^(?:[4-6]\d{3}|7[0-6]\d\d)$/.test(number)) continue;
    const closing = list
      .filter(
        (p) =>
          p.date >= range.from &&
          (INCOME_TAX.test(number) ||
            sphereOf.get(p.tax_source_booking_id ?? p.booking_id) ===
              'business'),
      )
      .reduce((sum, p) => sum + p.soll - p.haben, 0);
    if (closing !== 0)
      business.push({
        number,
        name: names.get(number) ?? `Konto ${number}`,
        opening: 0,
        closing,
      });
  }
  const reserves = new ReservesService(input.database, spheres);
  const overview = await reserves.overview(range.year, tx);
  const funds = overview.use_of_funds.at(-1);
  return {
    business_income: businessReceipts(posted),
    business_limit: businessLimit(range.year),
    business: business.sort((a, b) => a.number.localeCompare(b.number)),
    unassigned: posted.filter((f) => !f.sphere && !INCOME_TAX.test(f.account))
      .length,
    spheres: SPHERES.map((s) => ({
      key: s.key,
      label: s.label,
      income: totals[s.key].income,
      expense: totals[s.key].expense,
    })),
    funds: {
      open: toMinor(funds?.open_total ?? 0),
      overdue: toMinor(
        (funds?.open ?? [])
          .filter((o) => o.overdue)
          .reduce((sum, o) => sum + o.amount, 0),
      ),
      exempt: funds?.exempt ?? true,
      reserves: toMinor(overview.total),
      free_exceeded: toMinor(overview.free_reserve.exceeded),
    },
  };
}
