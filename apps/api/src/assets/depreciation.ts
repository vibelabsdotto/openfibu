/**
 * AfA-Abschreibungsplan (nach uBuchhaltung (MIT), db/assets.py:
 * `AssetsMixin.calculate_depreciation_plan`).
 *
 * Reine Funktion, unit-testbar: alle Betraege als BIGINT Minor Units
 * (SCALE=4, siehe ../money), Rundung kaufmaennisch (HALF_UP) auf Cent
 * via roundMinor. Keine Nest-Imports.
 *
 * Port-Notizen (geprueft gegen assets.py):
 * - linear: Jahresrate cost/life, erstes Jahr anteilig (13 - Monat)/12,
 *   Folgejahre min(annual, Rest), letztes Jahr = Rest.
 * - degressiv: 25 % vom Buchwert, Wechsel auf linear
 *   (Rest/Restjahre inkl. laufendem Jahr), sobald linear hoeher ist;
 *   erstes Jahr anteilig. Loop-Cap 100.
 * - gwg: volle Kosten im Anschaffungsjahr.
 */
import { roundMinor } from '../money';

export interface ScheduleInput {
  costMinor: number;
  acquiredAt: string;
  usefulLifeYears?: number | null;
  method: string;
}

export interface ScheduleRow {
  year: number;
  amount: number;
  bookValueStart: number;
  bookValueEnd: number;
}

const LOOP_CAP = 100;
/** 0,005 EUR in Minor Units: darunter gilt der Rest als abgeschrieben. */
const EPS_MINOR = 50;

function parseAcquired(acquiredAt: string): {
  year: number;
  monthsFirstYear: number;
} | null {
  const s = String(acquiredAt ?? '');
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(s);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month)) return null;
  if (month < 1 || month > 12) return null;
  return { year, monthsFirstYear: 13 - month };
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
    const rows: ScheduleRow[] = [];
    let remaining = cost;
    let y = acquireYear;
    let first = true;
    let guard = 0;
    while (remaining > EPS_MINOR && guard < LOOP_CAP) {
      const remainingYears = Math.max(1, life - (y - acquireYear));
      const declining = remaining * 0.25;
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
