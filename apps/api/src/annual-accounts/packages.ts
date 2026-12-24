import type { DeadlineMonths } from './closing';
import type { EBilanzFiles } from './ebilanz';
import type { FormPeriod, FormSet } from './forms';
import type { StoredItem } from './worklist';

/** What has to be handed in, to whom, where, until when and how. Nothing is
 * sent from here. Sources are listed in docs/CONTRACT.md. */

export type PackageKey =
  | 'opening_ebilanz'
  | 'ebilanz'
  | 'corporate_tax'
  | 'trade_tax'
  | 'vat'
  | 'register';

export interface PackageFile {
  name: string;
  label: string;
}

export interface SubmissionPackage {
  key: PackageKey;
  order: number;
  title: string;
  recipient: string;
  needed: boolean;
  reason: string;
  /** Can be marked as done elsewhere, because this system cannot compute it. */
  can_skip: boolean;
  ready: boolean;
  missing: string[];
  due_on: string | null;
  due_basis: string;
  /** Where to hand it in and what is needed for access. */
  place: string;
  url: string | null;
  access: string;
  cost: string;
  steps: string[];
  files: PackageFile[];
}

export const packageItem = (key: PackageKey): string => `package:${key}`;

/** Last day of the period plus whole months, always a month end. */
export function monthsAfter(to: string, months: number): string {
  const [y, m] = to.split('-').map(Number);
  return new Date(Date.UTC(y, m + months, 0)).toISOString().slice(0, 10);
}
/** § 108 Abs. 3 AO. Holidays never fall on the end of July or February. */
export function nextWorkday(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6)
    d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

const ELSTER =
  'https://www.elster.de/eportal/formulare-leistungen/alleformulare';
const CERTIFICATE = 'ELSTER-Zertifikat';

export function buildPackages(input: {
  period: FormPeriod;
  form_sets: readonly FormSet[];
  ebilanz: EBilanzFiles;
  opening_ebilanz: EBilanzFiles | null;
  taxonomy_available: boolean;
  vat_available: boolean;
  accounts_ready: boolean;
  adopted: boolean;
  stored: readonly StoredItem[];
  deadlines: DeadlineMonths;
  tax_advisor: boolean;
  donations: boolean;
}): SubmissionPackage[] {
  const { period } = input;
  // § 149 Abs. 2 AO: seven months. The longer period with an advisor
  // (§ 149 Abs. 3 AO) is the last day of February of the second year after.
  const taxDue = nextWorkday(
    monthsAfter(period.to, input.tax_advisor ? 14 : 7),
  );
  const taxBasis = input.tax_advisor
    ? '§ 149 Abs. 3 AO, mit Steuerberatung'
    : '§ 149 Abs. 2 AO';
  const accountsOpen = input.accounts_ready
    ? []
    : ['Der Jahresabschluss hat noch offene Punkte.'];
  const form = (key: FormSet['key']) =>
    input.form_sets.find((f) => f.key === key)!;
  const skipped = (key: PackageKey) =>
    input.stored.find(
      (i) => i.key === packageItem(key) && i.status === 'not_applicable',
    );
  const build = (
    p: Omit<
      SubmissionPackage,
      'order' | 'ready' | 'needed' | 'reason' | 'can_skip'
    > & { needed?: boolean; reason: string; can_skip?: boolean },
  ): Omit<SubmissionPackage, 'order'> => {
    const skip = p.can_skip ? skipped(p.key) : undefined;
    const needed = (p.needed ?? true) && !skip;
    const missing = needed ? [...new Set([...accountsOpen, ...p.missing])] : [];
    return {
      ...p,
      can_skip: p.can_skip ?? false,
      needed,
      reason: skip ? skip.reason : p.reason,
      missing,
      ready: needed && missing.length === 0,
    };
  };
  const messages = (list: ReadonlyArray<{ message: string }>) =>
    list.map((i) => i.message);
  const typed = (
    key: 'corporate_tax' | 'trade_tax' | 'vat',
    title: string,
    path: string,
  ) => {
    const set = form(key);
    const needed = set.sheets.some((s) => s.needed);
    return build({
      key,
      title,
      recipient: 'Finanzamt',
      needed,
      reason: set.sheets[0].reason,
      can_skip: key === 'vat' && needed && !input.vat_available,
      missing: messages(set.issues),
      due_on: taxDue,
      due_basis: taxBasis,
      place: 'Mein ELSTER',
      url: `${ELSTER}/${path}`,
      access: CERTIFICATE,
      cost: 'Kostenlos',
      steps: [
        `In Mein ELSTER anmelden und das Formular für ${period.year} öffnen.`,
        'Die Werte aus dem Ausfüllblatt Zeile für Zeile eintragen. Eine Datei nimmt ELSTER hier nicht an.',
        'Prüfen lassen, senden und das Übertragungsprotokoll als PDF speichern.',
        'Das Protokoll hier hochladen.',
      ],
      files: needed
        ? [
            { name: `ausfuellblatt-${key}.pdf`, label: 'Ausfüllblatt' },
            { name: `ausfuellblatt-${key}.csv`, label: 'Werte als Tabelle' },
          ]
        : [],
    });
  };
  const ebilanzSteps = (prefix: string) => [
    'myebilanz BASIS öffnen (Windows, unter Linux mit Wine).',
    `INI-Datei und Saldenliste in denselben Ordner legen und die Datei „${prefix}.ini“ öffnen.`,
    'Rechtsform und Zertifikat im Programm auswählen. Die PIN fragt das Programm ab.',
    'Prüfen, dann erst eine Testsendung, dann echt senden.',
    'Das Übertragungsprotokoll hier hochladen.',
  ];
  const ebilanz = (
    key: 'ebilanz' | 'opening_ebilanz',
    title: string,
    reason: string,
    files: EBilanzFiles,
    prefix: string,
    due: string | null,
    basis: string,
  ) =>
    build({
      key,
      title,
      recipient: 'Finanzamt',
      reason,
      can_skip: !input.taxonomy_available,
      missing: messages(files.issues),
      due_on: due,
      due_basis: basis,
      place: 'myebilanz BASIS',
      url: 'https://www.myebilanz.de/',
      access: CERTIFICATE,
      cost: 'Kostenlos',
      steps: ebilanzSteps(prefix),
      files: [
        { name: `${prefix}.ini`, label: 'Datei für myebilanz' },
        { name: files.csv_name, label: 'Saldenliste' },
      ],
    });

  const register = form('register');
  const list = [
    ...(input.opening_ebilanz
      ? [
          ebilanz(
            'opening_ebilanz',
            'E-Bilanz der Eröffnungsbilanz',
            'Nur im Gründungsjahr (§ 5b Abs. 1 Satz 4 EStG).',
            input.opening_ebilanz,
            `openfibu-eroeffnungsbilanz-${period.year}`,
            null,
            'Eine eigene Frist steht nicht im Gesetz. Empfehlung: zusammen mit der ersten E-Bilanz senden.',
          ),
        ]
      : []),
    ebilanz(
      'ebilanz',
      'E-Bilanz',
      'Bilanz, GuV und alle Konten (§ 5b EStG).',
      input.ebilanz,
      `openfibu-ebilanz-${period.year}`,
      taxDue,
      taxBasis,
    ),
    typed('corporate_tax', 'Körperschaftsteuererklärung', 'kst'),
    typed('trade_tax', 'Gewerbesteuererklärung', 'gewst'),
    typed('vat', 'Umsatzsteuererklärung', 'ust'),
    build({
      key: 'register',
      title: 'Bilanz hinterlegen',
      recipient: 'Unternehmensregister',
      reason: register.sheets[0].reason,
      needed: input.deadlines.publication !== null,
      missing: [
        ...(input.adopted
          ? []
          : ['Der Abschluss ist noch nicht festgestellt.']),
        ...messages(register.issues),
      ],
      due_on:
        input.deadlines.publication === null
          ? null
          : monthsAfter(period.to, input.deadlines.publication),
      due_basis: '§ 325 Abs. 1a, § 326 Abs. 2 HGB',
      place: 'publikations-plattform.de',
      url: 'https://publikations-plattform.de',
      access:
        'Eigenes Konto. Wer sendet, weist sich vorher einmal aus (Online-Ausweis 12 € oder Video 22 €). Früh beginnen.',
      cost: '21,50 € im Jahr',
      steps: [
        'Anmelden und unter „Unternehmensregister“ einen Auftrag anlegen.',
        'Ausdrücklich „Hinterlegung“ wählen, nicht „Veröffentlichung“.',
        'Die Werte aus dem Blatt in das Webformular eintragen. Eine GuV gehört nicht hinein.',
        'Bestätigen, dass zwei der drei Größenmerkmale nicht überschritten sind.',
        'Absenden und die Bestätigung hier hochladen.',
      ],
      files: [
        { name: 'ausfuellblatt-register.pdf', label: 'Werte für das Formular' },
        { name: 'bilanz-hinterlegung.pdf', label: 'Verkürzte Bilanz' },
      ],
    }),
  ];
  return list.map((p, i) => ({ ...p, order: i + 1 }));
}
