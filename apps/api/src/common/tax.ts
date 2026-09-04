import { createHash } from 'node:crypto';

/**
 * Steuerkategorien je Buchung (P0-06-Grundlage) + UStVA-Kennziffern
 * nach BMF-Vordruckmuster 2026 (USt 1 A).
 *
 * - `tax_category`: explizite steuerliche Einordnung jeder Buchung.
 *   Die Invoice-Engine stempelt je Steuergruppe, manuelle Buchungen
 *   wählen (Default aus Steuersatz), der Import mappt Steuerschlüssel.
 * - `posting_kind`: buchungstechnische Rolle. Entscheidet, welche Zeilen
 *   der UStVA-Arbeitsnachweis zählt:
 *   - Soll-Versteuerung (Regelfall): `receivable` + `manual` + `import`,
 *   - Ist-Versteuerung (nur mit Genehmigung): `settlement` + `manual` + `import`,
 *   - `payment` (reine Zahlungsbewegung) zählt nie.
 */
export const TAX_CATEGORIES = [
  'domestic-standard', // 19 %, Kz 81 (BMG), Steuer 19 %
  'domestic-reduced', // 7 %, Kz 86 (BMG), Steuer 7 %
  'domestic-other', // anderer Satz, Kz 35 (BMG) + 36 (Steuer)
  'domestic-zero', // 0 %-Satz, Kz 87 (BMG)
  'eu-supply', // innerg. Lieferung, Kz 41 (ZM-Pflicht gesondert prüfen)
  'export', // Ausfuhrlieferung, Kz 43
  'eu-acquisition', // innerg. Erwerb, Kz 89 + 93/95 nach Satz
  'reverse-charge', // §13b als Leistender/Empfänger-Umsatz, Kz 84/85
  'input-standard', // Vorsteuer 19 %, Kz 66
  'input-reduced', // Vorsteuer 7 %, Kz 66
  'input-other', // Vorsteuer anderer Satz, Kz 66
  'input-eu-acquisition', // Vorsteuer innerg. Erwerb, Kz 61
  'input-eu-import', // Einfuhrumsatzsteuer, Kz 62
  'input-reverse-charge', // Vorsteuer §13b, Kz 67
  'exempt-review', // steuerfrei/ohne Zuordnung → Klärungsbedarf, keine Auto-Kz
  'payment', // reine Zahlungsbewegung, zählt nie
] as const;

export type TaxCategory = (typeof TAX_CATEGORIES)[number];

export const POSTING_KINDS = [
  'receivable', // Forderung (Engine, sent)
  'settlement', // Umbuchung Wartekonto→Erlös (Engine, paid)
  'payment', // Bank an Debitor (Engine, nur mit Bankverknüpfung)
  'manual', // manuell erfasst (netto in amount, Steuer in tax_amount)
  'import', // Bank-/WISO-Import (brutto in amount, Steuer in tax_amount)
] as const;

export type PostingKind = (typeof POSTING_KINDS)[number];

export function isTaxCategory(v: unknown): v is TaxCategory {
  return (
    typeof v === 'string' && (TAX_CATEGORIES as readonly string[]).includes(v)
  );
}

export function isPostingKind(v: unknown): v is PostingKind {
  return (
    typeof v === 'string' && (POSTING_KINDS as readonly string[]).includes(v)
  );
}

/** Output-Kategorie aus Steuersatz (19/7/0/sonst). Input wählt der Nutzer. */
export function outputCategoryByRate(ratePct: number): TaxCategory {
  if (ratePct === 19) return 'domestic-standard';
  if (ratePct === 7) return 'domestic-reduced';
  if (ratePct === 0) return 'domestic-zero';
  return 'domestic-other';
}

/**
 * Import-Kategorie aus BU-Schlüssel-Typ + Satz (WISO/tax_keys.json).
 * Unbekannt/ohne Satz → `exempt-review` (Klärungsbedarf statt Raten).
 */
export function importCategory(
  taxType: string | null,
  ratePct: number | null,
): TaxCategory {
  if (taxType === 'VSt') {
    if (ratePct === 19) return 'input-standard';
    if (ratePct === 7) return 'input-reduced';
    if (ratePct !== null) return 'input-other';
    return 'exempt-review';
  }
  if (taxType === 'USt') {
    if (ratePct === null) return 'exempt-review';
    return outputCategoryByRate(ratePct);
  }
  if (taxType === '§13b') return 'reverse-charge';
  return 'exempt-review';
}

/** Manuelle Buchung ohne Kategorie: Default aus Satz (Input bleibt Handarbeit). */
export function defaultCategoryByRate(ratePct: number): TaxCategory {
  return outputCategoryByRate(ratePct);
}

/** UStVA-2026-Arbeitsnachweis: Summen in Minor-Einheiten (Cent). */
export interface UstvaSums {
  schema: '2026';
  method: 'soll' | 'ist';
  period: string;
  kz81_basis_19: number;
  kz81_tax_19: number;
  kz86_basis_7: number;
  kz86_tax_7: number;
  kz35_basis_other: number;
  kz36_tax_other: number;
  kz87_basis_zero: number;
  kz41_eu_supply: number;
  kz43_export: number;
  kz89_acquisition_basis: number;
  kz93_acquisition_tax_19: number;
  kz95_acquisition_tax_7: number;
  kz84_rc_basis: number;
  kz85_rc_tax: number;
  kz66_input_tax: number;
  kz61_input_eu_acquisition: number;
  kz62_input_eu_import: number;
  kz67_input_rc: number;
  exempt_review_sum: number;
  /** Zahllast (Kz 83): Ausgangssteuer − Vorsteuer. Negativ = Überschuss. */
  kz83_balance: number;
  booking_count: number;
  /** SHA-256 über die einbezogenen Zeilen — bindet Nachweis an Datenstand. */
  snapshot_hash: string;
  warn: string[];
}

export interface UstvaRow {
  id: string;
  posting_kind: string;
  tax_category: string;
  /** Bemessungsgrundlage nach Regel (receivable/import: brutto−Steuer). */
  basis: number;
  steuer: number;
}

/**
 * Reine Aggregation (kein DB-Zugriff) — direkt unit-testbar.
 * `tax_rate_pct` je Zeile dient der 93/95-Aufteilung beim Erwerb.
 */
export function aggregateUstva(
  rows: Array<{
    id: string;
    posting_kind: string;
    tax_category: string;
    amount: number;
    tax_amount: number;
    tax_rate_pct: number;
  }>,
  period: string,
  method: 'soll' | 'ist',
): UstvaSums {
  const s: UstvaSums = {
    schema: '2026',
    method,
    period,
    kz81_basis_19: 0,
    kz81_tax_19: 0,
    kz86_basis_7: 0,
    kz86_tax_7: 0,
    kz35_basis_other: 0,
    kz36_tax_other: 0,
    kz87_basis_zero: 0,
    kz41_eu_supply: 0,
    kz43_export: 0,
    kz89_acquisition_basis: 0,
    kz93_acquisition_tax_19: 0,
    kz95_acquisition_tax_7: 0,
    kz84_rc_basis: 0,
    kz85_rc_tax: 0,
    kz66_input_tax: 0,
    kz61_input_eu_acquisition: 0,
    kz62_input_eu_import: 0,
    kz67_input_rc: 0,
    exempt_review_sum: 0,
    kz83_balance: 0,
    booking_count: 0,
    snapshot_hash: '',
    warn: [],
  };
  const counted: UstvaRow[] = [];
  for (const r of rows) {
    const kind = r.posting_kind;
    const inScope =
      kind === 'manual' ||
      kind === 'import' ||
      (method === 'soll' && kind === 'receivable') ||
      (method === 'ist' && kind === 'settlement');
    if (!inScope) continue;
    // BMG-Regel: Forderung/Import stehen brutto, Rest netto.
    const basis =
      kind === 'receivable' || kind === 'import'
        ? r.amount - r.tax_amount
        : r.amount;
    const steuer = r.tax_amount;
    const c = r.tax_category;
    switch (c) {
      case 'domestic-standard':
        s.kz81_basis_19 += basis;
        s.kz81_tax_19 += steuer;
        break;
      case 'domestic-reduced':
        s.kz86_basis_7 += basis;
        s.kz86_tax_7 += steuer;
        break;
      case 'domestic-other':
        s.kz35_basis_other += basis;
        s.kz36_tax_other += steuer;
        break;
      case 'domestic-zero':
        s.kz87_basis_zero += basis;
        break;
      case 'eu-supply':
        s.kz41_eu_supply += basis;
        break;
      case 'export':
        s.kz43_export += basis;
        break;
      case 'eu-acquisition':
        s.kz89_acquisition_basis += basis;
        if (r.tax_rate_pct === 7) s.kz95_acquisition_tax_7 += steuer;
        else s.kz93_acquisition_tax_19 += steuer;
        // Gleicher Steuerpflichtiger schuldet und zieht ab (netto-null).
        s.kz61_input_eu_acquisition += steuer;
        break;
      case 'reverse-charge':
        s.kz84_rc_basis += basis;
        s.kz85_rc_tax += steuer;
        // §13b-Empfänger: Steuerschuld + korrespondierende Vorsteuer.
        s.kz67_input_rc += steuer;
        break;
      case 'input-standard':
      case 'input-reduced':
      case 'input-other':
        s.kz66_input_tax += steuer;
        break;
      case 'input-eu-acquisition':
        s.kz61_input_eu_acquisition += steuer;
        break;
      case 'input-eu-import':
        s.kz62_input_eu_import += steuer;
        break;
      case 'input-reverse-charge':
        s.kz67_input_rc += steuer;
        break;
      case 'exempt-review':
        s.exempt_review_sum += basis;
        break;
      case 'payment':
        continue;
      default:
        s.exempt_review_sum += basis;
        break;
    }
    s.booking_count += 1;
    counted.push({
      id: r.id,
      posting_kind: kind,
      tax_category: c,
      basis,
      steuer,
    });
  }
  const outputTax =
    s.kz81_tax_19 +
    s.kz86_tax_7 +
    s.kz36_tax_other +
    s.kz93_acquisition_tax_19 +
    s.kz95_acquisition_tax_7 +
    s.kz85_rc_tax;
  const inputTax =
    s.kz66_input_tax +
    s.kz61_input_eu_acquisition +
    s.kz62_input_eu_import +
    s.kz67_input_rc;
  s.kz83_balance = outputTax - inputTax;
  if (s.kz41_eu_supply !== 0)
    s.warn.push('eu-supply: Zusammenfassende Meldung gesondert prüfen');
  if (s.exempt_review_sum !== 0)
    s.warn.push('exempt-review: Positionen ohne Kennziffer klären');
  counted.sort((a, b) => (a.id < b.id ? -1 : 1));
  s.snapshot_hash = hashUstvaRows(counted);
  return s;
}

/** SHA-256 über die einbezogenen Zeilen — bindet Nachweis an Datenstand. */
export function hashUstvaRows(rows: UstvaRow[]): string {
  return createHash('sha256')
    .update(JSON.stringify(rows), 'utf8')
    .digest('hex');
}
