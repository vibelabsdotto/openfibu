import { isEuB2bServiceSupply, type UstvaSums } from '../common/tax';
import { ustvaOfficialForm2026 } from './official-form-2026';

/**
 * Zusammenfassende Meldung (§ 18a UStG) als abgeleitete Sicht derselben
 * Journal-Berechnung wie die UStVA. Keine eigene Leseabfrage, keine
 * Übermittlung, kein Schreibzugriff. Erfasst werden die sonstigen Leistungen
 * des Steuerfalls eu-b2b-service (Art der Leistung S), je USt-IdNr. des
 * Leistungsempfängers summiert. Innergemeinschaftliche Lieferungen und
 * Dreiecksgeschäfte sind nicht freigegeben und erscheinen daher nicht.
 *
 * CSV-Format: ELSTER-Hilfe „Zusammenfassende Meldung, CSV-Import“
 * (https://www.elster.de/eportal/helpGlobal?themaGlobal=zmdo_import_eop):
 * Kopfzeilen `#v3.0` und `#ve3.2.1`, Spalten USt-IdNr. samt Länderkennzeichen,
 * Summe in ganzen Euro (Minuszeichen erlaubt), Art der Leistung D/L/S,
 * UTF-8, höchstens 1500 Datenzeilen.
 */
export const ZM_REPORT_VERSION = 'zm-2026-v1';
export const ZM_CSV_SOURCE =
  'https://www.elster.de/eportal/helpGlobal?themaGlobal=zmdo_import_eop';
const ZM_CSV_MAX_LINES = 1500;
const UNIT = 10_000;

export interface ZmLine {
  /** Länderkennzeichen der USt-IdNr. (Griechenland EL). */
  country_code: string;
  /** Vollständige USt-IdNr. des Leistungsempfängers inklusive Länderkennzeichen. */
  vat_id: string;
  /** Summe der Bemessungsgrundlagen in ganzen Euro (Cent abgeschnitten). */
  value: string;
  /** Summe in ganzen Euro als SCALE=4 Minor Units. */
  minor: number;
  /** Centgenaue Summe der Journalquellen in SCALE=4. */
  journal_minor: number;
  /** Art der Leistung im ELSTER-Import: S = sonstige Leistung. */
  art_der_leistung: 'S';
  /** Kennzeichen „Sonstige Leistungen“ des Vordrucks: 1. */
  kennzeichen_sonstige_leistung: '1';
  source_ids: string[];
}

export interface ZmReport {
  report: 'zm';
  version: string;
  period: string;
  status: 'preview';
  submission_ready: false;
  source_snapshot_hash: string;
  mapping_version: string;
  contains_drafts: boolean;
  draft_ids: string[];
  blocked: boolean;
  blocking_reasons: string[];
  /** Blocker der in die ZM einfließenden Quellen (eu-b2b-service). */
  blocking_issues: UstvaSums['blocking_issues'];
  lines: ZmLine[];
  total: { minor: number; journal_minor: number; value: string };
  /** Kz 21 derselben UStVA-Berechnung, centgenau. */
  ustva_kz21_journal_minor: number;
  notes: string[];
}

const euros = (minor: number) => Math.trunc(minor / UNIT);

/** Leitet die ZM aus einer UStVA-Berechnung ab. Blocker bleiben sichtbar. */
export function zmReport(sums: UstvaSums): ZmReport {
  const form = ustvaOfficialForm2026(sums);
  const reasons = new Set(
    form ? form.blocking_reasons : ['official_form_unavailable'],
  );
  const blockedIds = new Set(sums.blocking_issues.map((issue) => issue.id));
  const sources = sums.source_rows.filter(isEuB2bServiceSupply);
  const groups = new Map<string, { journal: number; ids: string[] }>();
  for (const row of sources) {
    if (blockedIds.has(row.id)) continue;
    const vatId = row.tax_context?.vat_id;
    if (typeof vatId !== 'string') continue;
    const group = groups.get(vatId) ?? { journal: 0, ids: [] };
    group.journal += row.amount;
    if (!Number.isSafeInteger(group.journal))
      throw new RangeError('unsafe_money_total');
    group.ids.push(row.id);
    groups.set(vatId, group);
  }
  const lines: ZmLine[] = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([vatId, group]) => ({
      country_code: vatId.slice(0, 2),
      vat_id: vatId,
      value: String(euros(group.journal)),
      minor: euros(group.journal) * UNIT,
      journal_minor: group.journal,
      art_der_leistung: 'S',
      kennzeichen_sonstige_leistung: '1',
      source_ids: group.ids.sort(),
    }));
  const journal = lines.reduce((sum, line) => sum + line.journal_minor, 0);
  const minor = lines.reduce((sum, line) => sum + line.minor, 0);
  // Dieselben Quellen müssen Kz 21 ergeben, sonst ist eine der Sichten falsch.
  if (journal !== sums.kz21_eu_b2b_service_basis)
    reasons.add('zm_ustva_kz21_mismatch');
  if (lines.length > ZM_CSV_MAX_LINES) reasons.add('zm_csv_line_limit');
  const relevant = new Set(
    sums.source_rows
      .filter((row) => row.tax_category === 'eu-b2b-service')
      .map((row) => row.id),
  );
  const blocking_issues = sums.blocking_issues.filter((issue) =>
    relevant.has(issue.id),
  );
  const draftIds = sums.draft_ids.filter((id) => relevant.has(id));
  const notes = [
    'Nur Vorschau. Keine Übermittlung an das BZSt und keine ELSTER-Annahme.',
    'Enthalten sind ausschließlich sonstige Leistungen nach § 3a Abs. 2 UStG (Steuerfall eu-b2b-service, Art der Leistung S). Innergemeinschaftliche Lieferungen und Dreiecksgeschäfte werden noch nicht gemeldet.',
    'Summen je USt-IdNr. in ganzen Euro, Cent abgeschnitten wie bei den UStVA-Bemessungsgrundlagen.',
    'Die ZM ist für Kalendervierteljahre oder, bei monatlicher Abgabe, für Kalendermonate abzugeben; die Prüfung der Meldepflicht und der USt-IdNr. (qualifizierte Bestätigung beim BZSt) bleibt Aufgabe des Unternehmers.',
  ];
  if (reasons.size)
    notes.push(
      'Die zugrunde liegende Berechnung hat Blocker. Die ZM ist bis zu ihrer Klärung nicht verwendbar.',
    );
  return {
    report: 'zm',
    version: ZM_REPORT_VERSION,
    period: sums.period,
    status: 'preview',
    submission_ready: false,
    source_snapshot_hash: sums.snapshot_hash,
    mapping_version: sums.mapping_version,
    contains_drafts: draftIds.length > 0,
    draft_ids: draftIds,
    blocked: reasons.size > 0,
    blocking_reasons: [...reasons].sort(),
    blocking_issues,
    lines,
    total: { minor, journal_minor: journal, value: String(euros(minor)) },
    ustva_kz21_journal_minor: sums.kz21_eu_b2b_service_basis,
    notes,
  };
}

/** ELSTER-CSV für den ZM-Import (UTF-8). Zeilenende CRLF. */
export function zmCsv(report: ZmReport): string {
  return [
    '#v3.0',
    '#ve3.2.1',
    'Umsatzsteuer-Identifikationsnummer (USt-IdNr.),Summe (Euro),Art der Leistung',
    ...report.lines.map(
      (line) => `${line.vat_id},${line.value},${line.art_der_leistung}`,
    ),
    '',
  ].join('\r\n');
}
