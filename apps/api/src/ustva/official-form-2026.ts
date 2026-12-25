import { roundMinor } from '../money';
import type { UstvaMoneyField } from '../common/tax';

/**
 * Amtliche Formularaufbereitung USt 1 A 2026 aus einer bestehenden
 * UStVA-Berechnung. Reine, abgeleitete Sicht: Sie liest die centgenauen
 * Journal-Summen (SCALE=4) und schreibt weder Journal noch Snapshot oder Hash.
 *
 * Grundlage: BMF-Schreiben vom 29.12.2025, III C 3 - S 7344/00039/007/036,
 * Vordruck USt 1 A 2026 und Anleitung USt 1 E 2026: Bemessungsgrundlagen
 * „nur Beträge in vollen Euro“ (ohne Centbeträge), Umsatzsteuer- und
 * Vorsteuerbeträge „stets auch … Centbeträge“.
 * https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2025-12-29-vordruckmuster-USt-voranmeldung-2026.pdf
 *
 * - Bemessungsgrundlage: Centbeträge entfallen (Abschneiden Richtung null).
 * - Steuer ohne eigene Kennzahl (Zeilen 13, 14, 25, 26): Das Formular rechnet
 *   den Satz auf die volle-Euro-Bemessungsgrundlage. Das ist exakt in Cent.
 * - Steuer mit eigener Kennzahl (36, 47, 85, 98) und Vorsteuer (66, 61, 62,
 *   67): centgenauer Journalbetrag, kaufmännisch auf Cent gerundet. Insbesondere
 *   werden §13b-Steuerbeträge nicht aus der abgerundeten Bemessungsgrundlage
 *   neu berechnet.
 * - Zeilen 37, 45, 48 und Kz 83 ergeben sich aus diesen Formularwerten.
 *
 * Kz 21 (Zeile 35, nicht steuerbare sonstige Leistungen nach § 18b Satz 1
 * Nr. 2 UStG) stammt aus dem Steuerfall eu-b2b-service, volle Euro. Ältere
 * Berechnungen und archivierte Snapshots ohne `kz21_eu_b2b_service_basis`
 * werden mit ihrem damaligen Stand gelesen: Kz 21 bleibt dort nicht modelliert.
 *
 * Kz 48 (Zeile 23, steuerfreie Umsätze ohne Vorsteuerabzug) stammt aus dem
 * Steuerfall exempt-sale-without-deduction (Zinsen, Vermietung), volle Euro.
 * Ohne solche Buchungen führt die Berechnung kein Feld und Kz 48 bleibt offen.
 *
 * Nicht modelliert und daher nie befüllt: alle Kennzahlen ohne Quelle in der
 * Berechnung (NOT_MODELLED), u. a. Sondervorauszahlung (Kz 39), Kz 45 für
 * übrige nicht steuerbare Umsätze. Das Ergebnis bleibt eine Vorschau ohne
 * Übermittlung, Zahllastfestsetzung oder ELSTER-Annahme.
 */
export const USTVA_OFFICIAL_FORM_VERSION = 'ust-1a-2026-form-v1';
export const USTVA_OFFICIAL_FORM_SOURCE =
  'https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2025-12-29-vordruckmuster-USt-voranmeldung-2026.pdf';

/** Kennzahlen des Vordrucks, für die die Berechnung keine Quelle führt. */
const NOT_MODELLED = [
  '77',
  '76',
  '80',
  '44',
  '49',
  '48',
  '91',
  '94',
  '96',
  '73',
  '74',
  '42',
  '60',
  '45',
  '63',
  '59',
  '64',
  '65',
  '69',
  '39',
  '50',
  '37',
];

/** Bemessungsgrundlage mit eigener Steuerkennzahl. */
const TAX_OF_BASIS: Record<string, string> = {
  '35': '36',
  '95': '98',
  '46': '47',
  '84': '85',
};

type Kind = 'basis' | 'tax' | 'computed-tax' | 'total';
export interface UstvaOfficialFormField {
  line: number;
  kz: string | null;
  label: string;
  kind: Kind;
  /** ELSTER-Schreibweise: volle Euro ohne Nachkommastellen, Steuer mit Punkt und zwei Stellen. */
  value: string;
  /** Formularwert in SCALE=4 Minor Units. */
  minor: number;
  /** Centgenauer Ausgangswert der Berechnung in SCALE=4, falls vorhanden. */
  journal_minor: number | null;
  rule: string;
}
export interface UstvaOfficialForm {
  form: 'USt 1 A 2026';
  version: string;
  source: string;
  period: string;
  method: 'soll' | 'ist';
  status: 'preview';
  submission_ready: false;
  source_snapshot_hash: string;
  contains_drafts: boolean;
  blocked: boolean;
  blocking_reasons: string[];
  /** Zu übertragende Kennzahlen: alle Werte ungleich null und stets Kz 83. */
  fields: UstvaOfficialFormField[];
  /** Formularzeilen ohne Kennzahl sowie Summenzeilen, zur Kontrolle. */
  computed: UstvaOfficialFormField[];
  journal_kz83_balance: { minor: number; value: string };
  kz83_difference_to_journal: { minor: number; value: string };
  not_modelled: string[];
  notes: string[];
}

/** Minimal shape read from current previews and stored 2026 snapshots. */
export type UstvaFormSource = Partial<Record<UstvaMoneyField, unknown>> & {
  kz48_exempt_basis?: unknown;
  schema?: unknown;
  period?: unknown;
  method?: unknown;
  snapshot_hash?: unknown;
  draft_booking_count?: unknown;
  blocking_issues?: unknown;
};

const UNIT = 10_000n;
const CENT = 100n;

function money(value: unknown): bigint | null {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? BigInt(value)
    : null;
}
function safe(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new RangeError('unsafe_money_total');
  return result;
}
/** Volle Euro: Centbeträge entfallen, BigInt-Division schneidet Richtung null ab. */
const fullEuro = (minor: bigint) => (minor / UNIT) * UNIT;
const cents = (minor: bigint) => BigInt(roundMinor(safe(minor), 2));
function euroText(minor: bigint): string {
  return (minor / UNIT).toString();
}
function centText(minor: bigint): string {
  const c = minor / CENT;
  const negative = c < 0n;
  const abs = negative ? -c : c;
  return `${negative ? '-' : ''}${abs / CENT}.${(abs % CENT).toString().padStart(2, '0')}`;
}

/**
 * Leitet die Formularwerte ab. Gibt null zurück, wenn die Quelle kein
 * 2026-Berechnungsergebnis mit vollständigen Geldfeldern ist (z. B. ein
 * historischer Snapshot eines anderen Schemas); dann nichts erfinden.
 */
export function ustvaOfficialForm2026(
  source: UstvaFormSource,
): UstvaOfficialForm | null {
  if (source.schema !== '2026') return null;
  const required: UstvaMoneyField[] = [
    'kz81_basis_19',
    'kz86_basis_7',
    'kz87_basis_zero',
    'kz35_basis_other',
    'kz36_tax_other',
    'kz41_eu_supply',
    'kz43_export',
    'kz89_acquisition_basis',
    'kz93_acquisition_basis_7',
    'kz90_acquisition_basis_zero',
    'kz95_acquisition_basis_other',
    'kz98_acquisition_tax_other',
    'kz46_eu_service_basis',
    'kz47_eu_service_tax',
    'kz84_rc_basis',
    'kz85_rc_tax',
    'kz66_input_tax',
    'kz61_input_eu_acquisition',
    'kz62_input_eu_import',
    'kz67_input_rc',
    'exempt_review_sum',
    'kz83_balance',
  ];
  const v = {} as Record<UstvaMoneyField, bigint>;
  for (const field of required) {
    const value = money(source[field]);
    if (value === null) return null;
    v[field] = value;
  }
  // Snapshots before Kz 21 was modelled carry no field; read them as they were.
  const kz21Modelled = source.kz21_eu_b2b_service_basis !== undefined;
  const kz21Source = money(source.kz21_eu_b2b_service_basis);
  if (kz21Modelled && kz21Source === null) return null;
  const kz48Modelled = source.kz48_exempt_basis !== undefined;
  const kz48Source = money(source.kz48_exempt_basis);
  if (kz48Modelled && kz48Source === null) return null;
  if (
    typeof source.period !== 'string' ||
    (source.method !== 'soll' && source.method !== 'ist')
  )
    return null;

  const fields: UstvaOfficialFormField[] = [];
  const computed: UstvaOfficialFormField[] = [];
  const basis = (
    line: number,
    kz: string,
    label: string,
    journal: bigint,
  ): bigint => {
    const minor = fullEuro(journal);
    fields.push({
      line,
      kz,
      label,
      kind: 'basis',
      value: euroText(minor),
      minor: safe(minor),
      journal_minor: safe(journal),
      rule: 'full-euro-truncated',
    });
    return minor;
  };
  const tax = (
    line: number,
    kz: string,
    label: string,
    journal: bigint,
  ): bigint => {
    const minor = cents(journal);
    fields.push({
      line,
      kz,
      label,
      kind: 'tax',
      value: centText(minor),
      minor: safe(minor),
      journal_minor: safe(journal),
      rule: 'journal-cents-half-up',
    });
    return minor;
  };
  const rated = (
    line: number,
    label: string,
    basisMinor: bigint,
    ratePercent: bigint,
  ): bigint => {
    // Volle Euro * Prozentsatz / 100 ist bei 19 % und 7 % exakt in Cent.
    const minor = (basisMinor * ratePercent) / 100n;
    computed.push({
      line,
      kz: null,
      label,
      kind: 'computed-tax',
      value: centText(minor),
      minor: safe(minor),
      journal_minor: null,
      rule: `form-rate-${ratePercent}-on-full-euro-basis`,
    });
    return minor;
  };

  const kz81 = basis(
    13,
    '81',
    'Steuerpflichtige Umsätze 19 %',
    v.kz81_basis_19,
  );
  const tax13 = rated(13, 'Steuer zu Kz 81', kz81, 19n);
  const kz86 = basis(14, '86', 'Steuerpflichtige Umsätze 7 %', v.kz86_basis_7);
  const tax14 = rated(14, 'Steuer zu Kz 86', kz86, 7n);
  basis(15, '87', 'Steuerpflichtige Umsätze 0 %', v.kz87_basis_zero);
  basis(16, '35', 'Umsätze zu anderen Steuersätzen', v.kz35_basis_other);
  const kz36 = tax(16, '36', 'Steuer zu Kz 35', v.kz36_tax_other);
  basis(19, '41', 'Innergemeinschaftliche Lieferungen', v.kz41_eu_supply);
  basis(
    22,
    '43',
    'Weitere steuerfreie Umsätze mit Vorsteuerabzug',
    v.kz43_export,
  );
  if (kz48Source !== null)
    basis(23, '48', 'Steuerfreie Umsätze ohne Vorsteuerabzug', kz48Source);
  const kz89 = basis(
    25,
    '89',
    'Innergemeinschaftliche Erwerbe 19 %',
    v.kz89_acquisition_basis,
  );
  const tax25 = rated(25, 'Steuer zu Kz 89', kz89, 19n);
  const kz93 = basis(
    26,
    '93',
    'Innergemeinschaftliche Erwerbe 7 %',
    v.kz93_acquisition_basis_7,
  );
  const tax26 = rated(26, 'Steuer zu Kz 93', kz93, 7n);
  basis(
    27,
    '90',
    'Innergemeinschaftliche Erwerbe 0 %',
    v.kz90_acquisition_basis_zero,
  );
  basis(
    28,
    '95',
    'Innergemeinschaftliche Erwerbe zu anderen Steuersätzen',
    v.kz95_acquisition_basis_other,
  );
  const kz98 = tax(28, '98', 'Steuer zu Kz 95', v.kz98_acquisition_tax_other);
  basis(
    30,
    '46',
    'Sonstige Leistungen nach § 13b Abs. 1 UStG',
    v.kz46_eu_service_basis,
  );
  const kz47 = tax(30, '47', 'Steuer zu Kz 46', v.kz47_eu_service_tax);
  basis(
    32,
    '84',
    'Andere Leistungen nach § 13b Abs. 2 Nr. 1, 2, 4 bis 12 UStG',
    v.kz84_rc_basis,
  );
  const kz85 = tax(32, '85', 'Steuer zu Kz 84', v.kz85_rc_tax);
  if (kz21Source !== null)
    basis(
      35,
      '21',
      'Nicht steuerbare sonstige Leistungen gem. § 18b Satz 1 Nr. 2 UStG',
      kz21Source,
    );
  const kz66 = tax(38, '66', 'Vorsteuer aus Rechnungen', v.kz66_input_tax);
  const kz61 = tax(
    39,
    '61',
    'Vorsteuer aus innergemeinschaftlichem Erwerb',
    v.kz61_input_eu_acquisition,
  );
  const kz62 = tax(
    40,
    '62',
    'Entstandene Einfuhrumsatzsteuer',
    v.kz62_input_eu_import,
  );
  const kz67 = tax(
    41,
    '67',
    'Vorsteuer aus Leistungen nach § 13b UStG',
    v.kz67_input_rc,
  );

  const total = (line: number, label: string, minor: bigint, rule: string) => {
    computed.push({
      line,
      kz: null,
      label,
      kind: 'total',
      value: centText(minor),
      minor: safe(minor),
      journal_minor: null,
      rule,
    });
    return minor;
  };
  const line37 = total(
    37,
    'Umsatzsteuer (Summe der Zeilen 13 bis 18 und 25 bis 32)',
    tax13 + tax14 + kz36 + tax25 + tax26 + kz98 + kz47 + kz85,
    'sum-form-tax',
  );
  const line45 = total(
    45,
    'Verbleibender Betrag (Zeile 37 abzüglich Zeilen 38 bis 44)',
    line37 - kz66 - kz61 - kz62 - kz67,
    'line37-minus-input-tax',
  );
  const line48 = total(
    48,
    'Umsatzsteuer-Vorauszahlung/Überschuss (Summe der Zeilen 45 bis 47)',
    line45,
    'line45-plus-unmodelled-65-69',
  );
  const kz83 = line48;
  fields.push({
    line: 50,
    kz: '83',
    label:
      'Verbleibende Umsatzsteuer-Vorauszahlung bzw. verbleibender Überschuss',
    kind: 'total',
    value: centText(kz83),
    minor: safe(kz83),
    journal_minor: safe(v.kz83_balance),
    rule: 'line48-minus-unmodelled-39',
  });

  const issues = Array.isArray(source.blocking_issues)
    ? source.blocking_issues
    : [];
  const reasons = [
    ...new Set(
      issues
        .map((issue) =>
          issue && typeof issue === 'object'
            ? (issue as { reason?: unknown }).reason
            : undefined,
        )
        .filter((reason): reason is string => typeof reason === 'string'),
    ),
  ];
  // Ungeklärte steuerfreie Fälle haben keine Kennzahl. Ohne Klärung ist das
  // Formular unvollständig, auch wenn die Berechnung selbst keinen Blocker meldet.
  if (v.exempt_review_sum !== 0n) reasons.push('exempt_review_unresolved');
  reasons.sort();
  const containsDrafts =
    typeof source.draft_booking_count === 'number' &&
    source.draft_booking_count > 0;
  const difference = kz83 - v.kz83_balance;
  const notes = [
    'Nur Vorschau. Keine Übermittlung, keine ELSTER-Annahme und keine festgesetzte Zahllast.',
    'Bemessungsgrundlagen in vollen Euro ohne Cent, Steuer- und Vorsteuerbeträge mit Cent (Anleitung USt 1 E 2026).',
    'Die Steuer zu Kz 81, 86, 89 und 93 rechnet das Formular aus der vollen-Euro-Bemessungsgrundlage; Kz 36, 47, 85, 98 und die Vorsteuer stammen centgenau aus dem Journal.',
    `Nicht modellierte Kennzahlen (not_modelled), etwa Sondervorauszahlung (Kz 39), ${kz21Modelled ? 'übrige nicht steuerbare Umsätze (Kz 45)' : 'nicht steuerbare Umsätze (Kz 21, 45)'}${kz48Modelled ? '' : ' und steuerfreie Umsätze ohne Vorsteuerabzug (Kz 48)'}, sind nicht enthalten und vor der Abgabe gesondert zu prüfen.`,
  ];
  if (containsDrafts)
    notes.push(
      'Die Berechnung enthält Entwürfe. Maßgeblich ist erst ein Stand ohne Entwürfe, etwa eine archivierte Meldeakte.',
    );
  if (reasons.length)
    notes.push(
      'Die Berechnung hat Blocker. Die Formularwerte sind bis zu ihrer Klärung nicht verwendbar.',
    );

  return {
    form: 'USt 1 A 2026',
    version: USTVA_OFFICIAL_FORM_VERSION,
    source: USTVA_OFFICIAL_FORM_SOURCE,
    period: source.period,
    method: source.method,
    status: 'preview',
    submission_ready: false,
    source_snapshot_hash:
      typeof source.snapshot_hash === 'string' ? source.snapshot_hash : '',
    contains_drafts: containsDrafts,
    blocked: reasons.length > 0,
    blocking_reasons: reasons,
    // Eine Grundlage bleibt sichtbar, solange ihre eigene Steuerkennzahl einen
    // Betrag trägt (z. B. Kz 84 = 0 bei Kz 85 = 0,19).
    fields: fields.filter(
      (field) =>
        field.kz === '83' ||
        field.minor !== 0 ||
        fields.some(
          (tax) => tax.kz === TAX_OF_BASIS[field.kz ?? ''] && tax.minor !== 0,
        ),
    ),
    computed,
    journal_kz83_balance: {
      minor: safe(v.kz83_balance),
      value: centText(cents(v.kz83_balance)),
    },
    kz83_difference_to_journal: {
      minor: safe(difference),
      value: centText(cents(difference)),
    },
    not_modelled: [
      ...NOT_MODELLED.filter((kz) => !kz48Modelled || kz !== '48'),
      ...(kz21Modelled ? [] : ['21']),
    ],
    notes,
  };
}
