import { narrowest } from './skr04';

/** What an expense account means for corporate and trade tax. The name of the
 * account in the SKR04 (edition 2026) decides, never the supplier. */
export const TAX_ACCOUNTS_VERSION = 'skr04-2026-tax-v1';

export type TaxRole =
  /** § 10 Nr. 2 KStG */
  | 'corporate_tax'
  | 'corporate_tax_previous'
  | 'solidarity'
  | 'solidarity_previous'
  | 'capital_yields_tax'
  | 'capital_yields_solidarity'
  /** § 4 Abs. 5b EStG */
  | 'trade_tax'
  | 'trade_tax_previous'
  /** Needs a decision: credit or deduction. */
  | 'foreign_tax'
  /** Surcharges and interest on taxes that are not deductible. */
  | 'tax_penalty'
  /** § 4 Abs. 5 EStG, § 10 Nr. 3 KStG */
  | 'limited'
  /** § 10 Nr. 4 KStG, account holds only the half that is not deductible. */
  | 'supervisory_board'
  /** § 9 Abs. 1 Nr. 2 KStG */
  | 'donation'
  | 'donation_not_deductible'
  /** § 8b KStG */
  | 'participation';

type RoleRule = [number, number, TaxRole];

const ROLES: RoleRule[] = [
  [7600, 7600, 'corporate_tax'],
  [7603, 7604, 'corporate_tax_previous'],
  [7607, 7607, 'solidarity_previous'],
  [7608, 7608, 'solidarity'],
  [7609, 7609, 'solidarity_previous'],
  [7610, 7610, 'trade_tax'],
  [7630, 7630, 'capital_yields_tax'],
  [7633, 7633, 'capital_yields_solidarity'],
  [7638, 7639, 'foreign_tax'],
  [7640, 7644, 'trade_tax_previous'],
  [6437, 6437, 'tax_penalty'],
  [7302, 7302, 'tax_penalty'],
  [7304, 7304, 'tax_penalty'],
  [7306, 7306, 'tax_penalty'],
  [7308, 7308, 'tax_penalty'],
  [6620, 6622, 'limited'],
  [6642, 6642, 'limited'],
  [6644, 6645, 'limited'],
  [6672, 6672, 'limited'],
  [6689, 6689, 'limited'],
  [6968, 6968, 'limited'],
  [6875, 6875, 'supervisory_board'],
  [6390, 6390, 'donation_not_deductible'],
  [6394, 6394, 'donation_not_deductible'],
  [6391, 6393, 'donation'],
  [6395, 6398, 'donation'],
  [6856, 6857, 'participation'],
  [6892, 6892, 'participation'],
  [6898, 6898, 'participation'],
  [6903, 6903, 'participation'],
  [6906, 6906, 'participation'],
  [7000, 7019, 'participation'],
  [7103, 7104, 'participation'],
  [7200, 7259, 'participation'],
  [7350, 7351, 'participation'],
];

export const taxRole = (number: string): TaxRole | undefined =>
  narrowest(ROLES, number)?.[2];

/** § 8 Nr. 1 GewStG, letters a to f. Amounts are added back in full first. */
export type TradeAddBack =
  | 'interest'
  | 'annuity'
  | 'silent_partner'
  | 'movable_rent'
  | 'immovable_rent'
  | 'licence';

type AddBackRule = [number, number, TradeAddBack];

const ADD_BACKS: AddBackRule[] = [
  [7300, 7300, 'interest'],
  [7305, 7305, 'interest'],
  [7309, 7349, 'interest'],
  [7355, 7355, 'interest'],
  [7327, 7327, 'annuity'],
  [7399, 7399, 'silent_partner'],
  [6498, 6498, 'movable_rent'],
  [6560, 6560, 'movable_rent'],
  [6833, 6833, 'movable_rent'],
  [6835, 6836, 'movable_rent'],
  [6838, 6838, 'movable_rent'],
  [6840, 6840, 'movable_rent'],
  [6310, 6310, 'immovable_rent'],
  [6313, 6313, 'immovable_rent'],
  [6315, 6317, 'immovable_rent'],
  [6837, 6837, 'licence'],
];

export const tradeAddBack = (number: string): TradeAddBack | undefined =>
  narrowest(ADD_BACKS, number)?.[2];

/** Business entertainment: 6640 holds the deductible share, 6644 the rest. */
export const ENTERTAINMENT = { deductible: '6640', rest: '6644' } as const;

/** 6845 is "Werkzeuge und Kleingeräte" in the SKR04, but this system delivers
 * it with a name for expenses that are not deductible. The booking decides. */
export const AMBIGUOUS_TAX_ACCOUNTS: ReadonlyMap<string, string> = new Map([
  [
    '6845',
    'Konto 6845 heißt im SKR04 „Werkzeuge und Kleingeräte“, hier „Nicht abzugsfähige Betriebsausgaben“. Bitte festlegen, was gebucht ist.',
  ],
]);
