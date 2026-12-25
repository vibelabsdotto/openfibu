import type {
  Activity,
  ClosingRule,
  LegalForm,
  LetterheadRule,
  Organs,
  PartnerRoleRule,
  ProfitMethodRule,
} from './types';

// Statutory sources are named next to each property. Official keys: list of
// legal forms of the Bavarian tax administration (GewAn), 2026.

const rule = (
  activity: Activity,
  allowed: ProfitMethodRule['allowed'],
  reason: string,
  basis: string,
): ProfitMethodRule => ({
  activity,
  allowed,
  default: allowed[0],
  reason,
  basis,
});

const CLOSING_NONE: ClosingRule = {
  preparation_months: null,
  preparation_months_small: null,
  adoption_months: null,
  adoption_months_small: null,
  publication_months: null,
  size_classes: false,
  basis: '',
};
/** Merchants without the additional rules for corporations. */
const CLOSING_MERCHANT: ClosingRule = {
  ...CLOSING_NONE,
  basis: '§ 243 Abs. 3 HGB, § 9 PublG',
};
const CLOSING_GMBH: ClosingRule = {
  preparation_months: 3,
  preparation_months_small: 6,
  adoption_months: 8,
  adoption_months_small: 11,
  publication_months: 12,
  size_classes: true,
  basis: '§ 264 Abs. 1, §§ 325, 326 HGB, § 42a Abs. 2 GmbHG',
};
const CLOSING_AG: ClosingRule = {
  ...CLOSING_GMBH,
  adoption_months: 8,
  adoption_months_small: 8,
  basis: '§ 264 Abs. 1, §§ 325, 326 HGB, § 175 Abs. 1 AktG',
};
/** Partnerships without a natural person who is fully liable. */
const CLOSING_264A: ClosingRule = {
  ...CLOSING_GMBH,
  adoption_months: null,
  adoption_months_small: null,
  basis: '§§ 264a, 264 Abs. 1, §§ 325, 326 HGB',
};
const CLOSING_COOPERATIVE: ClosingRule = {
  preparation_months: 5,
  preparation_months_small: 5,
  adoption_months: 6,
  adoption_months_small: 6,
  publication_months: 12,
  size_classes: true,
  basis: '§§ 336, 339 HGB, § 48 Abs. 1 GenG',
};

const organs = (
  management: string | null,
  management_plural: string | null,
  partners: string | null,
  assembly: string | null,
  supervisory_board: Organs['supervisory_board'] = 'none',
): Organs => ({
  management,
  management_plural,
  partners,
  assembly,
  supervisory_board,
});

const role = (
  r: PartnerRoleRule['role'],
  label: string,
  label_plural: string,
  min: number,
  max: number | null = null,
): PartnerRoleRule => ({ role: r, label, label_plural, min, max });

const SILENT = role('silent', 'Stiller Beteiligter', 'Stille Beteiligte', 0);
const OWNER = role('owner', 'Inhaber', 'Inhaber', 1, 1);
const SHAREHOLDER = role('shareholder', 'Gesellschafter', 'Gesellschafter', 1);
const STOCKHOLDER = role('shareholder', 'Aktionär', 'Aktionäre', 0);

// § 71 Abs. 5 GmbHG, § 148 Abs. 3 HGB; § 268 Abs. 4 AktG
const LIQUIDATION = {
  addition: 'in Liquidation',
  organ: 'Liquidator',
  organ_plural: 'Liquidatoren',
};
const WINDING_UP = {
  addition: 'in Abwicklung',
  organ: 'Abwickler',
  organ_plural: 'Abwickler',
};

const BASE = {
  suffix: null,
  official_keys: [],
  search: [],
  register: null,
  register_required: false,
  reserve: 'none',
  corporate_tax_allowance: 0,
  trade_tax_allowance: 0,
  no_natural_full_partner: false,
  minimum_capital: null,
  capital_below: null,
  minimum_capital_basis: null,
  charitable_possible: false,
  separate_income: null,
  donation_issuer: null,
  corporate_tax_option_possible: false,
  in_formation_possible: false,
  liquidation_possible: false,
  liquidation: null,
  silent_partners_possible: false,
  vat: true,
  vat_option: null,
  vat_default: 'regular',
  foreign: false,
} satisfies Partial<LegalForm>;

const CALENDAR = {
  fiscal_year: 'calendar',
  fiscal_year_basis: '§ 4a Abs. 1 Nr. 3 EStG',
} satisfies Partial<LegalForm>;
const REGISTERED_YEAR = {
  fiscal_year: 'registered',
  fiscal_year_basis: '§ 4a Abs. 1 Nr. 2 EStG',
} satisfies Partial<LegalForm>;

// Letterheads -------------------------------------------------------------
const LETTER_INVOICE: LetterheadRule = {
  fields: ['owner_name', 'address'],
  basis: '§ 14 Abs. 4 Nr. 1 UStG',
};
const LETTER_NAME: LetterheadRule = {
  fields: ['name', 'address'],
  basis: '§ 14 Abs. 4 Nr. 1 UStG',
};
const LETTER_PARTNERSHIP: LetterheadRule = {
  fields: ['name', 'legal_form', 'registered_office', 'register'],
  basis: '§§ 125, 177a HGB',
};
const LETTER_264A: LetterheadRule = {
  fields: [...LETTER_PARTNERSHIP.fields, 'full_partner_details'],
  basis: '§§ 125 Abs. 1, 177a HGB',
};
const LETTER_GMBH: LetterheadRule = {
  fields: [
    'name',
    'legal_form',
    'registered_office',
    'register',
    'management',
    'supervisory_board_chair',
  ],
  basis: '§ 35a Abs. 1 GmbHG',
};
const LETTER_AG: LetterheadRule = {
  fields: [
    'name',
    'legal_form',
    'registered_office',
    'register',
    'management',
    'management_chair',
    'supervisory_board_chair',
  ],
  basis: '§ 80 Abs. 1 AktG',
};
const LETTER_EG: LetterheadRule = {
  fields: [
    'name',
    'legal_form',
    'registered_office',
    'register',
    'management',
    'supervisory_board_chair',
  ],
  basis: '§ 25a GenG',
};

// Profit methods ----------------------------------------------------------
const EUER_COMMERCIAL = rule(
  'commercial',
  ['euer', 'balance'],
  'Einnahmen und Ausgaben reichen, bis das Finanzamt zur Bilanz auffordert (über 800.000 € Umsatz oder 80.000 € Gewinn).',
  '§ 4 Abs. 3 EStG, § 141 AO',
);
const EUER_FREELANCE = rule(
  'freelance',
  ['euer', 'balance'],
  'Freie Berufe dürfen unabhängig von Umsatz und Gewinn bei Einnahmen und Ausgaben bleiben.',
  '§ 4 Abs. 3 EStG, § 141 AO',
);
const EUER_AGRICULTURE = rule(
  'agriculture',
  ['euer', 'balance'],
  'Einnahmen und Ausgaben reichen, bis das Finanzamt zur Bilanz auffordert (über 800.000 € Umsatz oder 80.000 € Gewinn).',
  '§ 4 Abs. 3 EStG, § 141 AO',
);
const EUER_ASSETS = rule(
  'asset_management',
  ['euer', 'balance'],
  'Ohne Gewerbe genügt eine Übersicht der Einnahmen und Ausgaben.',
  '§ 4 Abs. 3 EStG',
);
const balance = (activity: Activity, reason: string, basis: string) =>
  rule(activity, ['balance'], reason, basis);
const BALANCE_PARTNERSHIP = (
  ['commercial', 'asset_management', 'freelance', 'agriculture'] as const
).map((a) =>
  balance(
    a,
    'Handelsgesellschaften müssen immer eine Bilanz aufstellen.',
    '§§ 238, 242, 6 Abs. 1 HGB',
  ),
);
const BALANCE_CORPORATION = (
  ['commercial', 'asset_management', 'nonprofit'] as const
).map((a) =>
  balance(
    a,
    'Kapitalgesellschaften müssen immer eine Bilanz aufstellen.',
    '§§ 238, 242, 264 HGB',
  ),
);
const RECORDS_NONPROFIT = (
  ['nonprofit', 'commercial', 'asset_management'] as const
).map((a) =>
  rule(
    a,
    ['euer', 'records', 'balance'],
    'Eine geordnete Übersicht der Einnahmen und Ausgaben genügt, solange kein kaufmännischer Betrieb besteht.',
    '§ 27 Abs. 3, § 259 BGB, § 63 Abs. 3 AO',
  ),
);

// Base types --------------------------------------------------------------
const SOLE = {
  ...BASE,
  ...CALENDAR,
  group: 'solo',
  capital: 'owner',
  income_tax: 'owner',
  trade_tax: 'if_commercial',
  // § 11 Abs. 1 Nr. 1 GewStG
  trade_tax_allowance: 24_500,
  closing: CLOSING_NONE,
  organs: organs(null, null, 'Inhaber', null),
  letterhead: LETTER_INVOICE,
  partner_roles: [OWNER],
} satisfies Partial<LegalForm>;

const PARTNERSHIP = {
  ...BASE,
  ...CALENDAR,
  group: 'partners',
  capital: 'partners',
  income_tax: 'partners',
  trade_tax: 'if_commercial',
  trade_tax_allowance: 24_500,
  closing: CLOSING_NONE,
  organs: organs(
    'Geschäftsführender Gesellschafter',
    'Geschäftsführende Gesellschafter',
    'Gesellschafter',
    'Gesellschafterversammlung',
  ),
  liquidation_possible: true,
  liquidation: LIQUIDATION,
  partner_roles: [
    role('general_partner', 'Gesellschafter', 'Gesellschafter', 2),
  ],
} satisfies Partial<LegalForm>;

const TRADING_PARTNERSHIP = {
  ...PARTNERSHIP,
  ...REGISTERED_YEAR,
  register: 'HRA',
  register_required: true,
  activities: [
    'commercial',
    'asset_management',
    'agriculture',
    'freelance',
  ] as Activity[],
  profit_methods: BALANCE_PARTNERSHIP,
  closing: CLOSING_MERCHANT,
  letterhead: LETTER_PARTNERSHIP,
  // § 1a KStG
  corporate_tax_option_possible: true,
  silent_partners_possible: true,
} satisfies Partial<LegalForm>;

const KG = {
  ...TRADING_PARTNERSHIP,
  capital: 'limited_partners',
  organs: organs(
    'Persönlich haftender Gesellschafter (Komplementär)',
    'Persönlich haftende Gesellschafter (Komplementäre)',
    'Gesellschafter',
    'Gesellschafterversammlung',
  ),
  partner_roles: [
    role('general_partner', 'Komplementär', 'Komplementäre', 1),
    role('limited_partner', 'Kommanditist', 'Kommanditisten', 1),
  ],
} satisfies Partial<LegalForm>;

const CORPORATION = {
  ...BASE,
  ...REGISTERED_YEAR,
  fiscal_year_basis: '§ 7 Abs. 4 KStG',
  group: 'corporation',
  register: 'HRB',
  register_required: true,
  capital: 'share_capital',
  income_tax: 'corporate',
  // § 2 Abs. 2 GewStG: always a trade.
  trade_tax: 'always',
  activities: ['commercial', 'asset_management', 'nonprofit'] as Activity[],
  profit_methods: BALANCE_CORPORATION,
  closing: CLOSING_GMBH,
  letterhead: LETTER_GMBH,
  charitable_possible: true,
  donation_issuer: 'body',
  in_formation_possible: true,
  liquidation_possible: true,
  liquidation: LIQUIDATION,
  silent_partners_possible: true,
  organs: organs(
    'Geschäftsführer',
    'Geschäftsführer',
    'Gesellschafter',
    'Gesellschafterversammlung',
    'possible',
  ),
  partner_roles: [SHAREHOLDER],
} satisfies Partial<LegalForm>;

const STOCK_CORPORATION = {
  ...CORPORATION,
  reserve: 'aktg',
  closing: CLOSING_AG,
  letterhead: LETTER_AG,
  liquidation: WINDING_UP,
  organs: organs(
    'Vorstand',
    'Vorstand',
    'Aktionäre',
    'Hauptversammlung',
    'required',
  ),
  partner_roles: [STOCKHOLDER],
} satisfies Partial<LegalForm>;

const KGAA = {
  ...STOCK_CORPORATION,
  capital: 'share_capital_with_partners',
  // § 278 Abs. 3 with § 7 AktG
  minimum_capital: 50_000,
  minimum_capital_basis: '§ 278 Abs. 3, § 7 AktG',
  organs: organs(
    'Persönlich haftender Gesellschafter',
    'Persönlich haftende Gesellschafter',
    'Beteiligte',
    'Hauptversammlung',
    'required',
  ),
  partner_roles: [
    role(
      'general_partner',
      'Persönlich haftender Gesellschafter',
      'Persönlich haftende Gesellschafter',
      1,
    ),
    role('shareholder', 'Kommanditaktionär', 'Kommanditaktionäre', 0),
  ],
} satisfies Partial<LegalForm>;

const NONPROFIT_BODY = {
  ...BASE,
  ...CALENDAR,
  fiscal_year_basis: '§ 7 Abs. 3 KStG',
  group: 'association',
  capital: 'association',
  income_tax: 'corporate',
  corporate_tax_allowance: 5_000,
  // § 2 Abs. 3, § 11 Abs. 1 Nr. 2 GewStG
  trade_tax: 'economic_only',
  trade_tax_allowance: 5_000,
  activities: ['nonprofit', 'commercial', 'asset_management'] as Activity[],
  profit_methods: RECORDS_NONPROFIT,
  closing: CLOSING_NONE,
  letterhead: LETTER_NAME,
  charitable_possible: true,
  separate_income: { members: true, economic_purpose: true },
  donation_issuer: 'body',
  liquidation_possible: true,
  liquidation: LIQUIDATION,
  organs: organs('Vorstand', 'Vorstand', 'Mitglieder', 'Mitgliederversammlung'),
  partner_roles: [role('member', 'Mitglied', 'Mitglieder', 0)],
  // Fees and donations are no sales; only the body itself knows its sales.
  vat_default: null,
} satisfies Partial<LegalForm>;

const COOPERATIVE = {
  ...BASE,
  ...REGISTERED_YEAR,
  fiscal_year_basis: '§ 7 Abs. 4 KStG',
  group: 'association',
  register: 'GnR',
  register_required: true,
  capital: 'cooperative',
  // § 7 Nr. 2 GenG: rate and minimum come from the articles.
  reserve: 'statute',
  income_tax: 'corporate',
  trade_tax: 'always',
  activities: ['commercial', 'nonprofit'] as Activity[],
  profit_methods: (['commercial', 'nonprofit'] as const).map((a) =>
    balance(
      a,
      'Genossenschaften müssen immer eine Bilanz aufstellen.',
      '§ 336 HGB',
    ),
  ),
  closing: CLOSING_COOPERATIVE,
  letterhead: LETTER_EG,
  charitable_possible: true,
  donation_issuer: 'body',
  in_formation_possible: true,
  liquidation_possible: true,
  liquidation: LIQUIDATION,
  silent_partners_possible: true,
  organs: organs(
    'Vorstand',
    'Vorstand',
    'Mitglieder',
    'Generalversammlung',
    'possible',
  ),
  partner_roles: [role('member', 'Mitglied', 'Mitglieder', 3)],
} satisfies Partial<LegalForm>;

const PUBLIC_BODY = {
  ...BASE,
  ...CALENDAR,
  fiscal_year_basis: '§ 7 Abs. 3 KStG',
  group: 'other',
  capital: 'public',
  income_tax: 'corporate',
  corporate_tax_allowance: 5_000,
  trade_tax: 'if_commercial',
  // § 11 Abs. 1 Nr. 2 GewStG
  trade_tax_allowance: 5_000,
  activities: ['commercial', 'public'] as Activity[],
  profit_methods: (['commercial', 'public'] as const).map((a) =>
    rule(
      a,
      ['euer', 'balance'],
      'Einnahmen und Ausgaben reichen, solange keine Pflicht zur Bilanz besteht.',
      '§ 4 Abs. 3 EStG, § 141 AO',
    ),
  ),
  closing: CLOSING_NONE,
  letterhead: LETTER_NAME,
  charitable_possible: true,
  donation_issuer: 'public',
  organs: organs('Leitung', 'Leitung', null, null),
  partner_roles: [],
} satisfies Partial<LegalForm>;

/** "<general partner> & Co. KG" and "& Co. OHG" (§ 19 Abs. 2 HGB). */
function mixed(
  base: 'KG' | 'OHG' | 'KGaA',
  full: string,
  key: string,
  official: string,
): LegalForm {
  const suffix = `${full} & Co. ${base}`;
  const fullName = full.replace(' (haftungsbeschränkt)', '');
  const shared = {
    key,
    label: `${fullName} & Co. ${base}`,
    suffix,
    official_keys: [official],
    search: [
      `${fullName} & Co`,
      `${fullName} und Co ${base}`,
      `${fullName}CoKG`,
    ],
  };
  if (base === 'KGaA')
    return {
      ...KGAA,
      ...shared,
      explanation: `Kommanditgesellschaft auf Aktien, bei der eine ${fullName} voll haftet.`,
      no_natural_full_partner: true,
      letterhead: {
        fields: [...LETTER_AG.fields, 'full_partner_details'],
        basis: '§ 80 Abs. 1, § 278 Abs. 3 AktG',
      },
    };
  return {
    ...(base === 'KG' ? KG : TRADING_PARTNERSHIP),
    ...shared,
    explanation:
      base === 'KG'
        ? `Kommanditgesellschaft, bei der statt eines Menschen eine ${fullName} voll haftet.`
        : `Offene Handelsgesellschaft, in der nur Gesellschaften wie eine ${fullName} voll haften.`,
    closing: CLOSING_264A,
    no_natural_full_partner: true,
    // § 15 Abs. 3 Nr. 2 EStG: with only corporations liable every activity is
    // a trade. A cooperative or a foundation is no corporation in this sense.
    ...(['eG', 'Stiftung'].includes(full)
      ? {}
      : { trade_tax: 'always' as const }),
    letterhead: LETTER_264A,
  };
}

const FOREIGN_BASIS = '§§ 13d, 13e HGB';
const foreignForms = (['eu', 'non_eu'] as const).flatMap(
  (region): LegalForm[] => {
    const where = region === 'eu' ? 'EU' : 'Nicht-EU';
    const key = (part: string) => `foreign_${part}_${region}`;
    const pick = (eu: string, other: string) => [region === 'eu' ? eu : other];
    const search = ['Zweigniederlassung', 'Ausland', 'ausländisch', 'Limited'];
    return [
      {
        ...SOLE,
        group: 'other',
        key: key('sole'),
        label: `Zweigniederlassung, Einzelunternehmen (${where})`,
        official_keys: pick('491000', '492000'),
        explanation: `Deutsche Niederlassung eines Einzelunternehmens mit Sitz ${region === 'eu' ? 'in einem anderen EU-Land' : 'außerhalb der EU'}.`,
        search,
        activities: ['commercial', 'freelance', 'agriculture'],
        profit_methods: [EUER_COMMERCIAL, EUER_FREELANCE, EUER_AGRICULTURE],
        foreign: region,
      },
      {
        ...PARTNERSHIP,
        group: 'other',
        key: key('partnership'),
        label: `Zweigniederlassung, Personengesellschaft (${where})`,
        official_keys: pick('191000', '192000'),
        explanation: `Deutsche Niederlassung einer Personengesellschaft mit Sitz ${region === 'eu' ? 'in einem anderen EU-Land' : 'außerhalb der EU'}.`,
        search,
        register: 'HRA',
        activities: ['commercial', 'freelance', 'agriculture'],
        profit_methods: (
          ['commercial', 'freelance', 'agriculture'] as const
        ).map((a) =>
          rule(
            a,
            ['balance', 'euer'],
            'Wer im Ausland Bücher führen muss, führt sie auch für die deutsche Niederlassung.',
            '§§ 140, 141 AO',
          ),
        ),
        letterhead: {
          fields: ['name', 'legal_form', 'registered_office', 'register'],
          basis: '§ 13d HGB, § 125 HGB',
        },
        foreign: region,
      },
      {
        ...CORPORATION,
        group: 'other',
        key: key('corporation'),
        label: `Zweigniederlassung, Kapitalgesellschaft (${where})`,
        official_keys: pick('294000', '295000'),
        explanation: `Deutsche Niederlassung einer Kapitalgesellschaft wie einer Limited mit Sitz ${region === 'eu' ? 'in einem anderen EU-Land' : 'außerhalb der EU'}.`,
        search: [...search, 'Ltd', 'Inc', 'B.V.', 'S.à r.l.'],
        profit_methods: (['commercial', 'asset_management'] as const).map((a) =>
          rule(
            a,
            ['balance', 'euer'],
            'Wer im Ausland Bücher führen muss, führt sie auch für die deutsche Niederlassung.',
            '§§ 140, 141 AO',
          ),
        ),
        activities: ['commercial', 'asset_management'],
        closing: { ...CLOSING_NONE, basis: FOREIGN_BASIS },
        letterhead: {
          fields: [...LETTER_GMBH.fields, 'foreign_register'],
          basis: '§ 35a Abs. 4 GmbHG, § 80 Abs. 4 AktG',
        },
        charitable_possible: region === 'eu',
        in_formation_possible: false,
        partner_roles: [
          role('shareholder', 'Gesellschafter', 'Gesellschafter', 0),
        ],
        foreign: region,
      },
    ];
  },
);

const FORMS: LegalForm[] = [
  // Allein ----------------------------------------------------------------
  {
    ...SOLE,
    key: 'sole_trader',
    label: 'Einzelunternehmen',
    official_keys: ['412000'],
    explanation:
      'Du führst dein Gewerbe allein und stehst nicht im Handelsregister.',
    search: [
      'Kleingewerbe',
      'Gewerbe',
      'Selbstständig',
      'Solo',
      'Nebengewerbe',
    ],
    activities: ['commercial'],
    profit_methods: [EUER_COMMERCIAL],
    silent_partners_possible: true,
  },
  {
    ...SOLE,
    key: 'freelancer',
    label: 'Freiberufler',
    explanation:
      'Du übst einen freien Beruf aus, zum Beispiel Beratung, Gestaltung, Medizin oder Text.',
    search: [
      'Freier Beruf',
      'Freelancer',
      'Künstler',
      'Arzt',
      'Anwalt',
      'Journalist',
      'Ingenieur',
    ],
    activities: ['freelance'],
    trade_tax: 'none',
    trade_tax_allowance: 0,
    profit_methods: [EUER_FREELANCE],
  },
  {
    ...SOLE,
    ...REGISTERED_YEAR,
    key: 'registered_merchant',
    label: 'Eingetragener Kaufmann, eingetragene Kauffrau (e. K.)',
    suffix: 'e. K.',
    official_keys: ['411000'],
    explanation: 'Du führst dein Gewerbe allein und stehst im Handelsregister.',
    search: ['eK', 'e.K.', 'e.Kfm.', 'e.Kfr.', 'Kaufmann', 'Kauffrau'],
    register: 'HRA',
    register_required: true,
    activities: ['commercial'],
    profit_methods: [
      rule(
        'commercial',
        ['balance', 'euer'],
        'Eine Bilanz ist Pflicht. Bis 800.000 € Umsatz und 80.000 € Gewinn in zwei Jahren hintereinander reichen Einnahmen und Ausgaben.',
        '§§ 238, 241a HGB',
      ),
    ],
    closing: CLOSING_MERCHANT,
    letterhead: {
      fields: ['name', 'legal_form', 'registered_office', 'register'],
      basis: '§ 37a HGB',
    },
    silent_partners_possible: true,
  },
  {
    ...SOLE,
    key: 'farmer',
    label: 'Land- und Forstwirt',
    explanation:
      'Du führst allein einen Hof, Garten-, Weinbau- oder Forstbetrieb.',
    search: [
      'Landwirt',
      'Landwirtschaft',
      'Bauernhof',
      'Forst',
      'Winzer',
      'Gärtner',
    ],
    activities: ['agriculture'],
    trade_tax: 'none',
    trade_tax_allowance: 0,
    profit_methods: [EUER_AGRICULTURE],
    fiscal_year: 'agriculture',
    fiscal_year_basis: '§ 4a Abs. 1 Nr. 1 EStG',
  },

  // Mit Partnern ----------------------------------------------------------
  {
    ...PARTNERSHIP,
    key: 'gbr',
    label: 'GbR',
    suffix: 'GbR',
    official_keys: ['121000'],
    explanation:
      'Mindestens zwei Personen arbeiten zusammen, ohne Eintrag im Register.',
    search: [
      'Gesellschaft bürgerlichen Rechts',
      'BGB-Gesellschaft',
      'Praxisgemeinschaft',
    ],
    activities: ['commercial', 'freelance', 'asset_management', 'agriculture'],
    profit_methods: [
      EUER_COMMERCIAL,
      EUER_FREELANCE,
      EUER_ASSETS,
      EUER_AGRICULTURE,
    ],
    letterhead: LETTER_NAME,
  },
  {
    ...PARTNERSHIP,
    key: 'egbr',
    label: 'eGbR',
    suffix: 'eGbR',
    official_keys: ['123000'],
    explanation: 'Eine GbR, die im Gesellschaftsregister steht.',
    search: [
      'eingetragene Gesellschaft bürgerlichen Rechts',
      'eingetragene GbR',
    ],
    register: 'GsR',
    register_required: true,
    activities: ['commercial', 'freelance', 'asset_management', 'agriculture'],
    profit_methods: [
      EUER_COMMERCIAL,
      EUER_FREELANCE,
      EUER_ASSETS,
      EUER_AGRICULTURE,
    ],
    letterhead: {
      fields: [
        'name',
        'legal_form',
        'address',
        'registered_office',
        'register',
      ],
      basis: '§ 707a Abs. 2 BGB, § 14 Abs. 4 Nr. 1 UStG',
    },
    corporate_tax_option_possible: true,
  },
  {
    ...TRADING_PARTNERSHIP,
    key: 'ohg',
    label: 'OHG',
    suffix: 'OHG',
    official_keys: ['111100'],
    explanation:
      'Mindestens zwei Personen führen ein Handelsgewerbe und haften alle voll.',
    search: ['Offene Handelsgesellschaft'],
  },
  {
    ...KG,
    key: 'kg',
    label: 'KG',
    suffix: 'KG',
    official_keys: ['112100'],
    explanation:
      'Mindestens eine Person haftet voll, die übrigen nur mit ihrer Einlage.',
    search: ['Kommanditgesellschaft', 'Komplementär', 'Kommanditist'],
  },
  mixed('KG', 'GmbH', 'gmbh_co_kg', '112211'),
  mixed('KG', 'UG (haftungsbeschränkt)', 'ug_co_kg', '112212'),
  mixed('KG', 'AG', 'ag_co_kg', '112221'),
  mixed('KG', 'SE', 'se_co_kg', '112222'),
  mixed('KG', 'KGaA', 'kgaa_co_kg', '112230'),
  mixed('KG', 'eG', 'eg_co_kg', '112310'),
  mixed('KG', 'Stiftung', 'stiftung_co_kg', '112500'),
  mixed('OHG', 'GmbH', 'gmbh_co_ohg', '111211'),
  mixed('OHG', 'UG (haftungsbeschränkt)', 'ug_co_ohg', '111212'),
  mixed('OHG', 'AG', 'ag_co_ohg', '111221'),
  mixed('OHG', 'KGaA', 'kgaa_co_ohg', '111230'),
  {
    ...PARTNERSHIP,
    key: 'partg',
    label: 'Partnerschaftsgesellschaft (PartG)',
    suffix: 'Partnerschaft',
    explanation:
      'Freiberufler schließen sich zusammen und stehen im Partnerschaftsregister.',
    search: ['PartG', 'und Partner', 'Kanzlei', 'Partnerschaft'],
    register: 'PR',
    register_required: true,
    // § 1 Abs. 1 PartGG: only for freelance professions.
    activities: ['freelance'],
    profit_methods: [EUER_FREELANCE],
    letterhead: {
      fields: ['name', 'legal_form', 'registered_office', 'register'],
      basis: '§ 7 Abs. 3 PartGG, § 125 HGB',
    },
    organs: organs('Partner', 'Partner', 'Partner', 'Partnerversammlung'),
    corporate_tax_option_possible: true,
    partner_roles: [role('general_partner', 'Partner', 'Partner', 2)],
  },
  {
    ...PARTNERSHIP,
    key: 'partg_mbb',
    label: 'Partnerschaft mit beschränkter Berufshaftung (PartG mbB)',
    suffix: 'PartG mbB',
    explanation:
      'Partnerschaft von Freiberuflern, die für Berufsfehler nur mit dem Vermögen der Gesellschaft haftet.',
    search: ['mbB', 'PartGmbB', 'Kanzlei', 'und Partner'],
    register: 'PR',
    register_required: true,
    activities: ['freelance'],
    profit_methods: [EUER_FREELANCE],
    letterhead: {
      fields: ['name', 'legal_form', 'registered_office', 'register'],
      basis: '§ 7 Abs. 3, § 8 Abs. 4 PartGG, § 125 HGB',
    },
    organs: organs('Partner', 'Partner', 'Partner', 'Partnerversammlung'),
    corporate_tax_option_possible: true,
    partner_roles: [role('general_partner', 'Partner', 'Partner', 2)],
  },
  {
    ...TRADING_PARTNERSHIP,
    key: 'ewiv',
    label: 'EWIV',
    suffix: 'EWIV',
    official_keys: ['113000'],
    explanation:
      'Unternehmen aus mehreren EU-Ländern arbeiten in einer gemeinsamen Vereinigung zusammen.',
    search: ['Europäische wirtschaftliche Interessenvereinigung'],
    // § 1 EWIVAG: rules of the OHG apply.
    corporate_tax_option_possible: false,
    organs: organs(
      'Geschäftsführer',
      'Geschäftsführer',
      'Mitglieder',
      'Mitgliederversammlung',
    ),
    partner_roles: [role('general_partner', 'Mitglied', 'Mitglieder', 2)],
  },
  {
    ...PARTNERSHIP,
    key: 'other_partnership',
    label: 'Sonstige Personengesellschaft',
    official_keys: ['138100'],
    explanation:
      'Personengesellschaft, die in keine andere Auswahl passt, zum Beispiel eine Erbengemeinschaft mit Betrieb.',
    search: ['Erbengemeinschaft', 'Bruchteilsgemeinschaft', 'Partenreederei'],
    activities: ['commercial', 'freelance', 'asset_management', 'agriculture'],
    profit_methods: [
      EUER_COMMERCIAL,
      EUER_FREELANCE,
      EUER_ASSETS,
      EUER_AGRICULTURE,
    ],
    letterhead: LETTER_NAME,
  },

  // GmbH, UG, AG ------------------------------------------------------------
  {
    ...CORPORATION,
    key: 'gmbh',
    label: 'GmbH',
    suffix: 'GmbH',
    // 340000: GmbH i. G., stored as GmbH with the addition "in formation".
    official_keys: ['221100', '340000'],
    explanation:
      'Eigene Gesellschaft mit mindestens 25.000 € Stammkapital, die mit ihrem Vermögen haftet.',
    search: [
      'gGmbH',
      'Gesellschaft mit beschränkter Haftung',
      'GmbH i. G.',
      'gemeinnützige GmbH',
    ],
    minimum_capital: 25_000,
    minimum_capital_basis: '§ 5 Abs. 1 GmbHG',
  },
  {
    ...CORPORATION,
    key: 'ug',
    label: 'UG (haftungsbeschränkt)',
    suffix: 'UG (haftungsbeschränkt)',
    official_keys: ['221200', '350000'],
    explanation:
      'Kleine GmbH mit weniger als 25.000 € Stammkapital. Ein Viertel des Gewinns bleibt als Rücklage in der Firma.',
    search: ['Unternehmergesellschaft', 'Mini-GmbH', 'gUG', 'UG i. G.'],
    reserve: 'ug',
    minimum_capital: 1,
    capital_below: 25_000,
    minimum_capital_basis: '§§ 5 Abs. 2, 5a Abs. 1 GmbHG',
  },
  {
    ...STOCK_CORPORATION,
    key: 'ag',
    label: 'AG',
    suffix: 'AG',
    official_keys: ['222110'],
    explanation:
      'Aktiengesellschaft mit mindestens 50.000 € Grundkapital, Vorstand und Aufsichtsrat.',
    search: ['Aktiengesellschaft', 'gAG', 'Aktien'],
    minimum_capital: 50_000,
    minimum_capital_basis: '§ 7 AktG',
  },
  {
    ...STOCK_CORPORATION,
    key: 'se',
    label: 'SE',
    suffix: 'SE',
    official_keys: ['222200'],
    explanation:
      'Europäische Aktiengesellschaft mit mindestens 120.000 € Grundkapital.',
    search: ['Societas Europaea', 'Europäische Gesellschaft', 'Europa AG'],
    minimum_capital: 120_000,
    minimum_capital_basis: 'Art. 4 Abs. 2 VO (EG) Nr. 2157/2001',
    organs: organs(
      'Vorstand oder geschäftsführender Direktor',
      'Vorstand oder geschäftsführende Direktoren',
      'Aktionäre',
      'Hauptversammlung',
      'required',
    ),
  },
  {
    ...KGAA,
    key: 'kgaa',
    label: 'KGaA',
    suffix: 'KGaA',
    official_keys: ['223100'],
    explanation:
      'Aktiengesellschaft, in der mindestens eine Person zusätzlich voll haftet.',
    search: ['Kommanditgesellschaft auf Aktien'],
  },
  mixed('KGaA', 'GmbH', 'gmbh_co_kgaa', '223211'),
  mixed('KGaA', 'UG (haftungsbeschränkt)', 'ug_co_kgaa', '223212'),
  mixed('KGaA', 'AG', 'ag_co_kgaa', '223221'),
  mixed('KGaA', 'SE', 'se_co_kgaa', '223222'),

  // Verein, Stiftung, Genossenschaft ----------------------------------------
  {
    ...NONPROFIT_BODY,
    key: 'ev',
    label: 'Eingetragener Verein (e. V.)',
    suffix: 'e. V.',
    official_keys: ['211000'],
    explanation:
      'Verein mit Satzung und Vorstand, der im Vereinsregister steht.',
    search: ['eV', 'e.V.', 'Verein', 'Sportverein', 'Förderverein'],
    register: 'VR',
    register_required: true,
    letterhead: {
      fields: ['name', 'legal_form', 'address'],
      basis: '§ 65 BGB, § 14 Abs. 4 Nr. 1 UStG',
    },
    in_formation_possible: true,
  },
  {
    ...NONPROFIT_BODY,
    key: 'unregistered_association',
    label: 'Nicht eingetragener Verein',
    official_keys: ['360000'],
    explanation: 'Verein ohne Eintrag im Vereinsregister.',
    search: [
      'nicht rechtsfähiger Verein',
      'Verein ohne Rechtspersönlichkeit',
      'Initiative',
      'Ortsgruppe',
    ],
    separate_income: { members: true, economic_purpose: false },
  },
  {
    ...NONPROFIT_BODY,
    key: 'party',
    label: 'Politische Partei',
    explanation:
      'Partei nach dem Parteiengesetz, auch ein Orts- oder Kreisverband.',
    search: ['Partei', 'Ortsverband', 'Kreisverband', 'Landesverband'],
    // § 2 PartG; a party is never charitable (§ 55 Abs. 1 Nr. 1 Satz 3 AO).
    register: 'VR',
    charitable_possible: false,
    separate_income: null,
    donation_issuer: 'party',
    activities: ['nonprofit'],
    profit_methods: [
      rule(
        'nonprofit',
        ['records', 'euer'],
        'Einnahmen und Ausgaben genügen hier. Den Rechenschaftsbericht für den Bundestag erstellt OpenFibu nicht.',
        '§§ 23, 24 PartG',
      ),
    ],
  },
  {
    ...NONPROFIT_BODY,
    key: 'economic_association',
    label: 'Wirtschaftlicher Verein',
    explanation:
      'Verein mit eigenem Geschäftsbetrieb, der vom Staat zugelassen wurde.',
    search: ['w. V.', 'konzessionierter Verein', 'Verleihung'],
    activities: ['commercial', 'nonprofit', 'asset_management'],
    profit_methods: RECORDS_NONPROFIT.map((r) =>
      r.activity === 'commercial'
        ? rule(
            'commercial',
            ['balance', 'euer', 'records'],
            'Ein kaufmännischer Betrieb braucht eine Bilanz.',
            '§§ 238, 242 HGB',
          )
        : r,
    ),
  },
  {
    ...NONPROFIT_BODY,
    key: 'foundation',
    label: 'Rechtsfähige Stiftung',
    official_keys: ['230000'],
    explanation:
      'Ein Vermögen, das dauerhaft einem festgelegten Zweck dient und keine Mitglieder hat.',
    search: ['Stiftung', 'Stiftung bürgerlichen Rechts', 'Familienstiftung'],
    register: 'StiftR',
    capital: 'foundation',
    separate_income: { members: false, economic_purpose: true },
    donation_issuer: 'foundation',
    organs: organs('Vorstand', 'Vorstand', null, null, 'possible'),
    partner_roles: [],
  },
  {
    ...NONPROFIT_BODY,
    key: 'trust_foundation',
    label: 'Nichtrechtsfähige Stiftung (Treuhandstiftung)',
    explanation:
      'Ein Vermögen für einen festgelegten Zweck, das ein Treuhänder verwaltet.',
    search: ['Treuhandstiftung', 'unselbstständige Stiftung', 'Stiftung'],
    capital: 'foundation',
    // § 3 Abs. 1 KStG: first settle who owns the income.
    separate_income: null,
    donation_issuer: 'foundation',
    liquidation_possible: false,
    liquidation: null,
    organs: organs('Treuhänder', 'Treuhänder', null, null, 'possible'),
    partner_roles: [],
  },
  {
    ...COOPERATIVE,
    key: 'eg',
    label: 'Genossenschaft (eG)',
    suffix: 'eG',
    official_keys: ['251000'],
    explanation:
      'Mindestens drei Mitglieder fördern gemeinsam ihre Wirtschaft und halten Geschäftsanteile.',
    search: [
      'Genossenschaft',
      'eingetragene Genossenschaft',
      'Wohnungsgenossenschaft',
      'Energiegenossenschaft',
    ],
  },
  {
    ...COOPERATIVE,
    key: 'sce',
    label: 'Europäische Genossenschaft (SCE)',
    suffix: 'SCE',
    official_keys: ['252000'],
    explanation:
      'Genossenschaft nach europäischem Recht mit mindestens 30.000 € eingezahlten Anteilen.',
    search: ['Societas Cooperativa Europaea', 'Europäische Genossenschaft'],
    minimum_capital: 30_000,
    minimum_capital_basis: 'Art. 3 Abs. 2 VO (EG) Nr. 1435/2003',
    partner_roles: [role('member', 'Mitglied', 'Mitglieder', 0)],
  },

  // Weitere -----------------------------------------------------------------
  {
    ...BASE,
    key: 'weg',
    group: 'other',
    label: 'Wohnungseigentümergemeinschaft (WEG)',
    explanation:
      'Die Eigentümer eines Hauses mit mehreren Wohnungen verwalten es gemeinsam.',
    search: [
      'WEG',
      'Hausverwaltung',
      'Eigentümergemeinschaft',
      'Hausgeld',
      'GdWE',
    ],
    capital: 'community',
    income_tax: 'none',
    trade_tax: 'none',
    activities: ['community'],
    profit_methods: [
      rule(
        'community',
        ['records'],
        'Eine WEG macht keinen Gewinn. Sie braucht Wirtschaftsplan, Jahresabrechnung und Vermögensbericht.',
        '§ 28 WEG',
      ),
    ],
    closing: { ...CLOSING_NONE, basis: '§ 28 Abs. 2 bis 4 WEG' },
    organs: organs(
      'Verwalter',
      'Verwalter',
      'Eigentümer',
      'Eigentümerversammlung',
    ),
    letterhead: LETTER_NAME,
    partner_roles: [role('unit_owner', 'Eigentümer', 'Eigentümer', 2)],
    fiscal_year: 'calendar',
    fiscal_year_basis: '§ 28 Abs. 1 WEG',
    // Exempt (§ 4 Nr. 13 UStG) and hidden until the community waives it.
    vat: false,
    vat_option: '§ 4 Nr. 13, § 9 Abs. 1 UStG',
    vat_default: 'exempt',
  },
  {
    ...PUBLIC_BODY,
    key: 'bga',
    label: 'Betrieb gewerblicher Art',
    official_keys: ['540000'],
    explanation:
      'Wirtschaftlicher Betrieb einer Gemeinde, Kirche oder anderen öffentlichen Stelle, zum Beispiel ein Schwimmbad.',
    search: [
      'BgA',
      'Kommune',
      'Gemeinde',
      'Stadtwerke',
      'Kirche',
      'Körperschaft des öffentlichen Rechts',
    ],
  },
  {
    ...PUBLIC_BODY,
    key: 'public_body',
    label: 'Körperschaft, Anstalt oder sonstige juristische Person',
    official_keys: ['268100'],
    explanation:
      'Öffentliche oder andere juristische Person, die in keine andere Auswahl passt.',
    search: [
      'KdöR',
      'AdöR',
      'Kammer',
      'Anstalt',
      'juristische Person',
      'Innung',
    ],
    activities: ['public', 'commercial'],
  },
  {
    ...PUBLIC_BODY,
    key: 'public_foundation',
    label: 'Stiftung des öffentlichen Rechts',
    explanation:
      'Eine Stiftung, die der Staat durch Gesetz oder Verwaltungsakt errichtet hat.',
    search: ['SdöR', 'öffentliche Stiftung', 'staatliche Stiftung'],
    donation_issuer: 'public_foundation',
    activities: ['public', 'commercial'],
  },
  {
    ...BASE,
    key: 'vvag',
    group: 'other',
    label: 'Versicherungsverein (VVaG)',
    suffix: 'VVaG',
    official_keys: ['213000'],
    explanation:
      'Versicherung, die ihren Mitgliedern gehört und von ihnen getragen wird.',
    search: ['Versicherungsverein auf Gegenseitigkeit', 'Versicherung'],
    register: 'HRB',
    register_required: true,
    capital: 'mutual',
    // R 24 Abs. 1 Satz 2 KStR names them.
    corporate_tax_allowance: 5_000,
    // § 193 VAG: loss reserve, amount set by the articles.
    reserve: 'statute',
    income_tax: 'corporate',
    trade_tax: 'always',
    activities: ['commercial'],
    profit_methods: [
      balance(
        'commercial',
        'Versicherungsvereine müssen immer eine Bilanz aufstellen.',
        '§ 341a HGB',
      ),
    ],
    closing: {
      preparation_months: 4,
      preparation_months_small: 4,
      adoption_months: null,
      adoption_months_small: null,
      publication_months: 12,
      size_classes: false,
      basis: '§§ 341a, 341l HGB',
    },
    organs: organs(
      'Vorstand',
      'Vorstand',
      'Mitglieder',
      'Oberste Vertretung',
      'required',
    ),
    letterhead: LETTER_NAME,
    liquidation_possible: true,
    liquidation: LIQUIDATION,
    partner_roles: [role('member', 'Mitglied', 'Mitglieder', 0)],
    ...REGISTERED_YEAR,
    fiscal_year_basis: '§ 7 Abs. 4 KStG',
  },
  ...foreignForms,
];

export const LEGAL_FORMS: readonly LegalForm[] = FORMS.map((form) =>
  form.silent_partners_possible
    ? { ...form, partner_roles: [...form.partner_roles, SILENT] }
    : form,
);

const BY_KEY = new Map(LEGAL_FORMS.map((form) => [form.key, form]));

export function findLegalForm(key: string | null | undefined) {
  return key ? BY_KEY.get(key) : undefined;
}

/** The form as it applies to a profile: a waived exemption brings VAT. */
export function profileForm(
  profile: { legal_form: string; vat_status?: string } | null | undefined,
): LegalForm | undefined {
  const form = findLegalForm(profile?.legal_form);
  return form &&
    !form.vat &&
    form.vat_option &&
    profile?.vat_status === 'regular'
    ? { ...form, vat: true }
    : form;
}
