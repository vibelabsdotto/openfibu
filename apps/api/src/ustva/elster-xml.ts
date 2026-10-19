import type { UstvaOfficialForm } from './official-form-2026';

/**
 * ELSTER-XML für den Import in Mein ELSTER („Datenübernahme → XML-Import“ im
 * UStVA-Formular). Reine Ausgabe der bestehenden Formularaufbereitung
 * (`official_form`): keine eigene Berechnung, keine Übermittlung, kein ERiC.
 *
 * Hochgeladen wird nur der Nutzdatenteil `Anmeldungssteuern` ohne Elster-,
 * TransferHeader- und NutzdatenHeader-Hülle. Kodierung ISO-8859-15.
 */

export interface ElsterCompany {
  name: string;
  street: string;
  zip: string;
  city: string;
  phone: string;
  email: string;
  tax_number: string;
}

export class ElsterExportError extends Error {
  constructor(
    readonly code: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(code);
  }
}

/** Unterstützte Länderschemata der Steuernummer. Andere Länder werden abgelehnt. */
export const ELSTER_TAX_STATES = ['SN'] as const;
export type ElsterTaxState = (typeof ELSTER_TAX_STATES)[number];

/**
 * Jahre, deren UStVA-Nutzdatenschema (Namespace `…/ustva/v{Jahr}`) belegt ist.
 * Ein neues Jahr erst mit veröffentlichtem ERiC-/Schema-Stand der Steuerverwaltung
 * ergänzen, nie den Namespace eines unbelegten Jahres erzeugen.
 */
export const ELSTER_USTVA_SCHEMA_YEARS = ['2026'] as const;

/**
 * Landesschema → 13-stelliges ELSTER-Bundesschema.
 * Sachsen: 2FF/BBB/UUUUP → 3 2FF 0 BBB UUUUP (Länderkennung 3, Prüfziffer bleibt).
 * Eine bereits 13-stellige sächsische Nummer (32FF0…) wird unverändert übernommen.
 */
export function elsterTaxNumber(raw: string, state: string): string {
  if (!(ELSTER_TAX_STATES as readonly string[]).includes(state))
    throw new ElsterExportError('tax_state_unsupported', {
      supported: [...ELSTER_TAX_STATES],
    });
  const value = raw.trim();
  const federal = /^32\d{2}0\d{8}$/.exec(value.replace(/\s/g, ''));
  if (federal) return federal[0];
  const local = /^(2\d{2})\/(\d{3})\/(\d{5})$/.exec(value);
  if (!local) throw new ElsterExportError('tax_number_format_unsupported');
  return `3${local[1]}0${local[2]}${local[3]}`;
}

/**
 * Bundesland aus den Firmendaten, wenn der Aufrufer keins nennt: sächsische
 * Steuernummer (2FF/BBB/UUUUP oder 32FF0…) und sächsische Postleitzahl
 * (01, 02, 04, 08, 09) ergeben `SN`. Sonst `null`, der Export lehnt dann ab.
 */
export function deriveElsterTaxState(
  taxNumber: string,
  zip: string,
): ElsterTaxState | null {
  const number = taxNumber.trim();
  const saxonNumber =
    /^2\d{2}\/\d{3}\/\d{5}$/.test(number) ||
    /^32\d{2}0\d{8}$/.test(number.replace(/\s/g, ''));
  return saxonNumber && /^0[12489]\d{3}$/.test(zip.trim()) ? 'SN' : null;
}

/** Monat 01–12, Quartal 41–44 (Kalendervierteljahre). */
export function elsterPeriod(period: string): {
  year: string;
  zeitraum: string;
} {
  const m = /^(\d{4})-(?:(0[1-9]|1[0-2])|Q([1-4]))$/.exec(period);
  if (!m) throw new ElsterExportError('bad_period');
  return { year: m[1] ?? '', zeitraum: m[2] ?? `4${m[3] ?? ''}` };
}

/** „Musterstraße 10a“ → Straße, Hausnummer, Zusatz. Ohne erkennbare Nummer bleibt alles in Str. */
export function splitStreet(street: string): {
  str: string;
  number: string | null;
  suffix: string | null;
} {
  const m = /^(.*?\S)\s+(\d{1,4})\s*([a-zA-Z]?)$/.exec(street.trim());
  if (!m) return { str: street.trim(), number: null, suffix: null };
  return { str: m[1] ?? '', number: m[2] ?? null, suffix: m[3] || null };
}

const escape = (v: string) =>
  v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const element = (name: string, value: string | null, indent: string) =>
  value === null || value.trim() === ''
    ? []
    : [`${indent}<${name}>${escape(value.trim())}</${name}>`];

/** Erstellungsdatum JJJJMMTT in deutscher Zeit. */
export function elsterDate(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return parts.replace(/-/g, '');
}

export function buildUstvaElsterXml(input: {
  form: UstvaOfficialForm;
  company: ElsterCompany;
  taxNumber13: string;
  created: string;
  corrected: boolean;
  /** Kz 83 nur auf ausdrücklichen Wunsch: ELSTER übernimmt sie ins manuelle Feld. */
  includeKz83?: boolean;
}): string {
  const { form, company } = input;
  const { year, zeitraum } = elsterPeriod(form.period);
  if (!(ELSTER_USTVA_SCHEMA_YEARS as readonly string[]).includes(year))
    throw new ElsterExportError('elster_schema_unavailable', {
      year,
      supported_years: [...ELSTER_USTVA_SCHEMA_YEARS],
    });
  const street = splitStreet(company.street);
  // Nur Kennzahlen mit Wert. Kz 83 rechnet ELSTER selbst aus den Kennzahlen,
  // damit ein Rechenfehler in OpenFiBu im Formular auffällt statt übernommen
  // zu werden. Kz 09 wird nicht geführt.
  const kz = form.fields
    .filter(
      (f) =>
        f.kz !== null &&
        (f.kz === '83' ? input.includeKz83 === true : f.minor !== 0),
    )
    .map((f) => ({ kz: f.kz ?? '', value: f.value }));
  if (input.corrected) kz.push({ kz: '10', value: '1' });
  kz.sort((a, b) => Number(a.kz) - Number(b.kz));
  const lines = [
    '<?xml version="1.0" encoding="ISO-8859-15" standalone="no"?>',
    `<Anmeldungssteuern xmlns="http://finkonsens.de/elster/elsteranmeldung/ustva/v${year}" version="${year}">`,
    `  <Erstellungsdatum>${input.created}</Erstellungsdatum>`,
    '  <DatenLieferant>',
    ...element('Name', company.name, '    '),
    ...element('Strasse', company.street, '    '),
    ...element('PLZ', company.zip, '    '),
    ...element('Ort', company.city, '    '),
    ...element('Telefon', company.phone, '    '),
    ...element('Email', company.email, '    '),
    '  </DatenLieferant>',
    '  <Steuerfall>',
    '    <Unternehmer>',
    ...element('Bezeichnung', company.name, '      '),
    ...element('Str', street.str, '      '),
    ...element('Hausnummer', street.number, '      '),
    ...element('HNrZusatz', street.suffix, '      '),
    ...element('Ort', company.city, '      '),
    ...element('PLZ', company.zip, '      '),
    ...element('Telefon', company.phone, '      '),
    ...element('Email', company.email, '      '),
    '    </Unternehmer>',
    '    <Umsatzsteuervoranmeldung>',
    `      <Jahr>${year}</Jahr>`,
    `      <Zeitraum>${zeitraum}</Zeitraum>`,
    `      <Steuernummer>${input.taxNumber13}</Steuernummer>`,
    ...kz.map((k) => `      <Kz${k.kz}>${k.value}</Kz${k.kz}>`),
    '    </Umsatzsteuervoranmeldung>',
    '  </Steuerfall>',
    '</Anmeldungssteuern>',
    '',
  ];
  return lines.join('\n');
}

/** Zeichen, in denen ISO-8859-15 von ISO-8859-1 abweicht. */
const LATIN9: Record<string, number> = {
  '€': 0xa4,
  Š: 0xa6,
  š: 0xa8,
  Ž: 0xb4,
  ž: 0xb8,
  Œ: 0xbc,
  œ: 0xbd,
  Ÿ: 0xbe,
};
const LATIN1_ONLY = new Set([0xa4, 0xa6, 0xa8, 0xb4, 0xb8, 0xbc, 0xbd, 0xbe]);

/** Kodiert nach ISO-8859-15. Nicht darstellbare Zeichen werden abgelehnt, nie ersetzt. */
export function encodeLatin9(text: string): Buffer {
  const bytes: number[] = [];
  for (const ch of text) {
    const mapped = LATIN9[ch];
    if (mapped !== undefined) {
      bytes.push(mapped);
      continue;
    }
    const code = ch.codePointAt(0) ?? 0;
    if (code > 0xff || LATIN1_ONLY.has(code))
      throw new ElsterExportError('character_not_encodable', { character: ch });
    bytes.push(code);
  }
  return Buffer.from(bytes);
}
