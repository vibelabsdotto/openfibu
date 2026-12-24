import type { AccountShare } from '../statements';

/** Input of the E-Bilanz for every group of legal forms. The figures come from
 * the closing and its mapping of accounts to positions; the generator adds the
 * totals along the official calculation rules, checks the report and writes
 * it. It never decides on its own to which position an account belongs.
 *
 * Amounts are minor units (100 = 1 cent). An amount carries the sign of its
 * position: a debt of 100 is +100, a loss carried forward on the side of the
 * liabilities is negative.
 *
 * Rules: "Technischer Leitfaden zur HGB-Taxonomie 6.10" (08.06.2026) and 6.9,
 * https://www.esteuer.de, chapters B.4 to B.19. */

export type TaxonomyVersion = '6.9' | '6.10';

/** KSt, EU and PG of the technical guide, B.4. */
export type FormGroup = 'corporation' | 'sole_proprietor' | 'partnership';

/** Codes of the module GCD, genInfo.report.id.statementType. */
export type StatementKind =
  /** Jahresabschluss, also of a short fiscal year. */
  | 'annual'
  | 'opening'
  | 'liquidation_opening'
  | 'liquidation_interim'
  | 'liquidation_closing'
  /** Aufgabebilanz, § 16 EStG. */
  | 'cessation';

/** revisionStatus: first, corrected (§ 4 Abs. 2 Satz 1 EStG), changed
 * (§ 4 Abs. 2 Satz 2 EStG), both. */
export type Revision =
  'first' | 'corrected' | 'changed' | 'corrected_and_changed';

/** accountingStandard. "uniform": one balance sheet for both purposes,
 * "tax": tax balance sheet. Both allow neither figures of the previous year
 * nor a reconciliation (B.15, B.16). "commercial": commercial balance sheet
 * with figures of the previous year and a reconciliation. */
export type AccountingStandard = 'uniform' | 'commercial' | 'tax';

export interface ReportPeriod {
  /** For an opening balance sheet from = to = day of the balance sheet. */
  from: string;
  to: string;
  previous: { from: string; to: string } | null;
}

export interface ReportCompany {
  name: string;
  /** Last part of genInfo.company.id.legalStatus.legalStatus, e.g. UG, GMBH,
   * KG, EUN. */
  legal_status: string;
  street: string;
  house_no: string;
  zip_code: string;
  city: string;
  country: string;
  /** 13 digits, ELSTER form. Empty only in an opening balance sheet. */
  tax_number: string;
  /** Four digits. */
  tax_office_number: string;
  /** Tax identification number of the owner, sole proprietors only. */
  personal_tax_id: string;
  /** W-IdNr. */
  economic_id: string;
  business: string;
  income: 'trade' | 'selfEmployment' | 'forestryAndAgriculture';
}

export interface ReportSender {
  name: string;
  street: string;
  house_no: string;
  zip_code: string;
  city: string;
  country: string;
  phone: string;
  email: string;
}

/** Last part of genInfo.company.id.shareholder.group. */
export type OwnerGroup =
  | 'genPartnerFullyLiable'
  | 'genPartnerPersLiableOHG'
  | 'genPartnerOther'
  | 'genPartnerTrustee'
  | 'limPartner'
  | 'limPartnerOther'
  | 'limPartnerTrustee'
  | 'trusteeForLimPartner';

/** Partner or shareholder. Required for a partnership, voluntary for a
 * corporation, empty for a sole proprietor. */
export interface ReportOwner {
  /** Running number 1 to 9999. The same over the years; it links the partner
   * with the development of the capital accounts. */
  number: number;
  name: string;
  first_name: string;
  tax_number: string;
  personal_tax_id: string;
  economic_id: string;
  /** NPP: private assets, NPB: business assets, PG: partnership, KOER:
   * corporation. */
  legal_status: 'NPP' | 'NPB' | 'PG' | 'KOER';
  /** null for corporations. */
  group: OwnerGroup | null;
  /** Share, e.g. 1 of 2. null: not known. */
  share: { numerator: number; denominator: number } | null;
  special_balance_sheet: boolean;
  supplementary_balance_sheet: boolean;
}

/** Full name for messages; the report keeps first name and surname apart. */
export const ownerName = (o: Pick<ReportOwner, 'name' | 'first_name'>) =>
  `${o.first_name} ${o.name}`.trim();

/** One position without parts of its own. */
export interface ReportPosition {
  /** Without prefix, e.g. "bs.ass.currAss.cashEquiv.bank". */
  id: string;
  amount: number;
  /** Accounts behind the amount, debit positive. An entry without number is a
   * part that has no account, e.g. the result of the year. */
  accounts: AccountShare[];
}

export type CapitalMovement =
  | 'opening'
  | 'adjustment'
  | 'contribution'
  /** Withdrawals and taxes paid for the partner. Negative. */
  | 'withdrawal'
  /** Reserve of § 6b EStG transferred to or from another business. */
  | 'reserve_6b'
  | 'result_share'
  /** Between capital accounts, zero in total. */
  | 'transfer';

/** Capital of the owners. The positions of the balance sheet, the comparison
 * of the business assets and the development of the capital accounts (KKE)
 * follow from it, so none of them belongs into `positions`. */
export interface CapitalEntry {
  /** ReportOwner.number; null for a sole proprietor. */
  owner: number | null;
  /** FK fixed, VK variable, VVK losses carried forward, KK limited partner's
   * capital, reserve: the partner's part of the joint reserves, uncalled: part
   * of the contribution that was not called in (negative). null for a sole
   * proprietor. */
  account_kind: 'FK' | 'VK' | 'VVK' | 'KK' | 'reserve' | 'uncalled' | null;
  movement: CapitalMovement;
  /** An increase of the capital is positive. */
  amount: number;
  accounts: AccountShare[];
}

/** Anlagenspiegel (brutto) of one position. All amounts without sign. */
export interface ReportAssetRow {
  /** Position below bs.ass.fixAss. */
  id: string;
  cost_start: number;
  additions: number;
  disposals: number;
  transfers: number;
  depreciation_start: number;
  /** Planned depreciation of the year. */
  depreciation_year: number;
  /** Außerplanmäßig. */
  depreciation_extraordinary: number;
  /** Sonderabschreibung. */
  depreciation_special: number;
  depreciation_disposals: number;
  depreciation_transfers: number;
  write_ups: number;
}

/** Betriebsvermögensvergleich of a corporation. For other forms it follows
 * from the capital. */
export interface EquityComparison {
  /** Equity at the end of the previous year, in the first year the capital of
   * the opening balance sheet. null: not known. */
  opening: number | null;
  adjustments: number;
  contributions: number;
  /** Distributions, positive. */
  withdrawals: number;
}

/** Change of one position from the commercial to the tax balance sheet. The
 * effect on the equity is added by the generator (steuerlicher
 * Ausgleichsposten), and without a position of the income statement also the
 * effect on the result (Sammelposten für Gewinnänderungen). */
export interface ReportTransfer {
  id: string;
  /** Effect of this year. */
  current: number;
  /** Effect of earlier years; only for the balance sheet. */
  earlier: number;
}

export interface EBilanzReport {
  taxonomy: TaxonomyVersion;
  form_group: FormGroup;
  kind: StatementKind;
  revision: Revision;
  standard: AccountingStandard;
  /** The result was used, so the balance sheet shows the balance sheet profit
   * instead of result and carry-forward. Corporations only. */
  balance_profit: boolean;
  /** Total cost or cost of sales method. */
  income_format: 'GKV' | 'UKV';
  /** Date in the file, YYYY-MM-DD. */
  generated_on: string;
  period: ReportPeriod;
  company: ReportCompany;
  sender: ReportSender | null;
  owners: ReportOwner[];
  /** Balance sheet, income statement and use of the result: every position
   * that takes an amount itself. For a corporation this includes result and
   * deficit; for other forms the capital of the owners comes from `capital`. */
  positions: ReportPosition[];
  /** Only with standard "commercial". */
  previous_positions: Array<{ id: string; amount: number }>;
  capital: CapitalEntry[];
  asset_schedule: ReportAssetRow[];
  /** Corporations, except in an opening balance sheet. Otherwise null. */
  equity: EquityComparison | null;
  /** Additions and deductions outside the balance sheet, ids below "fpl." and
   * "fplgm.". Sole proprietors and partnerships only. */
  tax_adjustments: Array<{ id: string; amount: number }>;
  /** Only with standard "commercial". */
  transfers: ReportTransfer[];
}

export interface ReportIssue {
  /** error: the file must not be sent. warning: please check. */
  level: 'error' | 'warning';
  code: string;
  message: string;
  /** Positions the message is about. */
  positions?: string[];
}
