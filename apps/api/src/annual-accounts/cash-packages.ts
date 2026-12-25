import { endOfMonthAfter } from '../deadlines/rules';
import type { SupervisionRule } from '../legal-forms/foundation-supervision';
import { certificateNote } from './body-forms';
import type { CashFacts } from './cash-closing';
import type { CashProfit } from './cash-profit';
import type { FormSet } from './forms';
import {
  packageItem,
  type PackageFile,
  type PackageKey,
  type SubmissionPackage,
} from './packages';
import { amountOf, textOf, yesNo } from './questions';
import type { TaxResult } from './taxes';

const ELSTER =
  'https://www.elster.de/eportal/formulare-leistungen/alleformulare';

/** What a company without a balance sheet hands in, to whom and until when.
 * Nothing is sent from here. */
export function cashPackages(input: {
  facts: CashFacts;
  forms: readonly FormSet[];
  taxes: TaxResult | null;
  trade: boolean;
  profit: CashProfit | null;
  accounts_ready: boolean;
  /** Rule of the state for a foundation. */
  supervision?: SupervisionRule | null;
}): SubmissionPackage[] {
  const { facts, taxes } = input;
  const { period, rules, answers, dates, charity, community, body } = facts;
  const open = input.accounts_ready
    ? []
    : ['Der Jahresabschluss hat noch offene Punkte.'];
  const packages: SubmissionPackage[] = [];
  const add = (
    p: Pick<
      SubmissionPackage,
      | 'key'
      | 'title'
      | 'recipient'
      | 'reason'
      | 'due_on'
      | 'due_basis'
      | 'place'
      | 'url'
      | 'access'
      | 'steps'
      | 'files'
    > & { needed?: boolean; can_skip?: boolean; missing: string[] },
  ) => {
    const { can_skip = false } = p;
    const skip = can_skip
      ? facts.items.find(
          (i) => i.key === packageItem(p.key) && i.status === 'not_applicable',
        )
      : undefined;
    const needed = (p.needed ?? true) && !skip;
    const missing = needed ? [...new Set([...open, ...p.missing])] : [];
    packages.push({
      ...p,
      order: packages.length + 1,
      cost: 'Kostenlos',
      can_skip,
      needed,
      reason: skip ? skip.reason : p.reason,
      missing,
      ready: needed && missing.length === 0,
      files: needed || can_skip ? p.files : [],
    });
  };
  const elster = (
    key: FormSet['key'] & PackageKey,
    title: string,
    path: string,
    due: { date: string | null; basis: string },
    more: {
      needed?: boolean;
      reason: string;
      can_skip?: boolean;
      files?: PackageFile[];
      steps?: string[];
    },
  ) => {
    const form = input.forms.find((f) => f.key === key);
    if (!form) return;
    add({
      key,
      title,
      recipient: 'Finanzamt',
      ...more,
      missing: form.issues.map((i) => i.message),
      due_on: due.date,
      due_basis: due.basis,
      place: 'Mein ELSTER',
      url: `${ELSTER}/${path}`,
      access: 'ELSTER-Zertifikat',
      steps: more.steps ?? [
        `In Mein ELSTER anmelden und das Formular für ${period.year} öffnen.`,
        'Die Werte aus dem Ausfüllblatt Zeile für Zeile eintragen. Eine Datei nimmt ELSTER hier nicht an.',
        'Prüfen lassen, senden und das Übertragungsprotokoll als PDF speichern.',
        'Das Protokoll hier hochladen.',
      ],
      files: [
        { name: `ausfuellblatt-${key}.pdf`, label: 'Ausfüllblatt' },
        { name: `ausfuellblatt-${key}.csv`, label: 'Werte als Tabelle' },
        ...(more.files ?? []),
      ],
    });
  };

  if (community) {
    add({
      key: 'statement',
      title: 'Abrechnung an die Eigentümer',
      recipient: 'Eigentümer',
      reason:
        'Jeder Eigentümer bekommt die Jahresabrechnung und den Vermögensbericht (§ 28 Abs. 2, 4 WEG).',
      missing: [],
      due_on: null,
      due_basis:
        '§ 28 Abs. 2, 4 WEG: nach Ablauf des Kalenderjahres, ohne festen Tag.',
      place: 'Eigentümerversammlung',
      url: null,
      access: 'Kein Zugang nötig',
      steps: [
        'Gesamtabrechnung mit Vermögensbericht an alle Eigentümer geben.',
        'Jedem Eigentümer seine Einzelabrechnung geben.',
        'Das Protokoll der Versammlung hier hochladen.',
      ],
      files: community.reports.map(({ name, label }) => ({ name, label })),
    });
  }
  if (charity)
    add({
      key: 'assembly',
      title:
        rules.capital === 'association'
          ? 'Kassenbericht für die Mitgliederversammlung'
          : 'Kassenbericht für den Vorstand',
      recipient:
        rules.capital === 'association' ? 'Mitgliederversammlung' : 'Vorstand',
      reason:
        rules.capital === 'association'
          ? 'Der Vorstand legt den Mitgliedern Rechenschaft ab (§§ 27, 666 BGB).'
          : 'Nachweis der Geschäftsführung (§ 63 Abs. 3 AO).',
      missing: [],
      due_on: null,
      due_basis: 'Den Termin nennt eure Satzung.',
      place: facts.company.assembly ?? 'Sitzung',
      url: null,
      access: 'Kein Zugang nötig',
      steps: [
        'Kassenbericht vorstellen und Fragen beantworten.',
        'Über die Entlastung abstimmen und ein Protokoll schreiben.',
        'Das Protokoll hier hochladen.',
      ],
      files: [
        { name: 'kassenbericht.pdf', label: 'Kassenbericht' },
        { name: 'taetigkeitsbericht.pdf', label: 'Tätigkeitsbericht' },
      ],
    });

  if (body?.members)
    add({
      key: 'assembly',
      title: 'Rechenschaftsbericht für die Mitgliederversammlung',
      recipient: 'Mitgliederversammlung',
      reason:
        'Der Vorstand legt den Mitgliedern Rechenschaft ab (§§ 27, 259, 260, 666 BGB).',
      missing: [],
      due_on: null,
      due_basis: 'Den Termin nennt eure Satzung.',
      place: facts.company.assembly ?? 'Sitzung',
      url: null,
      access: 'Kein Zugang nötig',
      steps: [
        'Rechenschaftsbericht vorstellen und Fragen beantworten.',
        'Über die Entlastung abstimmen und ein Protokoll schreiben.',
        'Das Protokoll hier hochladen.',
      ],
      files: [
        { name: 'rechenschaftsbericht.pdf', label: 'Rechenschaftsbericht' },
      ],
    });
  if (body && !body.members) {
    const { supervision } = input;
    const requested = yesNo(answers, 'supervision_requested');
    const other = textOf(answers, 'supervision_due');
    const months = supervision?.months ?? null;
    add({
      key: 'supervision',
      title: 'Jahresrechnung für die Stiftungsaufsicht',
      recipient: 'Stiftungsaufsicht',
      needed: supervision?.duty !== 'request' || requested !== false,
      // The articles or the authority can release a foundation.
      can_skip: supervision?.duty === 'law',
      reason:
        supervision?.duty === 'request' && requested === false
          ? 'Die Stiftungsaufsicht will sie nicht sehen.'
          : ['Die Stiftung legt ihre Jahresrechnung vor.', supervision?.note]
              .filter(Boolean)
              .join(' '),
      missing: supervision
        ? []
        : ['Welches Land beaufsichtigt die Stiftung? Beantworte die Frage.'],
      due_on:
        other || (months === null ? null : endOfMonthAfter(period.to, months)),
      due_basis: other
        ? 'Eure Angabe'
        : months === null
          ? 'Die Stiftungsaufsicht nennt den Termin.'
          : `${supervision!.basis}: ${months} Monate nach dem Geschäftsjahr. Vorschlag, ihr könnt ihn ändern.`,
      place: 'Stiftungsaufsicht des Landes',
      url: null,
      access: 'Kein Zugang nötig',
      steps: [
        'Jahresrechnung unterschreiben und an die Stiftungsaufsicht schicken.',
        'Die Bestätigung oder den Sendenachweis hier hochladen.',
      ],
      files: [{ name: 'jahresrechnung.pdf', label: 'Jahresrechnung' }],
    });
  }

  const formMissing = !facts.euer?.form;
  const corporate = rules.income_tax === 'corporate';
  const allowance = rules.allowances.corporate;
  const assessed =
    !!taxes && corporate && (!charity || taxes.corporate.income > allowance);
  // The list of dates knows a charitable body only from its profile. With a
  // taxable business the general date applies, the same as for the VAT return.
  const charityDue = (
    taxed: boolean,
    due: { date: string | null; basis: string },
  ) =>
    !charity || due.date
      ? due
      : taxed && dates.vat.date
        ? { date: dates.vat.date, basis: '§ 149 Abs. 2 AO' }
        : {
            date: null,
            basis: 'Das Finanzamt nennt den Termin (§ 149 Abs. 1 Satz 2 AO).',
          };
  const main = corporate
    ? charityDue(assessed, dates.corporate_tax)
    : ((rules.income_tax === 'partners'
        ? dates.profit_assessment
        : dates.owner_tax) ?? { date: null, basis: '' });
  if (facts.euer)
    elster('euer', 'Anlage EÜR', 'euer', main, {
      reason: body
        ? 'Einnahmen und Ausgaben des wirtschaftlichen Betriebs (§ 60 Abs. 4 EStDV).'
        : charity
          ? 'Die Einnahmen des wirtschaftlichen Betriebs liegen über der Grenze (§ 64 Abs. 3 AO).'
          : 'Einnahmen und Ausgaben des Jahres (§ 60 Abs. 4 EStDV).',
      can_skip: formMissing,
      files: [
        {
          name: 'kontennachweis.pdf',
          label: 'Einnahmen und Ausgaben je Konto',
        },
      ],
      ...((charity || body) &&
      (amountOf(answers, 'business_depreciation') ?? 0) > 0
        ? {
            steps: [
              `In Mein ELSTER anmelden und das Formular für ${period.year} öffnen.`,
              'Die Werte aus dem Ausfüllblatt eintragen.',
              'Die Güter des wirtschaftlichen Betriebs selbst in die Anlage AVEÜR eintragen. Dafür gibt es noch kein Ausfüllblatt.',
              'Prüfen lassen, senden und das Übertragungsprotokoll hier hochladen.',
            ],
          }
        : {}),
    });
  if (rules.income_tax === 'owner')
    elster('owner_tax', 'Werte für die Einkommensteuer', 'est', main, {
      reason:
        'Der Gewinn gehört in deine eigene Einkommensteuererklärung (§ 25 Abs. 3 EStG).',
      can_skip: formMissing,
    });
  if (rules.income_tax === 'partners')
    elster('profit_assessment', 'Feststellungserklärung', 'fein90', main, {
      reason:
        'Das Finanzamt verteilt den Gewinn auf die Beteiligten (§§ 180, 181 AO).',
      can_skip: formMissing,
      files: [{ name: 'gewinnverteilung.pdf', label: 'Verteilung' }],
    });
  if (corporate) {
    const requested = yesNo(
      answers,
      body ? 'body_tax_requested' : 'corporate_tax_requested',
    );
    // R 24 Abs. 2 KStR, § 56 Satz 2 EStDV. Nobody but the user can say that
    // the tax office has not asked.
    const c = taxes?.corporate;
    const filing =
      !c ||
      c.taxable_income > 0 ||
      c.loss_of_year > 0 ||
      (amountOf(answers, 'corporate_loss_carryforward') ?? 0) > 0
        ? 'income'
        : body?.taxes.some((a) => a.amount !== 0)
          ? 'refund'
          : null;
    elster('corporate_tax', 'Körperschaftsteuererklärung', 'kst', main, {
      needed: body
        ? filing !== null || requested !== false
        : !charity || assessed || requested !== false,
      reason: body
        ? filing === 'income'
          ? 'Es gibt ein Einkommen über dem Freibetrag, einen Verlust oder einen Verlustvortrag (§ 31 KStG).'
          : filing === 'refund'
            ? 'Nur mit der Erklärung wird gezahlte Steuer angerechnet oder erstattet.'
            : `${
                requested === false
                  ? 'Das Finanzamt will keine Erklärung, und das Einkommen liegt nicht über 5.000 € (R 24 KStR).'
                  : 'Das Finanzamt will eine Erklärung.'
              } ${certificateNote(body.capital.reduce((n, a) => n + a.amount, 0))}`
        : !charity
          ? 'Betrieb gewerblicher Art (§ 31 KStG).'
          : assessed
            ? 'Der wirtschaftliche Betrieb ist steuerpflichtig.'
            : requested === false
              ? 'Das Finanzamt will für dieses Jahr keine Erklärung.'
              : 'Damit prüft das Finanzamt die Gemeinnützigkeit.',
      can_skip: facts.euer !== null && formMissing,
      ...(charity
        ? {
            files: [
              { name: 'kassenbericht.pdf', label: 'Kassenbericht' },
              { name: 'taetigkeitsbericht.pdf', label: 'Tätigkeitsbericht' },
            ],
            steps: [
              `In Mein ELSTER anmelden und „Körperschaftsteuer“ für ${period.year} öffnen. Anlage Gem auswählen.`,
              'Die Werte aus dem Ausfüllblatt eintragen, prüfen lassen und senden.',
              'Kassenbericht, Tätigkeitsbericht und Protokoll über „Belegnachreichung“ schicken.',
              'Das Übertragungsprotokoll hier hochladen.',
            ],
          }
        : {}),
    });
  }
  if (input.trade && taxes) {
    // § 25 Abs. 1 GewStDV: above the allowance, on request or with a loss
    // carried forward.
    const carried = amountOf(answers, 'trade_loss_carryforward') ?? 0;
    const above = taxes.trade.income_before_loss > rules.allowances.trade;
    const requested = yesNo(answers, 'trade_tax_requested') === true;
    elster(
      'trade_tax',
      'Gewerbesteuererklärung',
      'gewst',
      charityDue(above, dates.trade_tax),
      {
        needed: above || requested || carried > 0,
        reason: above
          ? `Der Gewerbeertrag liegt über ${(rules.allowances.trade / 10_000).toLocaleString('de-DE')} € (§ 25 GewStDV).`
          : requested
            ? 'Das Finanzamt hat sie verlangt.'
            : carried > 0
              ? 'Es gibt einen festgestellten Gewerbeverlust.'
              : `Der Gewerbeertrag liegt nicht über ${(rules.allowances.trade / 10_000).toLocaleString('de-DE')} € (§ 25 GewStDV).`,
      },
    );
  }
  const vat = input.forms.find((f) => f.key === 'vat');
  if (vat) {
    const needed = vat.sheets.some((s) => s.needed);
    elster('vat', 'Umsatzsteuererklärung', 'ust', dates.vat, {
      needed,
      reason: vat.sheets[0].reason,
      can_skip: needed && facts.vat === null,
    });
  }
  return packages;
}
