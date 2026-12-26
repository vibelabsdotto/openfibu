import type { CashFacts } from './cash-closing';
import {
  ASSET_GROUPS,
  type AssetRegister,
  type CashProfit,
  type PartnerResult,
} from './cash-profit';
import type { EvaluatedQuestion } from './closing';
import type { VatYear } from './forms';
import { beneficiaryTax, type SeparateIncome } from './separate-income';
import { amountOf, textOf } from './questions';
import type { TaxMissing, TaxResult } from './taxes';
import {
  companyCommand,
  pendingDepreciation,
  workItems,
  type WorkDraft,
} from './work-items';
import type { ItemFigure, ItemGroup, WorkItem } from './worklist';

/** Work list of a year without a balance sheet. */
export const CASH_ITEM_GROUPS: Record<ItemGroup, string> = {
  check: 'Abstimmen',
  cutoff: 'Dem richtigen Jahr zuordnen',
  assets: 'Anlagen',
  shareholder: 'Beteiligte und Privates',
  taxes: 'Fragen und Steuern',
  filing: 'Bericht und Beschluss',
};

const JOURNAL = '/bookkeeping?tab=journal';
const PAGE = '/bookkeeping?tab=closing';

export function cashWorkList(input: {
  facts: CashFacts;
  profit: CashProfit | null;
  register: AssetRegister;
  shares: readonly PartnerResult[];
  taxes: TaxResult | null;
  trade: boolean;
  questions: readonly EvaluatedQuestion[];
  vat: VatYear | null;
  issues: readonly TaxMissing[];
  separate?: SeparateIncome;
}): WorkItem[] {
  const { facts, profit, taxes } = input;
  const { period, rules, charity, community, body } = facts;
  const y = period.year;
  const base = 'openfibu closing';
  const enter = (kind: string) => `${base} input --year ${y} --kind ${kind}`;
  const trial = `openfibu report trial-balance --as-of ${period.to}`;
  const issue = (...codes: string[]) =>
    input.issues
      .filter((i) => codes.some((c) => i.code.startsWith(c)))
      .map((i) => i.message);
  const count = (i: { message: string; count: number }) =>
    i.count > 1 ? `${i.message} (${i.count}×)` : i.message;
  const line = (n: number) =>
    profit?.lines.find((l) => l.line === n)?.amount ?? 0;
  const drafts: WorkDraft[] = [];
  const add = (
    draft: Omit<WorkDraft, 'link' | 'command'> &
      Partial<Pick<WorkDraft, 'link' | 'command'>>,
  ) =>
    drafts.push({
      link: PAGE,
      command: `${base} year --year ${y}`,
      ...draft,
    });

  add({
    key: 'company',
    group: 'check',
    title: 'Firmendaten vollständig',
    missing: facts.company_issues.map((i) => i.message),
    link: '/settings/company',
    command: companyCommand(facts.company_issues),
  });
  add({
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
      ...facts.source_issues.map(count),
      ...(facts.foreign_currency
        ? [
            `${facts.foreign_currency} Buchungen in fremder Währung sind nicht in Euro bewertet.`,
          ]
        : []),
    ],
    link: facts.drafts ? '/bookkeeping?tab=months' : JOURNAL,
    command: facts.drafts
      ? 'openfibu period overview'
      : 'openfibu booking controls',
  });
  add({
    key: 'bank',
    group: 'check',
    title: 'Bank und Kasse stimmen mit den Auszügen',
    figures: facts.banks,
    skip: facts.banks.length ? null : 'Kein Geldkonto mit Bestand.',
    confirm:
      'Vergleiche jeden Saldo mit dem Kontoauszug zum Jahresende, auch bei PayPal, Stripe und Karten.',
    link: '/transactions',
    command: trial,
  });
  if (facts.euer)
    add({
      key: 'accounts',
      group: 'check',
      title: 'Jedes Konto steht in der Anlage EÜR',
      missing: [
        ...issue('euer_year', 'euer_accounts'),
        ...(facts.euer.form?.notes ?? []),
      ],
      link: '/reports?tab=euer',
      command: `openfibu euer --year ${y}`,
    });
  if (rules.income_tax !== 'none' || facts.vat_status === 'regular')
    add({
      key: 'vat',
      group: 'check',
      title: 'Umsatzsteuer abgestimmt',
      skip:
        facts.vat_status === 'regular' ? null : 'Keine Umsatzsteuer geführt.',
      figures: input.vat
        ? [
            {
              label: 'Umsatz laut Umsatzsteuer',
              amount:
                input.vat.basis_19 +
                input.vat.basis_7 +
                input.vat.eu_b2b_services +
                (input.vat.exempt_rent ?? 0) +
                (input.vat.exempt_interest ?? 0),
            },
            ...(input.vat.advance === null
              ? []
              : [{ label: 'Angemeldet im Jahr', amount: input.vat.advance }]),
          ]
        : [],
      missing: facts.vat ? facts.vat_issues.map((i) => i.message) : [],
      confirm:
        facts.vat_method === 'soll'
          ? 'Vergleiche den Umsatz mit deinen Rechnungen des Jahres. In der Anlage EÜR zählen nur bezahlte.'
          : 'Vergleiche den Umsatz mit den bezahlten Rechnungen des Jahres.',
      link: '/reports?tab=ustva',
      command: `openfibu ustva preview --month ${y}-Q4`,
    });
  if (facts.euer) {
    const days = facts.euer.ten_days;
    add({
      key: 'turn_of_year',
      group: 'cutoff',
      title: 'Zahlungen um den Jahreswechsel zugeordnet',
      figures: days.map((d) => ({
        label: `Umsatzsteuer vom ${d.date.split('-').reverse().join('.')}`,
        amount: d.amount,
      })),
      confirm:
        'Regelmäßige Zahlungen, die in den zehn Tagen vor oder nach Neujahr fällig waren und bezahlt wurden, zählen zum Jahr, in das sie gehören (§ 11 EStG).',
      link: PAGE,
      command: enter('euer_lines'),
    });
  }
  if (facts.euer) {
    const counted = line(20) + line(21);
    add({
      key: 'euer_lines',
      group: 'cutoff',
      title: 'Angaben ohne Zahlung eingetragen',
      figures: (profit?.adjustments ?? []).map((a) => ({
        label: a.label,
        amount: a.amount,
      })),
      missing: [
        ...issue('euer_entries', 'interest_4a'),
        ...(facts.private_use_booked !== counted &&
        facts.private_use_booked !== 0
          ? [
              'Die private Nutzung ist auf Konten gebucht, aber nicht mit demselben Betrag eingetragen.',
            ]
          : []),
      ],
      command: enter('euer_lines'),
    });
    add({
      key: 'asset_additions',
      group: 'assets',
      title: 'Größere Käufe stehen im Anlagevermögen',
      figures: facts.low_value,
      missing: facts.asset_gaps,
      confirm:
        'Über 800 € netto wird abgeschrieben (§ 6 Abs. 2 EStG). Prüfe auch die übrigen Kosten.',
      link: '/bookkeeping?tab=assets',
      command: 'openfibu assets',
    });
  }
  if (facts.assets.length || facts.assets_pending.length)
    add({
      key: 'depreciation',
      group: 'assets',
      title: 'Abschreibungen gebucht',
      figures: input.register.groups.map((g) => ({
        label: ASSET_GROUPS[g.group],
        amount: g.depreciation,
      })),
      missing: [
        ...facts.assets_pending.flatMap(pendingDepreciation),
        ...facts.asset_issues,
        ...issue('asset_groups', 'depreciation_mismatch'),
      ],
      link: '/bookkeeping?tab=assets',
      command: `openfibu asset depreciate --year ${y} --id <anlage>`,
    });
  if (rules.income_tax === 'owner' || rules.income_tax === 'partners')
    add({
      key: 'private',
      group: 'shareholder',
      title: 'Privates ist getrennt',
      figures: [
        { label: 'Entnahmen', amount: facts.withdrawals },
        { label: 'Einlagen', amount: facts.contributions },
      ],
      confirm:
        'Private Zahlungen gehören auf die Privatkonten, nicht in die Kosten. Auch Einkommensteuer und Krankenkasse sind privat.',
      link: JOURNAL,
      command: trial,
    });
  if (rules.income_tax === 'partners')
    add({
      key: 'partner_split',
      group: 'shareholder',
      title: 'Gewinn auf die Beteiligten verteilt',
      figures: input.shares.map((p): ItemFigure => ({
        label: p.name,
        amount: p.total,
      })),
      missing: [
        ...(facts.partners.length ? [] : ['Die Beteiligten fehlen.']),
        ...issue('partner_'),
      ],
      confirm:
        'Prüfe die Verteilung mit dem Gesellschaftsvertrag. Vorab-Beträge und eigene Einnahmen oder Kosten der Beteiligten kannst du eintragen.',
      command: enter('partner_amounts'),
    });
  if (charity) {
    const year = charity.years.find((x) => x.year === y);
    add({
      key: 'spheres',
      group: 'check',
      title: 'Jede Buchung hat einen Bereich',
      missing: year?.unassigned
        ? [
            year.unassigned === 1
              ? 'Eine Buchung ist keinem Bereich zugeordnet.'
              : `${year.unassigned} Buchungen sind keinem Bereich zugeordnet.`,
          ]
        : [],
      figures: charity.spheres.map((s) => ({
        label: s.label,
        amount: s.income - s.expense,
      })),
      link: '/nonprofit',
      command: `openfibu sphere bookings --year ${y}`,
    });
    add({
      key: 'reserves',
      group: 'taxes',
      title: 'Rücklagen und Mittelverwendung geprüft',
      figures: charity.reserves.map((r) => ({
        label: r.label,
        amount: r.amount,
      })),
      missing: [
        ...(charity.free_reserve_exceeded
          ? ['Die freie Rücklage liegt über dem Höchstbetrag.']
          : []),
        ...(charity.overdue_plans
          ? [
              'Der Zeitplan einer Rücklage ist abgelaufen. Löse sie auf oder plane neu.',
            ]
          : []),
        ...(charity.overdue_funds
          ? [
              'Es gibt Mittel, die schon ausgegeben sein müssten (§ 55 Abs. 1 Nr. 5 AO).',
            ]
          : []),
      ],
      confirm: charity.funds_exempt
        ? 'Stimmen die Rücklagen mit den Beschlüssen überein? Eine Frist für den Rest gibt es bei euren Einnahmen nicht.'
        : 'Stimmen die Rücklagen mit den Beschlüssen überein? Was übrig ist, muss in den nächsten zwei Jahren ausgegeben werden.',
      link: '/nonprofit',
      command: `openfibu reserves --year ${y}`,
    });
  }
  const { separate } = input;
  if (body && separate) {
    const questions = `${base} questions --year ${y}`;
    add({
      key: 'body',
      group: 'check',
      title: 'Voraussetzungen geprüft',
      missing: issue('unsupported:'),
      command: questions,
    });
    add({
      key: 'spheres',
      group: 'check',
      title: 'Jede Buchung hat einen Bereich',
      missing: issue('spheres_open'),
      figures: body.spheres.map((s) => ({
        label: s.label,
        amount: s.income - s.expense,
      })),
      link: '/nonprofit',
      command: `openfibu sphere bookings --year ${y}`,
    });
    const { capital, rental, other } = separate;
    add({
      key: 'income_kinds',
      group: 'taxes',
      title: 'Einkünfte getrennt',
      figures: [
        ...(body.business
          ? [
              {
                label: 'Wirtschaftlicher Betrieb',
                amount: profit?.surplus ?? 0,
              },
            ]
          : []),
        ...(capital.gross
          ? [
              { label: 'Zinsen', amount: capital.gross },
              { label: 'Sparer-Pauschbetrag', amount: -capital.allowance },
            ]
          : []),
        ...(rental.gross
          ? [
              { label: 'Miete', amount: rental.gross },
              { label: 'Kosten der Vermietung', amount: -rental.costs },
              { label: 'Abschreibung', amount: -rental.depreciation },
            ]
          : []),
        ...(other.gross
          ? [{ label: 'Sonstige Einkünfte', amount: other.income }]
          : []),
      ],
      missing: issue(
        'ideal_income',
        'asset_',
        'capital_loss',
        'capital_tax_open',
        'other_',
        'rental_',
        'depreciation_share',
      ),
      link: '/nonprofit',
      command: `openfibu sphere report --year ${y}`,
    });
    if (!body.members) {
      const endowment =
        body.endowment ?? amountOf(facts.answers, 'endowment_amount');
      add({
        key: 'endowment',
        group: 'filing',
        title: 'Grundstockvermögen erhalten',
        figures: [
          { label: 'Vermögen am Jahresende', amount: body.net_assets },
          ...(endowment === null
            ? []
            : [{ label: 'Grundstockvermögen', amount: endowment }]),
        ],
        confirm:
          'Ist das Grundstockvermögen noch da (§ 83c BGB)? Prüfe auch den Wert von Gebäuden und Wertpapieren.',
        command: questions,
      });
    }
    if (textOf(facts.answers, 'foundation_kind') === 'family') {
      const paid = amountOf(facts.answers, 'beneficiary_payments') ?? 0;
      const due = beneficiaryTax(paid);
      const state = textOf(facts.answers, 'beneficiary_tax');
      add({
        key: 'beneficiaries',
        group: 'taxes',
        title: 'Steuer auf Zahlungen an Begünstigte',
        skip: paid ? null : 'Keine Zahlungen an Begünstigte.',
        figures: paid
          ? [
              { label: 'Gezahlt', amount: paid },
              { label: 'Kapitalertragsteuer 25 %', amount: due.tax },
              { label: 'Solidaritätszuschlag', amount: due.solidarity },
            ]
          : [],
        missing: !paid
          ? []
          : state === 'open'
            ? [
                'Melde die Kapitalertragsteuer in Mein ELSTER an und zahle sie. Fällig ist sie am 10. des Monats nach der Zahlung.',
              ]
            : state === 'unclear'
              ? [
                  'Kläre mit dem Finanzamt oder einer Steuerberatung, ob Kapitalertragsteuer anfällt (§ 20 Abs. 1 Nr. 9 EStG).',
                ]
              : state
                ? []
                : ['Beantworte die Fragen zu den Zahlungen an Begünstigte.'],
        command: questions,
      });
      const day = textOf(facts.answers, 'replacement_tax_date');
      add({
        key: 'replacement_tax',
        group: 'taxes',
        title: 'Erbersatzsteuer vorgemerkt',
        figures: day
          ? [{ label: 'Stichtag', text: day.split('-').reverse().join('.') }]
          : [],
        // A reminder. OpenFibu does not calculate this tax.
        ...(day && Number(day.slice(0, 4)) <= y + 1
          ? {
              confirm:
                'Der Stichtag steht an. OpenFibu berechnet diese Steuer nicht. Sprich rechtzeitig mit einer Steuerberatung.',
            }
          : {}),
        command: questions,
      });
    }
  }
  if (community)
    add({
      key: 'statement',
      group: 'filing',
      title: 'Jahresabrechnung beschlossen',
      figures: community.resolved_on
        ? [{ label: 'Datum', text: community.resolved_on }]
        : [],
      missing:
        community.status === null
          ? ['Erstelle zuerst die Jahresabrechnung.']
          : [
              ...community.issues,
              ...(community.status === 'draft'
                ? [
                    'Die Eigentümer haben die Jahresabrechnung noch nicht beschlossen.',
                  ]
                : []),
            ],
      link: '/members',
      command: `openfibu plans --kind statement --year ${y}`,
    });
  if (input.questions.length)
    add({
      key: 'questions',
      group: 'taxes',
      title: 'Fragen zum Jahr beantwortet',
      missing: input.questions.filter((q) => !q.answered).map((q) => q.label),
      command: `${base} questions --year ${y}`,
    });
  if (taxes)
    add({
      key: 'taxes',
      group: 'taxes',
      title: 'Steuern berechnet',
      figures: [
        ...(input.trade
          ? [{ label: 'Gewerbesteuer', amount: taxes.trade.tax ?? 0 }]
          : []),
        ...(rules.income_tax === 'corporate'
          ? [
              { label: 'Körperschaftsteuer', amount: taxes.corporate.tax },
              { label: 'Solidaritätszuschlag', amount: taxes.solidarity.tax },
            ]
          : []),
      ],
      missing: [
        ...issue('business_ended'),
        ...new Set(taxes.missing.map((m) => m.message)),
      ],
    });
  else if (facts.euer && issue('business_ended').length)
    add({
      key: 'taxes',
      group: 'taxes',
      title: 'Steuern berechnet',
      missing: issue('business_ended'),
    });
  if (body ? body.members : charity && rules.capital === 'association')
    add({
      key: 'cash_audit',
      group: 'filing',
      title: 'Kasse geprüft',
      confirm:
        'Haben die Kassenprüfer Belege und Konten angesehen? Verlangt eure Satzung keine Prüfung, wähle „Trifft nicht zu“.',
    });
  return workItems(drafts, facts.items);
}
