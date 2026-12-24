import { createHash } from 'node:crypto';
import type { ClosingFacts, EvaluatedQuestion } from './closing';
import type { EBilanzFiles } from './ebilanz';
import type { VatYear } from './forms';
import type { BookingProposal } from './proposals';
import type { AnnualStatements, SizeClass, StatementIssue } from './statements';
import type { TaxResult } from './taxes';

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
  reserve: { required: number; booked: number } | null;
  size: { class: SizeClass; employees: number } | null;
  questions: readonly EvaluatedQuestion[];
  ebilanz: EBilanzFiles;
  vat: VatYear | null;
  carried_forward: number;
  reserve_added: number;
  proposals: readonly BookingProposal[];
}

const EUR = 10_000;
const fingerprint = (key: string, figures: readonly ItemFigure[]) =>
  createHash('sha256')
    .update(
      JSON.stringify([key, figures.map((f) => [f.label, f.amount, f.text])]),
    )
    .digest('hex');

interface Draft {
  key: string;
  group: ItemGroup;
  title: string;
  figures?: ItemFigure[];
  link?: string;
  command?: string;
  before_taxes?: boolean;
  /** Reason why the point does not apply to this year. */
  skip?: string | null;
  /** Facts from the books that must be settled first. */
  missing?: string[];
  /** Question for the person; without it the books decide alone. */
  confirm?: string;
}

const JOURNAL = '/bookkeeping?tab=journal';
const PAGE = '/bookkeeping?tab=closing';

export function buildWorkList(input: WorkListInput): WorkItem[] {
  const { facts, statements, taxes } = input;
  const { period } = facts;
  const y = period.year;
  const base = 'openfibu closing';
  const trial = `openfibu report trial-balance --as-of ${period.to}`;
  const enter = (kind: string) => `${base} input --year ${y} --kind ${kind}`;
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
  const halfLost =
    equity.deficit > 0 ||
    equity.total * 2 < equity.subscribed - equity.uncalled;
  const vatTurnover = input.vat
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

  const drafts: Draft[] = [
    {
      key: 'company',
      group: 'check',
      title: 'Firmendaten vollständig',
      missing: facts.company_issues.map((i) => i.message),
      link: '/settings/company',
      command: `${base} year --year ${y}`,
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
      ],
      confirm:
        'Prüfe jeden offenen Posten: bezahlt, doppelt oder nicht mehr einzutreiben? Neue Rechnungen des Folgejahres für Leistungen aus diesem Jahr gehören dazu.',
      link: '/invoices',
      command: 'openfibu open-items',
    },
    {
      key: 'payroll',
      group: 'check',
      title: 'Löhne abgestimmt',
      skip: movements(6000, 6199).length ? null : 'Keine Löhne gebucht.',
      figures: [...movements(6000, 6199), ...accounts(3720, 3759)],
      confirm:
        'Vergleiche das Lohnjournal mit dem Aufwand und den offenen Abgaben.',
      link: JOURNAL,
      command: trial,
    },
    {
      key: 'capital',
      group: 'check',
      title: 'Stammkapital stimmt',
      figures: [
        { label: 'Gebuchtes Stammkapital', amount: equity.subscribed },
        ...(equity.uncalled
          ? [{ label: 'Nicht eingefordert', amount: equity.uncalled }]
          : []),
        ...(balance(1298)
          ? [{ label: 'Noch nicht eingezahlt', amount: balance(1298) }]
          : []),
      ],
      missing:
        facts.share_capital === null
          ? ['Das Stammkapital fehlt in den Firmendaten.']
          : facts.share_capital !== equity.subscribed
            ? [
                'Das gebuchte Stammkapital ist nicht gleich dem Stammkapital in den Firmendaten.',
              ]
            : [],
      link: '/settings/company',
      command: `${base} year --year ${y}`,
    },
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
        ...(input.vat?.advance == null
          ? []
          : [{ label: 'Angemeldet im Jahr', amount: input.vat.advance }]),
      ],
      missing: facts.vat ? facts.vat_issues.map((i) => i.message) : [],
      confirm:
        Math.abs(turnoverGap) >= EUR
          ? 'Der Umsatz in GuV und Umsatzsteuer ist verschieden. Kläre den Unterschied und schreibe den Grund dazu.'
          : 'Der offene Betrag auf den Umsatzsteuerkonten muss zu den letzten Voranmeldungen passen.',
      link: '/reports?tab=ustva',
      command: `openfibu ustva preview --month ${y}-Q4`,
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
              'Trage ein, was für das nächste Jahr bezahlt oder eingenommen wurde. Gab es nichts, speichere eine leere Liste.',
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
      command: `${base} proposals --year ${y}`,
    },
    {
      key: 'asset_additions',
      group: 'assets',
      title: 'Größere Käufe stehen im Anlagevermögen',
      figures: [...movements(6260, 6269), ...movements(6845)],
      confirm:
        'Über 800 € netto wird aktiviert und abgeschrieben (§ 6 Abs. 2 EStG). Prüfe auch die übrigen Kosten.',
      link: '/bookkeeping?tab=assets',
      command: 'openfibu assets',
    },
    {
      key: 'depreciation',
      group: 'assets',
      title: 'Abschreibungen gebucht',
      skip: facts.assets.length ? null : 'Kein Anlagevermögen.',
      figures: movements(6200, 6269),
      missing: [
        ...facts.assets_pending.map(
          (a) => `Abschreibung ${a.years.join(', ')} buchen: ${a.name}`,
        ),
        ...facts.asset_issues,
      ],
      link: '/bookkeeping?tab=assets',
      command: `openfibu asset depreciate --year ${y} --id <anlage>`,
    },
    {
      key: 'shareholder_accounts',
      group: 'shareholder',
      title: 'Konten der Gesellschafter geklärt',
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
    {
      key: 'shareholder_questions',
      group: 'shareholder',
      title: 'Fragen zu Gesellschaftern beantwortet',
      missing: open(['shareholders']),
      link: PAGE,
      command: `${base} questions --year ${y}`,
    },
    {
      key: 'questions',
      group: 'taxes',
      title: 'Fragen zum Jahr beantwortet',
      missing: open(['company', 'year', 'taxes', 'notes']),
      link: PAGE,
      command: `${base} questions --year ${y}`,
    },
    {
      key: 'tax_adjustments',
      group: 'taxes',
      title: 'Abweichungen zur Steuerbilanz geklärt',
      missing:
        facts.adjustments === null
          ? [
              'Trage Abweichungen ein. Sind Handels- und Steuerbilanz gleich, speichere eine leere Liste.',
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
        { label: 'Gewerbesteuer', amount: taxes.trade.tax ?? 0 },
        { label: 'Körperschaftsteuer', amount: taxes.corporate.tax },
        { label: 'Solidaritätszuschlag', amount: taxes.solidarity.tax },
      ],
      missing: [...taxes.missing.map((m) => m.message), ...proposed('taxes')],
      link: PAGE,
      command: `${base} proposals --year ${y}`,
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
                ? 'Kein Jahresüberschuss nach Abzug des Verlustvortrags.'
                : null,
            figures: [
              { label: 'Mindestens', amount: input.reserve.required },
              { label: 'Gebucht', amount: input.reserve.booked },
            ],
            missing: [
              ...proposed('reserve'),
              ...(input.reserve.required > 0 &&
              input.reserve.booked > input.reserve.required
                ? [
                    'Es ist mehr gebucht als vorgeschrieben. Bitte die Buchung berichtigen.',
                  ]
                : []),
            ],
            link: PAGE,
            command: `${base} proposals --year ${y}`,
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
                : 'Mehr als die Hälfte des Stammkapitals ist verloren',
            before_taxes: false,
            figures: [{ label: 'Eigenkapital', amount: equity.total }],
            confirm:
              'Die Geschäftsführung muss sofort handeln: Gesellschafter einberufen (§ 49 Abs. 3, § 5a Abs. 4 GmbHG) und die Zahlungsfähigkeit prüfen (§ 15a InsO).',
            link: PAGE,
            command: `${base} year --year ${y}`,
          },
        ]
      : []),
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
    {
      key: 'adopted',
      group: 'filing',
      title: 'Abschluss festgestellt und Ergebnis verwendet',
      before_taxes: false,
      figures: [
        ...(r?.adopted_on ? [{ label: 'Datum', text: r.adopted_on }] : []),
        { label: 'Auf neue Rechnung', amount: input.carried_forward },
      ],
      missing: [
        ...(r?.adopted_on
          ? []
          : [
              'Trage das Datum des Beschlusses ein. Ohne Feststellung geht die Hinterlegung nicht.',
            ]),
        ...(r &&
        r.other_reserves + r.distribution > Math.max(0, equity.balance_profit)
          ? ['Der Beschluss verteilt mehr als den Bilanzgewinn.']
          : []),
      ],
      link: PAGE,
      command: enter('resolution'),
    },
  ];

  const stored = new Map(facts.items.map((i) => [i.key, i]));
  return drafts.map((d): WorkItem => {
    const figures = d.figures ?? [];
    const print = fingerprint(d.key, figures);
    const saved = stored.get(d.key);
    const missing = [...(d.missing ?? [])];
    const matches = saved?.status !== 'open' && saved?.confirmed === print;
    const changed =
      !!d.confirm && !!saved && saved.status !== 'open' && !matches;
    const skipped =
      d.skip ??
      // A person may say that a judgement does not apply, never that a
      // difference in the books does not matter.
      (d.confirm && matches && saved?.status === 'not_applicable'
        ? saved.reason
        : null);
    if (d.confirm && !matches) missing.push(d.confirm);
    const status = skipped
      ? d.missing?.length
        ? 'open'
        : 'not_applicable'
      : missing.length
        ? 'open'
        : 'done';
    return {
      key: d.key,
      group: d.group,
      title: d.title,
      check: d.confirm ? 'person' : 'books',
      status,
      missing: status === 'open' ? missing : [],
      reason:
        status === 'not_applicable'
          ? (skipped ?? '')
          : status === 'done'
            ? (saved?.reason ?? '')
            : '',
      changed,
      figures,
      fingerprint: print,
      link: d.link ?? PAGE,
      command: d.command ?? `${base} year --year ${y}`,
      before_taxes: d.before_taxes ?? true,
    };
  });
}
