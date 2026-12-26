/** Property sets of the legal form catalogue. The catalogue is the only
 * source: code asks for a property, never for a single legal form. */

export const LEGAL_FORM_GROUPS = [
  { key: 'solo', label: 'Allein' },
  { key: 'partners', label: 'Mit Partnern' },
  { key: 'corporation', label: 'GmbH, UG, AG' },
  { key: 'association', label: 'Verein, Stiftung, Genossenschaft' },
  { key: 'other', label: 'Weitere' },
] as const;
export type LegalFormGroup = (typeof LEGAL_FORM_GROUPS)[number]['key'];

export const ACTIVITIES = [
  { key: 'commercial', label: 'Gewerbe' },
  { key: 'freelance', label: 'Freier Beruf' },
  { key: 'agriculture', label: 'Land- und Forstwirtschaft' },
  { key: 'asset_management', label: 'Eigenes Vermögen verwalten' },
  { key: 'nonprofit', label: 'Ideeller oder gemeinnütziger Zweck' },
  { key: 'public', label: 'Öffentliche Aufgabe' },
  { key: 'community', label: 'Gemeinschaft der Eigentümer' },
] as const;
export type Activity = (typeof ACTIVITIES)[number]['key'];

export type ProfitMethod = 'euer' | 'balance' | 'records';
export type RegisterType =
  'HRA' | 'HRB' | 'GnR' | 'PR' | 'GsR' | 'VR' | 'StiftR';
export type CapitalKind =
  | 'owner'
  | 'partners'
  | 'limited_partners'
  | 'share_capital'
  | 'share_capital_with_partners'
  | 'cooperative'
  | 'association'
  | 'foundation'
  | 'mutual'
  | 'community'
  | 'public';
export type ReserveKind = 'ug' | 'aktg' | 'statute' | 'none';
export type IncomeTaxKind = 'owner' | 'partners' | 'corporate' | 'none';
/** economic_only: only the economic business (§ 2 Abs. 3 GewStG). */
export type TradeTaxKind =
  'always' | 'if_commercial' | 'economic_only' | 'none';
export type PartnerRole =
  | 'owner'
  | 'general_partner'
  | 'limited_partner'
  | 'shareholder'
  | 'member'
  | 'unit_owner'
  | 'silent';

export interface ProfitMethodRule {
  activity: Activity;
  /** First entry is the recommendation. */
  allowed: ProfitMethod[];
  default: ProfitMethod;
  /** One sentence for the user, including the source. */
  reason: string;
  basis: string;
}

export interface ClosingRule {
  /** Months after the balance sheet date; null: no fixed statutory number. */
  preparation_months: number | null;
  preparation_months_small: number | null;
  adoption_months: number | null;
  adoption_months_small: number | null;
  /** null: no publication (exception PublG for very large companies). */
  publication_months: number | null;
  /** Size classes §§ 267, 267a HGB grant reliefs. */
  size_classes: boolean;
  basis: string;
}

export interface PartnerRoleRule {
  role: PartnerRole;
  label: string;
  label_plural: string;
  /** Statutory minimum number, 0 if the partner list is optional. */
  min: number;
  max: number | null;
}

export interface Organs {
  /** Who manages, e.g. Geschäftsführer. null: the owner alone. */
  management: string | null;
  management_plural: string | null;
  /** Heading for the partner list, e.g. Gesellschafter. */
  partners: string | null;
  supervisory_board: 'required' | 'possible' | 'none';
  /** Resolving body for closing and appropriation. */
  assembly: string | null;
}

export type LetterheadField =
  | 'name'
  | 'owner_name'
  | 'address'
  | 'legal_form'
  | 'registered_office'
  | 'register'
  | 'management'
  | 'management_chair'
  | 'supervisory_board_chair'
  | 'full_partner_details'
  | 'foreign_register';

export interface LetterheadRule {
  fields: LetterheadField[];
  basis: string;
}

export interface LegalForm {
  key: string;
  group: LegalFormGroup;
  label: string;
  /** Addition to the company name, e.g. "GmbH"; null if none is required. */
  suffix: string | null;
  /** Keys of the official Bavarian list of legal forms. */
  official_keys: string[];
  explanation: string;
  search: string[];
  register: RegisterType | null;
  /** Entry in the register is what creates or defines this form. */
  register_required: boolean;
  capital: CapitalKind;
  reserve: ReserveKind;
  income_tax: IncomeTaxKind;
  /** § 24 KStG, EUR. */
  corporate_tax_allowance: number;
  trade_tax: TradeTaxKind;
  /** § 11 Abs. 1 GewStG, EUR. */
  trade_tax_allowance: number;
  /** First entry is the default. */
  activities: Activity[];
  profit_methods: ProfitMethodRule[];
  closing: ClosingRule;
  /** § 264a HGB: no natural person with unlimited liability. */
  no_natural_full_partner: boolean;
  organs: Organs;
  /** Addition and organ while the company is wound up; null where the form
   * has no such state. */
  liquidation: {
    addition: string;
    organ: string;
    organ_plural: string;
  } | null;
  letterhead: LetterheadRule;
  /** EUR. */
  minimum_capital: number | null;
  /** EUR, exclusive (§ 5a Abs. 1 GmbHG). */
  capital_below: number | null;
  minimum_capital_basis: string | null;
  charitable_possible: boolean;
  /** Bodies without the fiction of § 8 Abs. 2 KStG: unless they are charitable,
   * every kind of income is taxed on its own and only the economic business
   * pays trade tax. null: everybody else and bodies that is not built for. */
  separate_income: SeparateIncome | null;
  /** Which official samples for donation receipts apply. Bodies and private
   * foundations also have to be charitable; null: no donation receipts. */
  donation_issuer: DonationIssuer | null;
  corporate_tax_option_possible: boolean;
  in_formation_possible: boolean;
  liquidation_possible: boolean;
  silent_partners_possible: boolean;
  partner_roles: PartnerRoleRule[];
  /** registered: free start month; agriculture: July to June;
   * calendar: always January to December. */
  fiscal_year: 'registered' | 'agriculture' | 'calendar';
  fiscal_year_basis: string;
  vat: boolean;
  /** Without VAT in the first place, but it can waive the exemption for
   * supplies to businesses: the legal basis of the waiver. */
  vat_option: string | null;
  /** Suggested VAT status; null: no answer fits most, so the setup asks. */
  vat_default: 'regular' | 'exempt' | null;
  /** Branch of a company with its seat abroad. */
  foreign: false | 'eu' | 'non_eu';
}

export interface SeparateIncome {
  /** Fees of real members are left out, § 8 Abs. 5 KStG. */
  members: boolean;
  /** An economic main purpose keeps the body subject to corporate tax. Without
   * registration it does not (BFH 23.09.2026, I R 27/23). */
  economic_purpose: boolean;
}

export type DonationIssuer =
  'body' | 'foundation' | 'public' | 'public_foundation' | 'party';

/** Common view of a stored profile; dates are ISO strings. */
export interface ProfileFacts {
  valid_from: string;
  legal_form: string;
  activity: Activity;
  profit_method: ProfitMethod;
  founded_on: string | null;
  fiscal_year_start_month: number;
}
