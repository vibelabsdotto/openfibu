/**
 * AfA-Abschreibungsplan (nach uBuchhaltung (MIT), db/assets.py:
 * `AssetsMixin.calculate_depreciation_plan`) — P1-12-Erweiterung.
 *
 * Reine Funktion, unit-testbar: alle Betraege als BIGINT Minor Units
 * (SCALE=4, siehe ../money), Rundung kaufmaennisch (HALF_UP) auf Cent
 * via roundMinor. Keine Nest-Imports.
 *
 * Port-Notizen (geprueft gegen assets.py):
 * - linear: Jahresrate cost/life, erstes Jahr anteilig (13 - Monat)/12,
 *   Folgejahre min(annual, Rest), letztes Jahr = Rest.
 * - degressiv: Satz konfigurierbar (decliningRatePct, Default 25 %),
 *   Obergrenze 3x linear (§7 Abs. 5 EStG: max. 300 % der linearen AfA,
 *   doppelte lineare AfA als praktische Obergrenze — hier 3x laut
 *   Vorgabe dokumentiert). Wechsel auf linear (Rest/Restjahre inkl.
 *   laufendem Jahr), sobald linear hoeher ist; erstes Jahr anteilig.
 *   Loop-Cap 100.
 * - gwg: volle Kosten im Anschaffungsjahr.
 *
 * P1-12: Plan-Berechnung basiert auf der EINGEFRORENEN Basis
 * (basis_amount/basis_year am Asset), nicht auf veraenderbaren
 * Stammdaten. `scheduleFrom` schneidet den Plan am Abgangsjahr ab
 * (Restbuchwert = Abgangswert) und addiert ausserplanmaessige AfA.
 */
import { roundMinor } from '../money';

export interface ScheduleInput {
  costMinor: number;
  acquiredAt: string;
  usefulLifeYears?: number | null;
  method: string;
  /** Degressiver Satz in Prozent (Default 25); Obergrenze 3x linear. */
  decliningRatePct?: number | null;
}

export interface ScheduleRow {
  year: number;
  amount: number;
  bookValueStart: number;
  bookValueEnd: number;
}

export interface DisposalInput {
  /** Abgangs-/Verkaufsjahr (Plan endet inklusive dieses Jahres). */
  disposalYear: number;
  /** Ausserplanmaessige AfA je Jahr (Minor Units). */
  extraDepreciation?: Array<{ year: number; amountMinor: number }>;
}

/**
 * Eingefrorene Basis (assets.basis_amount/basis_year, Migration 0012):
 * Der Plan startet bei diesem Wert im Basisjahr — nicht bei den
 * veraenderbaren Stammdaten.
 */
export interface FrozenPlanBasis {
  /** Eingefrorene Basis (assets.basis_amount). */
  basisAmountMinor: number;
  /** Eingefrorenes Basisjahr (assets.basis_year). */
  basisYear: number;
  acquiredAt: string;
  usefulLifeYears?: number | null;
  method: string;
  decliningRatePct?: number | null;
}

/**
 * Plan-Optionen: Version, Abgangsjahr, ausserplanmaessige AfA.
 * (P1-12: plan_version wird bei Stammdaten-Aenderung erhoeht,
 * bestehende Plaene werden nicht rueckwirkend umgeschrieben.)
 */
export interface FrozenPlanOptions {
  planVersion: number;
  /** Abgangs-/Verkaufsjahr (Plan endet inklusive dieses Jahres). */
  disposalYear?: number | null;
  /** Ausserplanmaessige AfA je Jahr (Minor Units). */
  extraDepreciation?: Array<{ year: number; amountMinor: number }>;
}

export interface FrozenPlan {
  plan_version: number;
  basis_amount: number;
  basis_year: number;
  rows: ScheduleRow[];
  disposal_year: number | null;
  /** Restbuchwert beim Abgang (0 ohne Abgang). */
  disposal_residual: number | null;
}

const LOOP_CAP = 100;
/** 0,005 EUR in Minor Units: darunter gilt der Rest als abgeschrieben. */
const EPS_MINOR = 50;
/** Degressiver Default-Satz (bisher fix 25 %). */
export const DEFAULT_DECLINING_RATE_PCT = 25;
/** Obergrenze degressiver Satz: 3x linear (dokumentiert, §7 Abs. 5 EStG). */
export const DECLINING_RATE_MAX_LINEAR_FACTOR = 3;

export interface ParsedAcquired {
  year: number;
  month: number;
  monthsFirstYear: number;
}

/** ISO-Datum (YYYY-MM-DD) → Jahr/Monat + anteilige Monate im Erstjahr. */
export function parseAcquiredAt(acquiredAt: string): ParsedAcquired | null {
  const s = String(acquiredAt ?? '');
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(s);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month)) return null;
  if (month < 1 || month > 12) return null;
  return { year, month, monthsFirstYear: 13 - month };
}

/**
 * Degressiven Satz normalisieren: Prozentzahl, gekappt bei
 * 3x linear (300 %-Grenze), ≤ 0 → null (ungueltig).
 */
export function normalizeDecliningRate(
  ratePct: number | string | null | undefined,
  usefulLifeYears: number | null,
): number | null {
  if (ratePct === null || ratePct === undefined || ratePct === '') {
    return DEFAULT_DECLINING_RATE_PCT;
  }
  const r = Number(ratePct);
  if (!Number.isFinite(r) || r <= 0) return null;
  let capped = r;
  if (usefulLifeYears && usefulLifeYears > 0) {
    const linearPct = 100 / usefulLifeYears;
    const cap = linearPct * DECLINING_RATE_MAX_LINEAR_FACTOR;
    if (capped > cap) capped = cap;
  }
  return capped;
}

function parseAcquired(acquiredAt: string): {
  year: number;
  monthsFirstYear: number;
} | null {
  const p = parseAcquiredAt(acquiredAt);
  return p ? { year: p.year, monthsFirstYear: p.monthsFirstYear } : null;
}

export function computeSchedule(input: ScheduleInput): ScheduleRow[] {
  const cost = Math.trunc(Number(input.costMinor));
  if (!Number.isSafeInteger(cost) || cost <= 0) return [];
  const acquired = parseAcquired(input.acquiredAt);
  if (!acquired) return [];
  const { year: acquireYear, monthsFirstYear } = acquired;
  const method = String(input.method ?? '');

  if (method === 'gwg') {
    return [
      { year: acquireYear, amount: cost, bookValueStart: cost, bookValueEnd: 0 },
    ];
  }

  const life = Number(input.usefulLifeYears);
  if (!Number.isFinite(life) || life <= 0) return [];

  if (method === 'linear') {
    const annual = cost / life;
    const rows: ScheduleRow[] = [];
    let remaining = cost;
    const first = Math.min(roundMinor((annual * monthsFirstYear) / 12), remaining);
    rows.push({
      year: acquireYear,
      amount: first,
      bookValueStart: roundMinor(remaining),
      bookValueEnd: roundMinor(remaining - first),
    });
    remaining = roundMinor(remaining - first);
    let y = acquireYear + 1;
    let guard = 0;
    while (remaining > EPS_MINOR && guard < LOOP_CAP) {
      let depr = roundMinor(Math.min(annual, remaining));
      if (depr <= 0) depr = remaining;
      rows.push({
        year: y,
        amount: depr,
        bookValueStart: roundMinor(remaining),
        bookValueEnd: roundMinor(remaining - depr),
      });
      remaining = roundMinor(remaining - depr);
      y += 1;
      guard += 1;
    }
    return rows;
  }

  if (method === 'declining') {
    const rate = normalizeDecliningRate(
      input.decliningRatePct,
      Number.isFinite(life) ? life : null,
    );
    if (rate === null) return [];
    const rateFactor = rate / 100;
    const linearCapFactor =
      DECLINING_RATE_MAX_LINEAR_FACTOR / life; // 3x linear als Anteil
    const rows: ScheduleRow[] = [];
    let remaining = cost;
    let y = acquireYear;
    let first = true;
    let guard = 0;
    while (remaining > EPS_MINOR && guard < LOOP_CAP) {
      const remainingYears = Math.max(1, life - (y - acquireYear));
      // Degressiv: Satz vom Buchwert; Obergrenze 3x linear je Jahr.
      const declining = remaining * Math.min(rateFactor, linearCapFactor);
      const linear = remaining / remainingYears;
      let annual = linear >= declining ? linear : declining;
      if (first) {
        annual = (annual * monthsFirstYear) / 12;
        first = false;
      }
      let depr = roundMinor(Math.min(annual, remaining));
      if (depr <= 0) depr = remaining;
      rows.push({
        year: y,
        amount: depr,
        bookValueStart: roundMinor(remaining),
        bookValueEnd: roundMinor(remaining - depr),
      });
      remaining = roundMinor(remaining - depr);
      y += 1;
      guard += 1;
    }
    return rows;
  }

  return [];
}

/**
 * Plan aus der EINGEFRORENEN Basis (P1-12): Der Startwert ist
 * `basis.basisAmountMinor` im Jahr `basis.basisYear` — nicht die
 * aktuellen Stammdaten. Das Pro-rata-Muster im Erstjahr folgt dem
 * echten Anschaffungsdatum (sofern im Basisjahr), sonst Volljahr.
 *
 * Abgang (`options.disposalYear`): Plaene enden inklusive Abgangsjahr.
 * Liegt der Abgang im/vor dem Basisjahr, wird nichts weiter
 * abgeschrieben (Restbuchwert = volle Basis). Im Abgangsjahr wird
 * anteilig abgeschrieben: Restwert zu Jahresbeginn durch die
 * verbleibende Restlaufzeit bis zum urspruenglichen Planende
 * (Restwert/Restlaufzeit), gekappt auf den geplanten Betrag. Der
 * Restbuchwert wird als Abgangswert geliefert. Ausserplanmaessige
 * AfA erhoehrt die Jahresrate (max. auf den Restbuchwert); Foljahre
 * werden am Restbuchwert weitergefuehrt (Summe bleibt <= Basis).
 */
export function scheduleFrom(
  basis: FrozenPlanBasis,
  options: FrozenPlanOptions,
): FrozenPlan {
  const basisAmount = Math.trunc(Number(basis.basisAmountMinor)) || 0;
  const basisYear = Math.trunc(Number(basis.basisYear));
  const planVersion = Math.trunc(Number(options.planVersion)) || 1;
  const parsed = parseAcquiredAt(basis.acquiredAt);
  const effectiveAcquired =
    parsed && parsed.year === basisYear
      ? basis.acquiredAt
      : `${basisYear}-01-01`;
  const full = computeSchedule({
    costMinor: basisAmount,
    acquiredAt: effectiveAcquired,
    usefulLifeYears: basis.usefulLifeYears,
    method: basis.method,
    decliningRatePct: basis.decliningRatePct,
  });
  const disposalRaw = options.disposalYear;
  const disposalYear =
    disposalRaw === null || disposalRaw === undefined
      ? null
      : Math.trunc(Number(disposalRaw));
  const extras = new Map<number, number>();
  for (const e of options.extraDepreciation ?? []) {
    const y = Math.trunc(Number(e.year));
    const a = Math.trunc(Number(e.amountMinor) || 0);
    if (Number.isFinite(y) && a > 0) {
      extras.set(y, (extras.get(y) ?? 0) + a);
    }
  }

  // Abgang im/vor dem Basisjahr: keine weitere AfA, Restbuchwert = Basis.
  if (disposalYear !== null && disposalYear <= basisYear) {
    return {
      plan_version: planVersion,
      basis_amount: basisAmount,
      basis_year: basisYear,
      rows: [],
      disposal_year: disposalYear,
      disposal_residual: basisAmount,
    };
  }
  if (full.length === 0) {
    return {
      plan_version: planVersion,
      basis_amount: basisAmount,
      basis_year: basisYear,
      rows: [],
      disposal_year: disposalYear,
      disposal_residual: disposalYear !== null ? basisAmount : null,
    };
  }
  const lastPlannedYear = full[full.length - 1].year;
  const rows: ScheduleRow[] = [];
  let residual = basisAmount;
  for (const row of full) {
    if (disposalYear !== null && row.year > disposalYear) break;
    const start = residual;
    let amount = Math.min(row.amount, start);
    if (disposalYear !== null && row.year === disposalYear) {
      // Abgangsjahr: anteilige AfA (Restwert/Restlaufzeit inkl. Abgangsjahr),
      // nie hoeher als der geplante Jahresbetrag.
      const remainingYears = Math.max(1, lastPlannedYear - row.year + 1);
      amount = Math.min(amount, Math.floor(start / remainingYears));
    }
    const extra = extras.get(row.year) ?? 0;
    if (extra > 0) {
      amount = Math.min(amount + extra, start);
    }
    const end = Math.max(0, start - amount);
    rows.push({
      year: row.year,
      amount,
      bookValueStart: start,
      bookValueEnd: end,
    });
    residual = end;
  }
  const last = rows[rows.length - 1];
  const disposalResidual =
    disposalYear !== null ? (last ? last.bookValueEnd : basisAmount) : null;
  return {
    plan_version: planVersion,
    basis_amount: basisAmount,
    basis_year: basisYear,
    rows,
    disposal_year: disposalYear,
    disposal_residual: disposalResidual,
  };
}

/** Zeilen für den AfA-Run splitten: ≤ Jahr (vergangen) / > Jahr (offen). */
export function splitRows(
  rows: ScheduleRow[],
  year: number,
): { past: ScheduleRow[]; future: ScheduleRow[] } {
  return {
    past: rows.filter((r) => r.year <= year),
    future: rows.filter((r) => r.year > year),
  };
}