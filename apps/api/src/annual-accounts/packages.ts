import type { ClosingDates } from '../deadlines/rules';
import type { YearLinks } from '../legal-forms/assessment';
import type { EBilanzFiles } from './ebilanz';
import type { FormPeriod, FormSet } from './forms';
import type { ClosingTraits } from './traits';
import type { StoredItem } from './worklist';

/** What has to be handed in, to whom, where, until when and how. Only the
 * E-Bilanz can be sent from here, see ebilanz/. Sources are listed in docs/CONTRACT.md. */

export type PackageKey =
  | 'opening_ebilanz'
  | 'ebilanz'
  | 'corporate_tax'
  | 'profit_assessment'
  | 'owner_tax'
  | 'trade_tax'
  | 'vat'
  | 'register'
  // Companies without a balance sheet, see cash-packages.ts.
  | 'euer'
  | 'assembly'
  | 'statement'
  | 'supervision';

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

const ELSTER =
  'https://www.elster.de/eportal/formulare-leistungen/alleformulare';
const CERTIFICATE = 'ELSTER-Zertifikat';

/** The E-Bilanz packages of a server that cannot send: the file goes out with
 * another program. */
export const sentElsewhere = (
  packages: readonly SubmissionPackage[],
): SubmissionPackage[] =>
  packages.map((p) =>
    p.key === 'ebilanz' || p.key === 'opening_ebilanz'
      ? {
          ...p,
          place: 'ein eigenes Programm oder die Steuerberatung',
          access: 'Richtet sich nach dem Programm.',
          cost: 'Je nach Anbieter.',
          steps: [
            'Vorschau ansehen: Bilanz, GuV und Konten müssen stimmen.',
            'Die XBRL-Datei herunterladen. Dieser Server kann sie nicht selbst senden.',
            'Mit einem Programm senden, das E-Bilanzen übermittelt, oder der Steuerberatung geben.',
            'Das Protokoll der Übermittlung hier ablegen.',
          ],
        }
      : p,
  );

export function buildPackages(input: {
  period: FormPeriod;
  form_sets: readonly FormSet[];
  ebilanz: EBilanzFiles;
  opening_ebilanz: EBilanzFiles | null;
  /** What the check of the own E-Bilanz still finds. */
  ebilanz_missing: readonly string[];
  opening_ebilanz_missing: readonly string[];
  /** A taxonomy for this fiscal year is stored. */
  taxonomy_available: boolean;
  /** The import file for myebilanz fits this fiscal year. */
  import_file_available: boolean;
  vat_available: boolean;
  accounts_ready: boolean;
  adopted: boolean;
  stored: readonly StoredItem[];
  /** From the list of statutory dates (deadlines/rules). */
  dates: ClosingDates;
  donations: boolean;
  liquidation: YearLinks['liquidation'];
  /** Calendar year of the VAT return. */
  vat_year: number;
  traits: ClosingTraits;
  /** Size class; null: not known yet or no size classes. */
  size: 'micro' | 'small' | 'medium' | 'large' | null;
  /** The balance sheet goes to the tax office, § 5b Abs. 1 EStG. */
  ebilanz_needed: { needed: boolean; reason: string };
}): SubmissionPackage[] {
  const { period } = input;
  const { dates } = input;
  const accountsOpen = input.accounts_ready
    ? []
    : ['Der Jahresabschluss hat noch offene Punkte.'];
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
    key: Exclude<FormSet['key'], 'register' | 'euer'>,
    title: string,
    path: string,
  ) => {
    const set = input.form_sets.find((f) => f.key === key);
    if (!set) return null;
    const needed = set.sheets.some((s) => s.needed);
    return build({
      key,
      title,
      recipient: 'Finanzamt',
      needed,
      reason: set.sheets[0].reason,
      can_skip: key === 'vat' && needed && !input.vat_available,
      missing: messages(set.issues),
      due_on: dates[key]?.date ?? null,
      due_basis: dates[key]?.basis ?? '',
      place: 'Mein ELSTER',
      url: `${ELSTER}/${path}`,
      access: CERTIFICATE,
      cost: 'Kostenlos',
      steps: [
        `In Mein ELSTER anmelden und das Formular für ${key === 'vat' ? input.vat_year : period.year} öffnen.`,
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
  const ebilanz = (
    key: 'ebilanz' | 'opening_ebilanz',
    title: string,
    reason: string,
    files: EBilanzFiles,
    missing: readonly string[],
    prefix: string,
    due: string | null,
    basis: string,
  ) =>
    build({
      key,
      title,
      recipient: 'Finanzamt',
      needed: input.ebilanz_needed.needed,
      reason: input.ebilanz_needed.needed
        ? reason
        : input.ebilanz_needed.reason,
      // Skipped before its taxonomy was stored: the decision stands, so a signed
      // version stays valid. It can be taken back.
      can_skip:
        !input.taxonomy_available ||
        // No file for this legal form yet: it has to be made elsewhere.
        files.issues.some((i) => i.code === 'legal_form_pending') ||
        skipped(key) !== undefined,
      missing: [...missing],
      due_on: due,
      due_basis: basis,
      place: 'OpenFibu',
      url: null,
      access: CERTIFICATE,
      cost: 'Kostenlos',
      steps: [
        'Vorschau ansehen: Bilanz, GuV und Konten müssen stimmen.',
        'Mit dem Prüfprogramm der Finanzverwaltung prüfen.',
        'Zertifikat und PIN eingeben und zuerst eine Testsendung machen.',
        'Echt senden. Das Protokoll wird hier abgelegt.',
      ],
      files: files.issues.some((i) => i.code === 'legal_form_pending')
        ? []
        : [
            { name: `${prefix}.xbrl`, label: 'E-Bilanz (XBRL)' },
            ...(input.import_file_available
              ? [
                  { name: `${prefix}.ini`, label: 'Datei für myebilanz' },
                  { name: files.csv_name, label: 'Saldenliste für myebilanz' },
                ]
              : []),
          ],
    });

  const register = input.form_sets.find((f) => f.key === 'register');
  // It belongs to the return that taxes the profit (§ 5b Abs. 1 EStG).
  const profitReturn =
    dates.corporate_tax.date !== null
      ? dates.corporate_tax
      : (dates.profit_assessment ?? dates.owner_tax ?? dates.corporate_tax);
  const list = [
    ...(input.opening_ebilanz
      ? [
          ebilanz(
            'opening_ebilanz',
            'E-Bilanz der Eröffnungsbilanz',
            input.liquidation
              ? 'Zum Beginn der Liquidation (§ 5b Abs. 1 EStG, § 11 Abs. 4 KStG).'
              : 'Nur im Gründungsjahr (§ 5b Abs. 1 Satz 4 EStG).',
            input.opening_ebilanz,
            input.opening_ebilanz_missing,
            `openfibu-eroeffnungsbilanz-${period.year}`,
            null,
            `Eine eigene Frist steht nicht im Gesetz. Empfehlung: zusammen mit der ${input.liquidation ? 'E-Bilanz dieses Jahres' : 'ersten E-Bilanz'} senden.`,
          ),
        ]
      : []),
    ebilanz(
      'ebilanz',
      'E-Bilanz',
      'Bilanz, GuV und alle Konten (§ 5b EStG).',
      input.ebilanz,
      input.ebilanz_missing,
      `openfibu-ebilanz-${period.year}`,
      profitReturn.date,
      profitReturn.basis,
    ),
    typed(
      'corporate_tax',
      input.traits.charitable
        ? 'Steuererklärung für gemeinnützige Körperschaften'
        : 'Körperschaftsteuererklärung',
      'kst',
    ),
    typed('profit_assessment', 'Feststellungserklärung', 'est1b'),
    typed('owner_tax', 'Werte für die Einkommensteuer', 'est'),
    typed('trade_tax', 'Gewerbesteuererklärung', 'gewst'),
    typed('vat', 'Umsatzsteuererklärung', 'ust'),
    register && input.traits.publication ? publication(register) : null,
  ].filter((p) => p !== null);
  return list.map((p, i) => ({ ...p, order: i + 1 }));

  function publication(register: FormSet) {
    // § 326 Abs. 2 HGB: only the smallest may deposit instead of publish.
    const deposit = input.size === null || input.size === 'micro';
    const small = input.size === 'small';
    return build({
      key: 'register',
      title: deposit ? 'Bilanz hinterlegen' : 'Abschluss offenlegen',
      recipient: 'Unternehmensregister',
      reason: register.sheets[0].reason,
      needed: dates.publication.date !== null,
      missing: [
        ...(input.adopted
          ? []
          : ['Der Abschluss ist noch nicht festgestellt.']),
        ...messages(register.issues),
      ],
      due_on: dates.publication.date,
      due_basis: deposit
        ? '§ 325 Abs. 1a, § 326 Abs. 2 HGB'
        : small
          ? '§ 325 Abs. 1a, § 326 Abs. 1 HGB'
          : '§ 325 Abs. 1a, § 327 HGB',
      place: 'publikations-plattform.de',
      url: 'https://publikations-plattform.de',
      access:
        'Eigenes Konto. Wer sendet, weist sich vorher einmal aus (Online-Ausweis 12 € oder Video 22 €). Früh beginnen.',
      cost: deposit
        ? '21,50 € im Jahr'
        : 'Nach der Gebührenliste des Registers',
      steps: deposit
        ? [
            'Anmelden und unter „Unternehmensregister“ einen Auftrag anlegen.',
            'Ausdrücklich „Hinterlegung“ wählen, nicht „Veröffentlichung“.',
            'Die Werte aus dem Blatt in das Webformular eintragen. Eine GuV gehört nicht hinein.',
            'Bestätigen, dass zwei der drei Größenmerkmale nicht überschritten sind.',
            'Absenden und die Bestätigung hier hochladen.',
          ]
        : [
            'Anmelden und unter „Unternehmensregister“ einen Auftrag zur Offenlegung anlegen.',
            small
              ? 'Bilanz und Anhang hochladen. Die GuV gehört nicht hinein.'
              : 'Bilanz, GuV, Anhang, Lagebericht und Bestätigungsvermerk hochladen.',
            'Absenden und die Bestätigung hier hochladen.',
          ],
      files: [
        { name: 'ausfuellblatt-register.pdf', label: 'Werte für das Formular' },
        { name: 'bilanz-hinterlegung.pdf', label: 'Verkürzte Bilanz' },
      ],
    });
  }
}
