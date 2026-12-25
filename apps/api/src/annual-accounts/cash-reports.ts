import {
  deDate,
  type ReportDocument,
  type ReportSection,
} from '../common/report-output';
import type { AssetScheduleRow } from './asset-schedule';
import type { CashFacts, NamedReport } from './cash-closing';
import type { CashProfit, PartnerResult } from './cash-profit';
import type { ClosingCompany, ClosingPeriod } from './closing';
import { amountOf, detailKey, textOf, yesNo, type Answers } from './questions';
import type { BodyFacts, SeparateIncome } from './separate-income';

/** Papers that stay with the company or go to its members. */
export function cashReports(
  facts: Pick<CashFacts, 'overview' | 'charity' | 'community' | 'body'>,
  closing: {
    period: ClosingPeriod;
    company: ClosingCompany;
    profit: CashProfit | null;
    asset_schedule: { rows: AssetScheduleRow[]; total: AssetScheduleRow };
    partners: PartnerResult[];
    answers: Answers;
    separate?: SeparateIncome;
  },
): NamedReport[] {
  const { period, company, asset_schedule, partners, answers } = closing;
  const { overview, charity, community, body } = facts;
  const base = {
    issuer: company.name,
    subtitle: `${deDate(period.from)} bis ${deDate(period.to)}, alle Beträge in Euro`,
  };
  const reports: NamedReport[] = [];
  if (charity) {
    reports.push({
      name: 'kassenbericht.pdf',
      label: 'Kassenbericht zum Unterschreiben',
      report: {
        ...charity.report,
        sections: [
          ...charity.report.sections,
          {
            heading: 'Unterschriften',
            columns: ['Name', 'Datum und Unterschrift'],
            rows: [
              ...(company.managers.length ? company.managers : ['Vorstand']),
              'Kassenprüfer',
              'Kassenprüfer',
            ].map((name) => ({ cells: [name, ''] })),
          },
        ],
      },
    });
    const members = answers.member_count;
    const year = charity.years.find((y) => y.year === period.year);
    reports.push({
      name: 'taetigkeitsbericht.pdf',
      label: 'Tätigkeitsbericht mit Zahlen',
      report: {
        ...base,
        title: `Tätigkeitsbericht ${period.year}`,
        sections: [
          {
            heading: 'Satzungszweck',
            note: charity.purposes,
            columns: ['Tätigkeiten im Jahr'],
            rows: textOf(answers, 'activities')
              .split(/\n+/)
              .map((line) => ({ cells: [line] })),
          },
          {
            heading: 'Zahlen',
            columns: ['Angabe', 'Wert'],
            rows: [
              ...(typeof members === 'number' && members > 0
                ? [{ cells: ['Mitglieder am Jahresende', String(members)] }]
                : []),
              ...charity.spheres.flatMap((s) => [
                { cells: [`${s.label}: Einnahmen`, s.income] },
                { cells: [`${s.label}: Ausgaben`, s.expense] },
              ]),
              {
                cells: ['Einnahmen gesamt', year?.income ?? 0],
                strong: true,
              },
            ],
          },
          {
            heading: 'Rücklagen am Jahresende',
            columns: ['Rücklage', 'Betrag'],
            rows: charity.reserves.length
              ? charity.reserves.map((r) => ({
                  cells: [`${r.label} (${r.basis})`, r.amount],
                }))
              : [{ cells: ['Keine', 0] }],
          },
        ],
      },
    });
  }
  if (body) reports.push(...bodyReports(body, closing, base));
  if (community) reports.push(...community.reports);
  if (overview) {
    const part = (
      heading: string,
      list: Array<{ account: string; name: string; amount: number }>,
    ): ReportSection[] =>
      list.length
        ? [
            {
              heading,
              columns: ['Konto', 'Betrag'],
              rows: [
                ...list.map((a) => ({
                  cells: [
                    /^\d/.test(a.account) ? `${a.account} ${a.name}` : a.name,
                    a.amount,
                  ],
                })),
                {
                  cells: ['Summe', list.reduce((n, a) => n + a.amount, 0)],
                  strong: true,
                },
              ],
            },
          ]
        : [];
    reports.push({
      name: 'kontennachweis.pdf',
      label: 'Einnahmen und Ausgaben je Konto',
      report: {
        ...base,
        title: `Einnahmen und Ausgaben ${period.year}`,
        sections: [
          ...part('Einnahmen', overview.income),
          ...part('Ausgaben', overview.expense),
          ...part('Umsatzsteuer', overview.other),
          {
            heading: 'Ergebnis der Buchungen',
            columns: ['', 'Betrag'],
            rows: [
              {
                cells: [
                  'Einnahmen weniger Ausgaben',
                  [
                    ...overview.income,
                    ...overview.expense,
                    ...overview.other,
                  ].reduce((n, a) => n + a.amount, 0),
                ],
                strong: true,
              },
            ],
          },
        ],
      },
    });
  }
  if (asset_schedule.rows.length)
    reports.push({
      name: 'anlageverzeichnis.pdf',
      label: 'Anlageverzeichnis',
      report: {
        ...base,
        title: `Anlageverzeichnis ${period.year}`,
        sections: [
          {
            heading: 'Je Konto',
            columns: [
              'Konto',
              'Kosten Anfang',
              'Zugänge',
              'Abgänge',
              'AfA im Jahr',
              'Buchwert Ende',
            ],
            rows: [...asset_schedule.rows, asset_schedule.total].map((r) => ({
              cells: [
                [r.account, r.name].filter(Boolean).join(' '),
                r.cost_start,
                r.additions,
                r.disposals,
                r.depreciation_year,
                r.book_value_end,
              ],
              strong: r === asset_schedule.total,
            })),
          },
        ],
      },
    });
  if (partners.length)
    reports.push({
      name: 'gewinnverteilung.pdf',
      label: 'Verteilung des Gewinns',
      report: {
        ...base,
        title: `Verteilung des Gewinns ${period.year}`,
        sections: [
          {
            heading: 'Je Beteiligtem',
            columns: ['Name', 'Vorab', 'Anteil', 'Eigenes Ergebnis', 'Gesamt'],
            rows: [
              ...partners.map((p) => ({
                cells: [p.name, p.prior, p.share, p.special, p.total],
              })),
              {
                cells: [
                  'Summe',
                  ...(['prior', 'share', 'special', 'total'] as const).map(
                    (key) => partners.reduce((n, p) => n + p[key], 0),
                  ),
                ],
                strong: true,
              },
            ],
          },
        ],
      },
    });
  return reports;
}

/** Account to the members or yearly accounts of the foundation, and how the
 * kinds of income were worked out. */
function bodyReports(
  body: BodyFacts,
  {
    company,
    period,
    answers,
    profit,
    separate,
  }: Parameters<typeof cashReports>[1],
  base: Pick<ReportDocument, 'issuer' | 'subtitle'>,
): NamedReport[] {
  const endowment = body.endowment ?? amountOf(answers, 'endowment_amount');
  const reduced = yesNo(answers, 'endowment_reduced');
  const foundation: ReportSection[] = body.members
    ? []
    : [
        {
          heading: 'Grundstockvermögen (§ 83c BGB)',
          columns: ['Posten', 'Betrag'],
          rows: [
            { cells: ['Grundstockvermögen', endowment ?? 0] },
            { cells: ['Umschichtungsrücklage', body.exchange_reserve] },
            {
              cells: [
                'Übriges Vermögen',
                body.net_assets - (endowment ?? 0) - body.exchange_reserve,
              ],
            },
            { cells: ['Reinvermögen', body.net_assets], strong: true },
          ],
          note:
            reduced === true
              ? `Das Grundstockvermögen ist kleiner geworden. ${textOf(answers, detailKey('endowment_reduced'))}`
              : reduced === false
                ? 'Das Grundstockvermögen ist erhalten.'
                : undefined,
        },
        {
          heading: 'Erfüllung des Stiftungszwecks',
          columns: ['Tätigkeiten im Jahr'],
          rows: textOf(answers, 'purpose_report')
            .split(/\n+/)
            .map((line) => ({ cells: [line] })),
        },
      ];
  const reports: NamedReport[] = [
    {
      name: body.members ? 'rechenschaftsbericht.pdf' : 'jahresrechnung.pdf',
      label: `${body.members ? 'Rechenschaftsbericht' : 'Jahresrechnung'} zum Unterschreiben`,
      report: {
        ...body.report,
        sections: [
          ...body.report.sections,
          ...foundation,
          {
            heading: 'Unterschriften',
            columns: ['Name', 'Datum und Unterschrift'],
            rows: [
              ...(company.managers.length ? company.managers : ['Vorstand']),
              ...(body.members ? ['Kassenprüfer'] : []),
            ].map((name) => ({ cells: [name, ''] })),
          },
        ],
      },
    },
  ];
  if (!separate) return reports;
  const { capital, rental, other } = separate;
  const part = (
    heading: string,
    applies: boolean,
    rows: Array<[string, number]>,
    result: [string, number],
  ): ReportSection[] =>
    applies
      ? [
          {
            heading,
            columns: ['Posten', 'Betrag'],
            rows: [
              ...rows.map((cells) => ({ cells })),
              { cells: result, strong: true },
            ],
          },
        ]
      : [];
  const sections = [
    ...part(
      'Wirtschaftlicher Betrieb (§ 15 EStG)',
      body.business && !!profit,
      [
        ['Betriebseinnahmen', profit?.income ?? 0],
        ['Betriebsausgaben', -(profit?.expenses ?? 0) || 0],
      ],
      ['Überschuss', profit?.surplus ?? 0],
    ),
    ...part(
      'Kapitalvermögen (§ 20 EStG)',
      capital.gross !== 0,
      [
        ['Zinsen', capital.gross],
        ['Sparer-Pauschbetrag', -capital.allowance || 0],
      ],
      ['Einkünfte', capital.income],
    ),
    ...part(
      'Vermietung und Verpachtung (§ 21 EStG)',
      rental.gross !== 0,
      [
        ['Miete und Pacht', rental.gross],
        ['Kosten', -rental.costs || 0],
        ['Abschreibung', -rental.depreciation || 0],
      ],
      ['Einkünfte', rental.income],
    ),
    ...part(
      'Sonstige Einkünfte (§ 22 Nr. 3 EStG)',
      other.gross !== 0,
      [['Überschuss', other.result]],
      ['Einkünfte', other.income],
    ),
    ...(body.fees
      ? part(
          'Bleibt außer Ansatz (§ 8 Abs. 5 KStG)',
          true,
          [],
          ['Mitgliedsbeiträge', body.fees],
        )
      : []),
  ];
  if (sections.length)
    reports.push({
      name: 'einkuenfte.pdf',
      label: 'Einkünfte je Art',
      report: { ...base, title: `Einkünfte ${period.year}`, sections },
    });
  return reports;
}
