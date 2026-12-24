import type {
  Activity,
  CapitalKind,
  IncomeTaxKind,
  LegalForm,
  Organs,
  ProfitMethod,
  ReserveKind,
} from '../legal-forms/types';
import { taxProperties } from '../legal-forms/profile';

/** What a guided closing asks about a company. Built once from the catalogue
 * and the profile; work list, questions, documents and packages only look at
 * these properties and never at a single legal form. */
export interface ClosingTraits {
  capital: CapitalKind;
  reserve: ReserveKind;
  profit_method: ProfitMethod;
  activity: Activity;
  /** Who pays the tax on the profit, with the option of § 1a KStG applied. */
  income_tax: IncomeTaxKind;
  trade_tax: 'yes' | 'economic_only' | 'no';
  corporate_tax_option: boolean;
  charitable: boolean;
  in_liquidation: boolean;
  /** § 264a HGB: nobody is liable in person without limit. */
  no_natural_full_partner: boolean;
  /** §§ 264 ff., 336 HGB: size classes, notes and reliefs. */
  size_classes: boolean;
  /** § 325 HGB. */
  publication: boolean;
  foreign: LegalForm['foreign'];
  supervisory_board: Organs['supervisory_board'];
  /** Law behind the preparation, for the user. */
  closing_basis: string;
}

export function closingTraits(
  profile: {
    legal_form: string;
    activity: Activity;
    profit_method: string;
    charitable: boolean;
    in_liquidation: boolean;
    corporate_tax_option: boolean;
  },
  form: LegalForm,
): ClosingTraits {
  const tax = taxProperties(profile)!;
  return {
    capital: form.capital,
    reserve: form.reserve,
    profit_method: profile.profit_method as ProfitMethod,
    activity: profile.activity,
    income_tax: tax.income_tax,
    trade_tax: tax.trade_tax,
    corporate_tax_option: profile.corporate_tax_option,
    charitable: profile.charitable,
    in_liquidation: profile.in_liquidation,
    no_natural_full_partner: form.no_natural_full_partner,
    size_classes: form.closing.size_classes,
    publication: form.closing.publication_months !== null,
    foreign: form.foreign,
    supervisory_board: form.organs.supervisory_board,
    closing_basis: form.closing.basis,
  };
}

/** Versions frozen before the traits existed: only GmbH and UG had them. */
export const firstTraits = (quarterReserve: boolean): ClosingTraits => ({
  capital: 'share_capital',
  reserve: quarterReserve ? 'ug' : 'none',
  profit_method: 'balance',
  activity: 'commercial',
  income_tax: 'corporate',
  trade_tax: 'yes',
  corporate_tax_option: false,
  charitable: false,
  in_liquidation: false,
  no_natural_full_partner: false,
  size_classes: true,
  publication: true,
  foreign: false,
  supervisory_board: 'possible',
  closing_basis: '§ 264 Abs. 1, §§ 325, 326 HGB, § 42a Abs. 2 GmbHG',
});

/** The closings the first version covered. Their frozen figures carry no
 * traits, so nothing about them may change. */
export const isFirstKind = (t: ClosingTraits): boolean =>
  t.capital === 'share_capital' &&
  (t.reserve === 'ug' || t.reserve === 'none') &&
  t.income_tax === 'corporate' &&
  t.trade_tax === 'yes' &&
  !t.corporate_tax_option &&
  !t.charitable &&
  !t.in_liquidation &&
  !t.foreign;

/** Owned by people directly: private accounts, no tax of the company on its
 * profit unless it opted for corporate tax. */
export const isDirect = (t: ClosingTraits): boolean =>
  ['owner', 'partners', 'limited_partners'].includes(t.capital);
export const hasPartners = (t: ClosingTraits): boolean =>
  t.capital === 'partners' || t.capital === 'limited_partners';
export const isCorporateTaxed = (
  t: Pick<ClosingTraits, 'income_tax'>,
): boolean => t.income_tax === 'corporate';
export const hasShares = (t: Pick<ClosingTraits, 'capital'>): boolean =>
  t.capital === 'share_capital' || t.capital === 'share_capital_with_partners';
/** Corporations with members or owners who can receive something. */
export const hasOwners = (t: ClosingTraits): boolean =>
  hasShares(t) || t.capital === 'cooperative';
export const paysTradeTax = (t: ClosingTraits): boolean => t.trade_tax !== 'no';
/** Merchants, § 238 HGB. Others draw up a balance sheet for the tax. */
export const underCommercialLaw = (t: ClosingTraits): boolean =>
  t.closing_basis !== '';

/** A body decides on the accounts. A branch follows its head office. */
export const isAdopted = (t: ClosingTraits, assembly: string | null): boolean =>
  assembly !== null && !t.foreign;

/** Name of the capital that must equal the profile; null: none is fixed. */
export function capitalName(t: ClosingTraits): string | null {
  if (t.foreign || !hasShares(t)) return null;
  return t.reserve === 'aktg' ? 'Grundkapital' : 'Stammkapital';
}
