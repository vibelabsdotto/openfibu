import type { ClosingFacts, EvaluatedQuestion } from './closing';
import type { EBilanzFiles } from './ebilanz';
import type { VatYear } from './forms';
import { euroText, type BookingProposal, type LegalReserve } from './proposals';
import type { AnnualStatements, SizeClass, StatementIssue } from './statements';
import type { PartnerIncome } from './closing-taxes';
import type { TaxResult } from './taxes';
import {
  capitalName,
  hasOwners,
  hasPartners,
  hasShares,
  isAdopted,
  isCorporateTaxed,
  isDirect,
  isFirstKind,
  paysTradeTax,
  type ClosingTraits,
} from './traits';
import {
  companyCommand,
  pendingDepreciation,
  workItems,
  type WorkDraft,
} from './work-items';

/** Work list of a closing. A point is settled by the books or, where only a
 * person can judge, by a confirmation of the figures shown. */

export type ItemGroup =
  'check' | 'cutoff' | 'assets' | 'shareholder' | 'taxes' | 'filing';
export const ITEM_GROUPS: Record<ItemGroup, string> = {
  check: 'Abstimmen',
  cutoff: 'Dem richtigen Jahr zuordnen',
  assets: 'Anlagen',
  shareholder: 'Gesellschafter',
  taxes: 'Fragen, Steuern und Rücklage',
  filing: 'Aufstellen und feststellen',
};

/** Headings for a company; only the name of its owners changes. */
export const itemGroups = (
  traits: ClosingTraits,
  owners: string,
): Record<ItemGroup, string> => ({
  ...ITEM_GROUPS,
  shareholder: isFirstKind(traits) ? ITEM_GROUPS.shareholder : owners,
  ...(isAdopted(traits, 'any') && !hasNoAssembly(traits)
    ? {}
    : { filing: 'Aufstellen' }),
});
const hasNoAssembly = (t: ClosingTraits) =>
  t.capital === 'owner' || t.capital === 'public';

export interface StoredItem {
  key: string;
  status: 'open' | 'done' | 'not_applicable';
  reason: string;
  /** Fingerprint of the figures that were confirmed. */
  confirmed: string | null;
}

export interface ItemFigure {
  label: string;
  amount?: number;
  text?: string;
}

export interface WorkItem {
  key: string;
  group: ItemGroup;
  title: string;
  /** books: settled by data only; person: needs a confirmation. */
  check: 'books' | 'person';
  status: 'open' | 'done' | 'not_applicable';
  /** What is missing, or why the point does not apply. */
  missing: string[];
  reason: string;
  /** A person has confirmed exactly these figures. */
  confirmed: boolean;
  /** Confirmed earlier, but the figures have changed since. */
  changed: boolean;
  figures: ItemFigure[];
  /** Fingerprint to send with a confirmation. */
  fingerprint: string;
  /** Page of the web app and command that lead to the place. */
  link: string;
  command: string;
  before_taxes: boolean;
}

export interface WorkListInput {
  facts: ClosingFacts;
  statements: AnnualStatements;
  previous: AnnualStatements | null;
  taxes: TaxResult;
  reserve: LegalReserve | null;
  /** Balance sheet profit the owners can use. */
  usable: number;
  /** § 268 Abs. 8 HGB. */
  locked: number;
  partner_income: readonly PartnerIncome[];
  size: { class: SizeClass; employees: number } | null;
  questions: readonly EvaluatedQuestion[];
  ebilanz: EBilanzFiles;
  vat: VatYear | null;
  carried_forward: number;
  /** Balance sheet of the first day, or of the start of the winding up. */
  opening_statements: AnnualStatements | null;
  /** The opening balance sheet of the first day has no capital. */
  opening_capital_missing: boolean;
  reserve_added: number;
  proposals: readonly BookingProposal[];
}

const EUR = 10_000;
/** Without a link the point is settled on the page of the closing. */
type Draft = Omit<WorkDraft, 'link' | 'command'> &
  Partial<Pick<WorkDraft, 'link' | 'command'>>;

const JOURNAL = '/bookkeeping?tab=journal';
const PAGE = '/bookkeeping?tab=closing';

export function buildWorkList(input: WorkListInput): WorkItem[] {
  const { facts, statements, taxes } = input;
  const { answers } = facts;
  const { period, traits } = facts;
  const corporate = isCorporateTaxed(traits);
  const adopted = isAdopted(traits, facts.company.assembly);
  const capital = capitalName(traits);
  const y = period.year;
  const base = 'openfibu closing';
  const trial = `openfibu report trial-balance --as-of ${period.to}`;
  const at = yearArgument(period);
  const enter = (kind: string) => `${base} input ${at} --kind ${kind}`;
  const accounts = (from: number, to = from, zero = false): ItemFigure[] =>
    facts.balances
      .filter(
        (a) =>
          Number(a.number) >= from &&
          Number(a.number) <= to &&
          (zero || a.closing !== 0),
      )
      .map((a) => ({ label: `${a.number} ${a.name}`, amount: a.closing }));
  const movements = (from: number, to = from): ItemFigure[] =>
    facts.balances
      .filter(
        (a) =>
          Number(a.number) >= from &&
          Number(a.number) <= to &&
          a.closing !== a.opening,
      )
      .map((a) => ({
        label: `${a.number} ${a.name}`,
        amount: a.closing - a.opening,
      }));
  /** Drafts count once their month is locked. */
  const drafted = (what: string, from: number, to = from): string[] => {
    const inside = (n: string) => Number(n) >= from && Number(n) <= to;
    const count = facts.draft_accounts.filter(
      (d) => inside(d.debit) || inside(d.credit),
    ).length;
    return count
      ? [
          `${count === 1 ? 'Ein Entwurf' : `${count} Entwürfe`} für ${what}: noch nicht festgeschrieben. Sperre die Monate, dann zählen sie.`,
        ]
      : [];
  };
  const issue = (...codes: StatementIssue['code'][]): string[] =>
    statements.issues
      .filter((i) => codes.includes(i.code))
      .map((i) =>
        [i.message, i.accounts.map((a) => `${a.number} ${a.name}`).join(', ')]
          .filter(Boolean)
          .join(' '),
      );
  const proposed = (item: string): string[] =>
    input.proposals
      .filter((p) => p.item === item)
      .map((p) =>
        p.status === 'draft'
          ? `Entwurf festschreiben: ${p.title}`
          : `Noch buchen: ${p.title}`,
      );
  const open = (group: EvaluatedQuestion['group'][]): string[] =>
    input.questions
      .filter((q) => group.includes(q.group) && !q.answered)
      .map((q) => q.label);

  const equity = statements.equity;
  // § 33 Abs. 3 GenG counts the shares of the members.
  const paidIn =
    traits.capital === 'cooperative'
      ? (statements.liabilities.find((l) => l.key === 'l.A.I')?.amount ?? 0)
      : equity.subscribed - equity.uncalled;
  const halfLost =
    equity.deficit > 0 ||
    ((capital !== null || traits.capital === 'cooperative') &&
      equity.total * 2 < paidIn);
  const { vat: vatYear, liquidation: winding } = facts.links;
  // Only a calendar year can be compared with the VAT return.
  const sameSpan = vatYear?.from === period.from && vatYear.to === period.to;
  const vatTurnover =
    input.vat && sameSpan
      ? input.vat.basis_19 + input.vat.basis_7 + input.vat.eu_b2b_services
      : null;
  const turnoverGap =
    vatTurnover === null ? 0 : statements.totals.revenue - vatTurnover;
  const deferrals = facts.deferrals ?? [];
  const deferred = (side: 'prepaid' | 'income') =>
    deferrals.filter((d) => d.side === side).reduce((a, d) => a + d.amount, 0);
  const balance = (from: number, to = from) =>
    facts.balances
      .filter((a) => Number(a.number) >= from && Number(a.number) <= to)
      .reduce((a, b) => a + b.closing, 0);
  const deferralGap: string[] = [];
  if (
    facts.deferrals &&
    !proposed('deferrals').length &&
    (balance(1900) !== deferred('prepaid') ||
      -balance(3900) !== deferred('income'))
  )
    deferralGap.push(
      'Die Konten 1900 und 3900 stimmen nicht mit den eingetragenen Abgrenzungen überein.',
    );
  const r = facts.resolution;

  // § 268 Abs. 8 HGB: free reserves and the profit must cover what is locked.
  const free = input.usable + equity.other_reserves + freeCapitalReserve(facts);
  const blocked =
    input.locked > 0 && r
      ? Math.max(0, r.distribution - Math.max(0, free - input.locked))
      : 0;

  const drafts: Draft[] = [
    {
      key: 'company',
      group: 'check',
      title: 'Firmendaten vollständig',
      missing: facts.company_issues.map((i) => i.message),
      link: '/settings/company',
      command: companyCommand(facts.company_issues),
    },
    {
      key: 'bookings',
      group: 'check',
      title: 'Alles gebucht und belegt',
      missing: [
        ...(facts.drafts
          ? [
              facts.drafts === 1
                ? 'Ein Entwurf ist noch nicht festgeschrieben.'
                : `${facts.drafts} Entwürfe sind noch nicht festgeschrieben.`,
            ]
          : []),
        ...facts.source_issues.map((i) =>
          i.count > 1 ? `${i.message} (${i.count}×)` : i.message,
        ),
        ...(facts.foreign_currency
          ? [
              `${facts.foreign_currency} Buchungen in fremder Währung sind nicht in Euro bewertet.`,
            ]
          : []),
        ...issue('balance_mismatch', 'fraction_of_cent'),
      ],
      link: facts.drafts ? '/bookkeeping?tab=months' : JOURNAL,
      command: facts.drafts
        ? 'openfibu period overview'
        : 'openfibu booking controls',
    },
    {
      key: 'accounts',
      group: 'check',
      title: 'Jedes Konto ist zugeordnet',
      missing: [
        ...issue(
          'account_without_line',
          'private_account_used',
          'carry_account_open',
          'cash_accounting_account_used',
        ),
        ...input.ebilanz.issues
          .filter((i) => i.code === 'account_without_position')
          .map(
            (i) =>
              `${i.message} ${(i.accounts ?? []).map((a) => `${a.number} ${a.name}`).join(', ')}`,
          ),
      ],
      link: PAGE,
      command: enter('account_positions'),
    },
    {
      key: 'bank',
      group: 'check',
      title: 'Bank und Kasse stimmen mit den Auszügen',
      figures: accounts(1550, 1889),
      confirm:
        'Vergleiche jeden Saldo mit dem Kontoauszug zum Stichtag, auch bei PayPal, Stripe und Karten.',
      link: '/transactions',
      command: trial,
    },
    {
      key: 'transit',
      group: 'check',
      title: 'Verrechnungskonten sind ausgeglichen',
      missing: issue('transit_open', 'unearned_revenue_open'),
      link: JOURNAL,
      command: trial,
    },
    {
      key: 'opening',
      group: 'check',
      title: 'Anfangswerte passen zum Vorjahr',
      skip: period.founding_year ? 'Erstes Geschäftsjahr.' : null,
      figures: input.previous
        ? [
            {
              label: 'Bilanzsumme Vorjahr',
              amount: input.previous.totals.assets,
            },
            {
              label: 'Eigenkapital Vorjahr',
              amount: input.previous.equity.total,
            },
          ]
        : [],
      ...(facts.previous_closing && input.previous
        ? {
            missing:
              facts.previous_closing.assets === input.previous.totals.assets &&
              facts.previous_closing.equity === input.previous.equity.total
                ? []
                : [
                    'Die Buchungen des Vorjahres weichen vom festgehaltenen Abschluss ab.',
                  ],
          }
        : {
            confirm:
              'Vergleiche die Werte mit dem Jahresabschluss des Vorjahres.',
          }),
      link: PAGE,
      command: `${base} year --year ${y - 1}`,
    },
    {
      key: 'receivables',
      group: 'check',
      title: 'Offene Forderungen und Schulden geprüft',
      figures: [
        ...accounts(1200, 1269),
        ...accounts(3300, 3349),
        ...accounts(10000, 98999),
        ...facts.partner_gaps.map((g) => ({
          label: `Davon Guthaben ohne Geschäftspartner auf ${`${g.number} ${g.name}`.trim()}`,
          amount: g.amount,
        })),
      ],
      confirm: `Prüfe jeden offenen Posten: bezahlt, doppelt oder nicht mehr einzutreiben? Neue Rechnungen des Folgejahres für Leistungen aus diesem Jahr gehören dazu.${
        facts.partner_gaps.length
          ? ' Bei einem Guthaben fehlt der Geschäftspartner. Es ist deshalb mit anderen offenen Posten verrechnet, und das ist nur beim selben Partner erlaubt (§ 246 Abs. 2 HGB). Verknüpfe die Zahlung mit ihrer Rechnung. Gibt es keine, trage den Kontakt am Bankumsatz ein: openfibu booking update --id <umsatz> --contact <kontakt>.'
          : ''
      }`,
      link: '/invoices',
      command: 'openfibu open-items',
    },
    {
      key: 'payroll',
      group: 'check',
      title: 'Löhne abgestimmt',
      skip:
        movements(6000, 6199).length || drafted('Löhne', 6000, 6199).length
          ? null
          : 'Keine Löhne gebucht.',
      missing: drafted('Löhne', 6000, 6199),
      figures: [...movements(6000, 6199), ...accounts(3720, 3759)],
      confirm:
        'Vergleiche das Lohnjournal mit dem Aufwand und den offenen Abgaben.',
      link: JOURNAL,
      command: trial,
    },
    ...(capital === null
      ? []
      : [
          {
            key: 'capital',
            group: 'check' as const,
            title: `${capital} stimmt`,
            figures: [
              { label: `Gebuchtes ${capital}`, amount: equity.subscribed },
              ...(equity.uncalled
                ? [{ label: 'Nicht eingefordert', amount: equity.uncalled }]
                : []),
              ...(balance(1298)
                ? [{ label: 'Noch nicht eingezahlt', amount: balance(1298) }]
                : []),
            ],
            missing: [
              ...(facts.share_capital === null
                ? [`Das ${capital} fehlt in den Firmendaten.`]
                : facts.share_capital !== equity.subscribed
                  ? [
                      `Das gebuchte ${capital} ist nicht gleich dem ${capital} in den Firmendaten.`,
                    ]
                  : []),
              ...(input.opening_capital_missing
                ? [
                    `Am ersten Tag (${period.from.split('-').reverse().join('.')}) ist kein ${capital} gebucht. Die Eröffnungsbilanz braucht es an diesem Tag: 1298 an 2900.`,
                  ]
                : []),
            ],
            link: '/settings/company',
            command: `${base} year ${at}`,
          },
        ]),
    {
      key: 'vat',
      group: 'check',
      title: 'Umsatzsteuer abgestimmt',
      skip:
        facts.vat_status === 'regular' ? null : 'Keine Umsatzsteuer geführt.',
      figures: [
        {
          label: 'Umsatzsteuerkonten: Forderung (+) oder Schuld (−)',
          amount: [...facts.balances]
            .filter((a) => /^(14[0-3]|38[0-5]|139|137[67])/.test(a.number))
            .reduce((a, b) => a + b.closing, 0),
        },
        { label: 'Umsatz laut GuV', amount: statements.totals.revenue },
        ...(vatTurnover === null
          ? []
          : [{ label: 'Umsatz laut Umsatzsteuer', amount: vatTurnover }]),
        ...(input.vat?.advance == null || !sameSpan
          ? []
          : [{ label: 'Angemeldet im Jahr', amount: input.vat.advance }]),
      ],
      missing: facts.vat ? facts.vat_issues.map((i) => i.message) : [],
      confirm:
        Math.abs(turnoverGap) >= EUR
          ? 'Der Umsatz in GuV und Umsatzsteuer ist verschieden. Kläre den Unterschied und schreibe den Grund dazu.'
          : 'Der offene Betrag auf den Umsatzsteuerkonten muss zu den letzten Voranmeldungen passen.',
      link: '/reports?tab=ustva',
      command: `openfibu ustva preview --month ${period.to.slice(0, 4)}-Q${Math.ceil(Number(period.to.slice(5, 7)) / 3)}`,
    },
    {
      key: 'revenue_cutoff',
      group: 'cutoff',
      title: 'Umsätze stehen im richtigen Jahr',
      figures: [{ label: 'Umsatz', amount: statements.totals.revenue }],
      confirm:
        'Entscheidend ist die Leistung, nicht die Zahlung. Auch Auszahlungen von Stores und Zahlungsdiensten im Januar gehören dazu.',
      link: '/invoices',
      command: 'openfibu invoices',
    },
    {
      key: 'deferrals',
      group: 'cutoff',
      title: 'Zahlungen für das nächste Jahr abgegrenzt',
      figures: [...accounts(1900, 1940), ...accounts(3900)],
      missing: [
        ...(facts.deferrals === null
          ? [
              'Trage ein, was für das nächste Jahr bezahlt oder eingenommen wurde. Gab es nichts, bestätige das.',
            ]
          : []),
        ...proposed('deferrals'),
        ...deferralGap,
      ],
      link: PAGE,
      command: enter('deferrals'),
    },
    {
      key: 'provisions',
      group: 'cutoff',
      title: 'Rückstellungen gebildet und alte aufgelöst',
      // Tax provisions follow from the taxes, they are not judged here.
      figures: [...accounts(3000, 3019), ...accounts(3061, 3099)],
      missing: proposed('provisions'),
      confirm:
        'Fehlt etwas, zum Beispiel ausstehende Rechnungen, Urlaub oder ein Streit? Sind alte Rückstellungen verbraucht oder aufgelöst?',
      link: PAGE,
      command: `${base} proposals ${at}`,
    },
    {
      key: 'asset_additions',
      group: 'assets',
      title: 'Größere Käufe stehen im Anlagevermögen',
      figures: [...movements(6260, 6269), ...movements(6845)],
      missing: [
        ...drafted('Käufe und geringwertige Güter', 6260, 6269),
        ...facts.asset_gaps,
        ...lowValueGap(facts),
      ],
      confirm:
        'Über 800 € netto wird aktiviert und abgeschrieben (§ 6 Abs. 2 EStG). Prüfe auch die übrigen Kosten.',
      link: '/bookkeeping?tab=assets',
      command: 'openfibu assets',
    },
    {
      key: 'depreciation',
      group: 'assets',
      title: 'Abschreibungen gebucht',
      skip:
        facts.assets.length || drafted('', 1, 999).length
          ? null
          : 'Kein Anlagevermögen.',
      figures: movements(6200, 6269),
      missing: [
        ...facts.assets_pending.flatMap(pendingDepreciation),
        ...drafted('das Anlagevermögen', 1, 999),
        ...facts.asset_issues,
      ],
      link: '/bookkeeping?tab=assets',
      command: `openfibu asset depreciate --year ${y} --id <anlage>`,
    },
    ...(hasOwners(traits) || traits.corporate_tax_option
      ? [
          {
            key: 'shareholder_accounts',
            group: 'shareholder' as const,
            title: isFirstKind(traits)
              ? 'Konten der Gesellschafter geklärt'
              : `Konten der ${facts.company.shareholder_label} geklärt`,
            figures: [
              ...accounts(1307, 1309),
              ...accounts(1330, 1339),
              ...accounts(3340, 3348),
              ...accounts(3510, 3519),
              ...accounts(3640, 3643),
            ],
            confirm:
              'Forderungen gegen Gesellschafter müssen üblich verzinst sein. Privates gehört auf dieses Konto, nicht in die Kosten.',
            link: JOURNAL,
            command: trial,
          },
        ]
      : []),
    ...(isDirect(traits)
      ? [
          {
            key: 'private_accounts',
            group: 'shareholder' as const,
            title:
              traits.capital === 'owner'
                ? 'Entnahmen und Einlagen geprüft'
                : 'Kapitalkonten je Beteiligtem geprüft',
            figures:
              traits.capital === 'owner'
                ? movements(2000, 2999)
                : accounts(2000, 2899),
            missing: facts.unassigned_capital.length
              ? [
                  `Diese Kapitalkonten gehören zu niemandem: ${facts.unassigned_capital.join(', ')}.`,
                ]
              : [],
            confirm:
              'Jede private Zahlung, private Steuer und Nutzung gehört auf diese Konten, nicht in die Kosten.',
            link: '/reports?tab=capital',
            command: `openfibu report capital-accounts ${at}`,
          },
        ]
      : []),
    ...(answers.special_assets === true ||
    answers.supplementary_balance === true
      ? [
          {
            key: 'special_balance',
            group: 'taxes' as const,
            title: 'Sonder- und Ergänzungsbilanzen liegen vor',
            confirm:
              'OpenFibu erstellt diese Bilanzen nicht. Halte fest, wo sie liegen. Ihre Ergebnisse gehören in die Fragen.',
            link: PAGE,
            command: `${base} questions ${at}`,
          },
        ]
      : []),
    ...(input.partner_income.length
      ? [
          {
            key: 'partner_income',
            group: 'taxes' as const,
            title: 'Gewinn auf die Beteiligten verteilt',
            before_taxes: false,
            figures: input.partner_income.map((p) => ({
              label: p.name,
              amount: p.total,
            })),
            missing: [
              ...remunerationGap(facts, input.partner_income),
              ...(facts.owners_changed &&
              ![...bookedShares(facts).values()].some((amount) => amount !== 0)
                ? [
                    'Im Jahr ist jemand ein- oder ausgetreten. Verteile das Ergebnis unter „Ergebnis verwenden“ mit den vereinbarten Beträgen und schreibe die Buchungen fest.',
                  ]
                : []),
            ],
            confirm:
              answers.partners_changed === true && !facts.owners_changed
                ? 'Bei einem Wechsel im Jahr rechnet OpenFibu die Verteilung nicht nach Tagen. Trage die vereinbarten Beträge von Hand in die Erklärung ein und halte hier den Grund fest.'
                : 'Vergleiche die Anteile mit dem Gesellschaftsvertrag, auch bei Vorabgewinnen.',
            link: facts.owners_changed ? '/reports?tab=appropriation' : PAGE,
            command: `${base} year ${at}`,
          },
        ]
      : []),
    ...(facts.charity
      ? [
          {
            key: 'spheres',
            group: 'check' as const,
            title: 'Jede Buchung hat einen Bereich',
            figures: facts.charity.spheres.map((s) => ({
              label: `${s.label}: Überschuss`,
              amount: s.income - s.expense,
            })),
            missing: facts.charity.unassigned
              ? [
                  facts.charity.unassigned === 1
                    ? 'Eine Buchung hat noch keinen Bereich.'
                    : `${facts.charity.unassigned} Buchungen haben noch keinen Bereich.`,
                ]
              : [],
            link: '/nonprofit',
            command: `openfibu sphere bookings ${at}`,
          },
          {
            key: 'use_of_funds',
            group: 'taxes' as const,
            title: 'Mittel rechtzeitig verwendet',
            before_taxes: false,
            figures: [
              {
                label: 'Noch nicht verwendet',
                amount: facts.charity.funds.open,
              },
              { label: 'In Rücklagen', amount: facts.charity.funds.reserves },
            ],
            missing: [
              ...(facts.charity.funds.overdue > 0 && !facts.charity.funds.exempt
                ? [
                    `${euroText(facts.charity.funds.overdue)} sind länger als zwei Jahre nicht verwendet (§ 55 Abs. 1 Nr. 5 AO).`,
                  ]
                : []),
              ...(facts.charity.funds.free_exceeded > 0
                ? [
                    `Die freie Rücklage ist um ${euroText(facts.charity.funds.free_exceeded)} zu hoch (§ 62 Abs. 1 Nr. 3 AO).`,
                  ]
                : []),
            ],
            confirm:
              'Prüfe, ob das Geld für den Satzungszweck geplant ist oder in eine Rücklage gehört.',
            link: '/nonprofit',
            command: `openfibu reserves ${at}`,
          },
        ]
      : []),
    {
      key: 'shareholder_questions',
      group: 'shareholder',
      title: isFirstKind(traits)
        ? 'Fragen zu Gesellschaftern beantwortet'
        : `Fragen zu ${traits.capital === 'owner' ? 'Inhabern' : 'Beteiligten'} beantwortet`,
      skip: input.questions.some((q) => q.group === 'shareholders')
        ? null
        : 'Keine Fragen offen.',
      missing: open(['shareholders']),
      link: PAGE,
      command: `${base} questions ${at}`,
    },
    {
      key: 'questions',
      group: 'taxes',
      title: 'Fragen zum Jahr beantwortet',
      missing: open(['company', 'year', 'taxes', 'notes']),
      link: PAGE,
      command: `${base} questions ${at}`,
    },
    {
      key: 'tax_adjustments',
      group: 'taxes',
      title: 'Abweichungen zur Steuerbilanz geklärt',
      missing:
        facts.adjustments === null
          ? [
              'Trage Abweichungen ein. Sind Handels- und Steuerbilanz gleich, bestätige das.',
            ]
          : [],
      figures: (facts.adjustments ?? []).map((a) => ({
        label: a.label,
        amount: a.amount,
      })),
      link: PAGE,
      command: enter('adjustments'),
    },
    {
      key: 'taxes',
      group: 'taxes',
      title: 'Steuern berechnet und gebucht',
      before_taxes: false,
      figures: [
        ...(paysTradeTax(traits)
          ? [{ label: 'Gewerbesteuer', amount: taxes.trade.tax ?? 0 }]
          : []),
        ...(corporate
          ? [
              { label: 'Körperschaftsteuer', amount: taxes.corporate.tax },
              { label: 'Solidaritätszuschlag', amount: taxes.solidarity.tax },
            ]
          : []),
      ],
      skip:
        !corporate && !paysTradeTax(traits) && !taxes.missing.length
          ? 'Die Firma zahlt selbst keine Steuern auf den Gewinn.'
          : null,
      missing: [...taxes.missing.map((m) => m.message), ...proposed('taxes')],
      link: PAGE,
      command: `${base} proposals ${at}`,
    },
    ...(input.reserve
      ? [
          {
            key: 'reserve',
            group: 'taxes' as const,
            title: 'Gesetzliche Rücklage gebucht',
            before_taxes: false,
            skip:
              input.reserve.required === 0 && input.reserve.booked === 0
                ? isFirstKind(traits)
                  ? 'Kein Jahresüberschuss nach Abzug des Verlustvortrags.'
                  : 'Dieses Jahr ist nichts einzustellen.'
                : null,
            figures: [
              { label: 'Mindestens', amount: input.reserve.required },
              { label: 'Gebucht', amount: input.reserve.booked },
            ],
            missing: [
              ...proposed('reserve'),
              ...(input.reserve.required > 0 &&
              input.reserve.booked > input.reserve.required &&
              !input.proposals.some((p) => p.item === 'reserve')
                ? [
                    'Es ist mehr gebucht als vorgeschrieben. Bitte die Buchung berichtigen.',
                  ]
                : []),
            ],
            link: PAGE,
            command: `${base} proposals ${at}`,
          },
        ]
      : []),
    ...(halfLost
      ? [
          {
            key: 'capital_loss',
            group: 'taxes' as const,
            title:
              equity.deficit > 0
                ? 'Das Eigenkapital ist negativ'
                : traits.capital === 'cooperative'
                  ? 'Mehr als die Hälfte der Geschäftsguthaben ist verloren'
                  : `Mehr als die Hälfte des ${capital}s ist verloren`,
            before_taxes: false,
            figures: [{ label: 'Eigenkapital', amount: equity.total }],
            confirm: lossDuty(traits),
            link: PAGE,
            command: `${base} year ${at}`,
          },
        ]
      : []),
    ...(traits.size_classes && needsAudit(input)
      ? [
          {
            key: 'audit',
            group: 'filing' as const,
            title: 'Prüfung geklärt',
            before_taxes: false,
            confirm: needsAudit(input)!,
            link: PAGE,
            command: `${base} year ${at}`,
          },
        ]
      : []),
    ...(answers.appendix_ready === false
      ? [
          {
            key: 'appendix',
            group: 'filing' as const,
            title: 'Anhang geschrieben',
            before_taxes: false,
            missing: [
              'Der Anhang fehlt (§ 264 Abs. 1, § 284 HGB). OpenFibu erstellt ihn noch nicht.',
            ],
            link: PAGE,
            command: `${base} questions ${at}`,
          },
        ]
      : []),
    ...(traits.foreign && hasShares(traits)
      ? [
          {
            key: 'head_office_accounts',
            group: 'filing' as const,
            title: 'Abschluss der Hauptniederlassung offengelegt',
            before_taxes: false,
            confirm:
              'Offenzulegen sind die Unterlagen der Hauptniederlassung, nicht dieser Abschluss (§ 325a HGB).',
            link: PAGE,
            command: `${base} year ${at}`,
          },
        ]
      : []),
    ...(winding ? windingItems(input, winding) : []),
    {
      key: 'prepared',
      group: 'filing',
      title: 'Abschluss aufgestellt',
      before_taxes: false,
      figures: r?.prepared_on ? [{ label: 'Datum', text: r.prepared_on }] : [],
      missing: r?.prepared_on
        ? []
        : ['Trage das Datum ein, an dem der Abschluss unterschrieben wird.'],
      link: PAGE,
      command: enter('resolution'),
    },
    ...(adopted
      ? [
          {
            key: 'adopted',
            group: 'filing' as const,
            title: hasPartners(traits)
              ? 'Abschluss festgestellt'
              : 'Abschluss festgestellt und Ergebnis verwendet',
            before_taxes: false,
            figures: [
              ...(r?.adopted_on
                ? [{ label: 'Datum', text: r.adopted_on }]
                : []),
              ...(hasPartners(traits)
                ? []
                : [
                    {
                      label: 'Auf neue Rechnung',
                      amount: input.carried_forward,
                    },
                  ]),
            ],
            missing: [
              ...(r?.adopted_on
                ? []
                : [
                    traits.capital === 'share_capital_with_partners'
                      ? 'Trage das Datum ein, an dem die Hauptversammlung den Abschluss mit Zustimmung der persönlich haftenden Gesellschafter festgestellt hat (§ 286 Abs. 1 AktG).'
                      : traits.reserve === 'aktg' && !winding
                        ? 'Trage das Datum ein, an dem der Aufsichtsrat den Abschluss gebilligt hat (§ 172 AktG). Über den Bilanzgewinn beschließt die Hauptversammlung (§ 174 AktG).'
                        : traits.publication
                          ? 'Trage das Datum des Beschlusses ein. Ohne Feststellung geht die Hinterlegung nicht.'
                          : 'Trage das Datum des Beschlusses ein.',
                  ]),
              ...(r &&
              r.other_reserves + r.distribution > Math.max(0, input.usable)
                ? ['Der Beschluss verteilt mehr als den Bilanzgewinn.']
                : []),
              ...(r && r.distribution > 0 && !hasOwners(traits)
                ? ['Eine Ausschüttung gibt es bei dieser Form nicht.']
                : []),
              ...(r && r.distribution > 0 && traits.charitable
                ? [
                    'Eine gemeinnützige Körperschaft darf nichts ausschütten (§ 55 Abs. 1 Nr. 1 AO).',
                  ]
                : []),
              ...(r && r.distribution > 0 && winding?.own_years && !winding.ends
                ? [
                    `Vor Ablauf des Sperrjahrs wird nichts verteilt (${windingLaw(traits).block}).`,
                  ]
                : []),
              ...(r && r.distribution > 0 && blocked > 0
                ? [
                    `Von der Ausschüttung sind ${euroText(blocked)} gesperrt (§ 268 Abs. 8 HGB).`,
                  ]
                : []),
            ],
            link: PAGE,
            command: enter('resolution'),
          },
        ]
      : []),
  ];

  return workItems(
    drafts.map((d) => ({
      ...d,
      link: d.link ?? PAGE,
      command: d.command ?? `${base} year ${at}`,
    })),
    facts.items,
  );
}

/** Two fiscal years of one calendar year are told apart by their last day. */
const yearArgument = (p: { year: number; to: string; part?: number }) =>
  `--year ${p.year}${p.part === undefined ? '' : ` --ends-on ${p.to}`}`;

interface WindingLaw {
  opening: string;
  values: string;
  call: string;
  block: string;
  end: string;
}
/** Rules of the winding up per kind of company. */
function windingLaw(t: ClosingTraits): WindingLaw {
  if (t.capital === 'cooperative')
    return {
      opening: '§ 89 Satz 2 GenG',
      values: '',
      call: '§ 82 Abs. 2 GenG',
      block: '§ 90 Abs. 1 GenG',
      end: '',
    };
  if (t.reserve === 'aktg')
    return {
      opening: '§ 270 Abs. 1 und 2 AktG',
      values: '§ 270 Abs. 2 Satz 3 AktG',
      call: '§ 267 AktG',
      block: '§ 272 Abs. 1 AktG',
      end: '§ 273 Abs. 1 AktG',
    };
  if (hasShares(t))
    return {
      opening: '§ 71 Abs. 1 und 2 GmbHG',
      values: '§ 71 Abs. 2 Satz 3 GmbHG',
      call: '§ 65 Abs. 2 GmbHG',
      block: '§ 73 Abs. 1 GmbHG',
      end: '§ 74 Abs. 1 GmbHG',
    };
  if (hasPartners(t) || t.capital === 'owner')
    return {
      opening: '§ 148 Abs. 4 HGB',
      values: '',
      call: '',
      block: '',
      end: '',
    };
  return {
    opening: '',
    values: '',
    call: '§ 50 Abs. 1 BGB',
    block: '§ 51 BGB',
    end: '',
  };
}

/** Winding up of the company: what the books cannot say. */
function windingItems(
  input: WorkListInput,
  winding: NonNullable<ClosingFacts['links']['liquidation']>,
): Draft[] {
  const { facts, statements, opening_statements: opening } = input;
  const law = windingLaw(facts.traits);
  const partners = hasPartners(facts.traits);
  const command = `openfibu closing year ${yearArgument(facts.period)}`;
  const day = winding.from.split('-').reverse().join('.');
  const item = (d: Pick<Draft, 'key' | 'title'> & Partial<Draft>): Draft => ({
    group: 'filing',
    before_taxes: false,
    link: PAGE,
    command,
    ...d,
  });
  const totals = (s: AnnualStatements): ItemFigure[] => [
    { label: 'Bilanzsumme', amount: s.totals.assets },
    { label: 'Eigenkapital', amount: s.equity.total },
  ];
  const result: Draft[] = [];
  if (winding.begins && law.opening)
    result.push(
      item({
        key: 'liquidation_opening',
        title: `Eröffnungsbilanz der Liquidation zum ${day}`,
        figures: opening && winding.own_years ? totals(opening) : [],
        confirm: partners
          ? `Stelle für die Beteiligten eine Bilanz zum ${day} auf (${law.opening}). Die Zahlen stehen unter Berichte, Bilanz.`
          : facts.traits.capital === 'cooperative'
            ? 'Drucken, unterschreiben und offenlegen (§ 89 Satz 2 und 3 GenG).'
            : `Drucken, mit einem kurzen Bericht erläutern, unterschreiben, feststellen lassen und offenlegen (${law.opening}).`,
        ...(partners
          ? {
              link: '/reports?tab=balance',
              command: `openfibu report balance-sheet --as-of ${winding.from}`,
            }
          : {}),
      }),
    );
  if (law.values && facts.assets.length)
    result.push(
      item({
        key: 'liquidation_values',
        group: 'assets',
        title: 'Anlagen auf den Verkauf geprüft',
        confirm: `Was bald verkauft oder nicht mehr gebraucht wird, zählt höchstens mit dem Wert, den es noch bringt (${law.values}).`,
        link: '/bookkeeping?tab=assets',
        command: 'openfibu assets',
        before_taxes: true,
      }),
    );
  if (law.call)
    result.push(
      item({
        key: 'liquidation_creditors',
        title: winding.ends
          ? 'Schulden bezahlt und Sperrjahr abgelaufen'
          : 'Gläubiger aufgerufen',
        confirm: winding.ends
          ? `Verteilt wird erst ein Jahr nach dem Aufruf der Gläubiger und nach Zahlung der Schulden (${law.block}).`
          : `Der Aufruf muss veröffentlicht sein (${law.call}). Schreibe das Datum dazu. Verteilt wird frühestens ein Jahr danach (${law.block}).`,
      }),
    );
  if (winding.ends)
    result.push(
      item({
        key: 'liquidation_end',
        title: 'Liquidation abgeschlossen',
        figures: totals(statements),
        confirm: partners
          ? `Stelle für die Beteiligten die Schlussbilanz auf und verteile den Rest nach den Kapitalanteilen (§ 148 Abs. 4 und 8 HGB).`
          : [
              'Lege die Schlussrechnung.',
              ...(law.end
                ? [`Melde das Ende zum Handelsregister an (${law.end}).`]
                : []),
              'Bücher und Belege werden weiter aufbewahrt.',
            ].join(' '),
      }),
    );
  // § 18 Abs. 3 Satz 2, § 16 Abs. 3 UStG: a year that ends early.
  const last = winding.ended_on?.slice(0, 4);
  if (
    winding.ends &&
    facts.vat_status === 'regular' &&
    last !== undefined &&
    String(facts.links.vat?.year) !== last
  )
    result.push(
      item({
        key: 'liquidation_vat',
        title: `Letzte Umsatzsteuererklärung für ${last}`,
        confirm:
          'Für das angefangene Kalenderjahr gibt es eine eigene Erklärung. Sie ist einen Monat nach dem Ende fällig (§ 16 Abs. 3, § 18 Abs. 3 UStG).',
        link: '/reports?tab=ustva',
        command: `openfibu ustva preview --month ${last}-Q4`,
      }),
    );
  return result;
}

/** Low-value assets written off at once must be in the register, § 6 Abs. 2
 * Satz 4 EStG. Up to 250 euros no register is needed: they can go to 6845,
 * whose delivered name does not say so. */
function lowValueGap(facts: ClosingFacts): string[] {
  const booked = facts.balances
    .filter((a) => a.number === '6260')
    .reduce((sum, a) => sum + a.closing - a.opening, 0);
  const listed = facts.assets
    .filter((a) => a.account === '670')
    .reduce((sum, a) => sum + a.depreciation_year, 0);
  return booked === listed
    ? []
    : [
        `Auf 6260 stehen ${euroText(booked)} für geringwertige Güter, das Anlagenverzeichnis kennt davon ${euroText(listed)}. Storniere die direkte Buchung, buche den Kauf auf 670 und lege die Anlage an. Bis 250 € netto braucht es kein Verzeichnis (§ 6 Abs. 2 EStG): Buche solche Käufe auf 6845 und wähle im Jahresabschluss „Werkzeuge und Kleingeräte“.`,
      ];
}

/** Other payments of the owners, § 272 Abs. 2 Nr. 4 HGB (2928). */
const freeCapitalReserve = (facts: ClosingFacts) =>
  -facts.balances
    .filter((a) => a.number === '2928')
    .reduce((sum, a) => sum + a.closing, 0) || 0;

/** What the use of the result gave every partner. */
export const bookedShares = (
  facts: Pick<ClosingFacts, 'capital_movements'>,
): Map<string, number> => {
  const shares = new Map<string, number>();
  for (const m of facts.capital_movements)
    if (m.owner) shares.set(m.owner, (shares.get(m.owner) ?? 0) + m.result);
  return shares;
};

function remunerationGap(
  facts: ClosingFacts,
  partners: readonly PartnerIncome[],
): string[] {
  const booked = facts.balances
    .filter((a) => a.number === '6028')
    .reduce((sum, a) => sum + a.closing - a.opening, 0);
  // The split carries on the fiscal years before in the same assessment.
  const split =
    partners.reduce((sum, p) => sum + p.remuneration, 0) -
    (facts.earlier?.partner_income ?? []).reduce(
      (sum, p) => sum + p.remuneration,
      0,
    );
  return booked === split
    ? []
    : [
        `Auf 6028 stehen ${euroText(booked)}, verteilt sind ${euroText(split)}.`,
      ];
}

/** Who has to act when the capital is used up. */
function lossDuty(t: ClosingTraits): string {
  if (t.capital === 'owner' || (hasPartners(t) && !t.no_natural_full_partner))
    return 'Das Kapital ist negativ. Prüfe, ob alle Rechnungen bezahlt werden können.';
  if (hasPartners(t))
    return 'Prüfe sofort die Zahlungsfähigkeit. Weil kein Mensch voll haftet, gilt die Pflicht zum Insolvenzantrag (§ 15a Abs. 1 Satz 3 InsO).';
  if (t.reserve === 'aktg')
    return 'Der Vorstand muss die Hauptversammlung einberufen (§ 92 AktG) und die Zahlungsfähigkeit prüfen (§ 15a InsO).';
  if (t.capital === 'cooperative')
    return 'Der Vorstand muss die Generalversammlung einberufen (§ 33 Abs. 3 GenG) und die Zahlungsfähigkeit prüfen (§ 15a InsO).';
  if (t.capital === 'association' || t.capital === 'foundation')
    return 'Der Vorstand muss die Zahlungsfähigkeit prüfen (§ 42 Abs. 2 BGB).';
  return 'Die Geschäftsführung muss sofort handeln: Gesellschafter einberufen (§ 49 Abs. 3, § 5a Abs. 4 GmbHG) und die Zahlungsfähigkeit prüfen (§ 15a InsO).';
}

/** Only a hint: the audit happens outside. null: no duty by the figures. */
function needsAudit(input: WorkListInput): string | null {
  const { traits } = input.facts;
  if (traits.foreign) return null;
  if (traits.capital === 'cooperative') {
    const { size_total, revenue } = input.statements.totals;
    if (size_total > 1_500_000 * EUR && revenue > 3_000_000 * EUR)
      return 'Der Prüfungsverband prüft auch den Jahresabschluss (§ 53 Abs. 2 GenG). Lass ihn vor der Generalversammlung prüfen.';
    return size_total > 2_000_000 * EUR
      ? 'Der Prüfungsverband prüft die Genossenschaft jedes Jahr (§ 53 Abs. 1 GenG).'
      : 'Der Prüfungsverband prüft die Genossenschaft mindestens in jedem zweiten Geschäftsjahr (§ 53 Abs. 1 GenG).';
  }
  return input.size?.class === 'medium' || input.size?.class === 'large'
    ? 'Ab mittlerer Größe muss ein Abschlussprüfer den Abschluss prüfen. Ohne Prüfung kann er nicht festgestellt werden (§ 316 Abs. 1 HGB).'
    : null;
}
