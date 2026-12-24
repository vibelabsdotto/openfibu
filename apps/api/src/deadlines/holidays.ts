import { addDays } from '../legal-forms/profile';

/** Public holidays per federal state (state holiday laws). Sundays need no
 * entry. Mariä Himmelfahrt in Bavaria depends on the municipality and is not
 * assumed, so a date there stays on the earlier day. */
const FIXED: ReadonlyArray<[monthDay: string, name: string, states?: string]> =
  [
    ['01-01', 'Neujahr'],
    ['01-06', 'Heilige Drei Könige', 'BW BY ST'],
    ['03-08', 'Internationaler Frauentag', 'BE MV'],
    ['05-01', 'Tag der Arbeit'],
    ['08-15', 'Mariä Himmelfahrt', 'SL'],
    ['09-20', 'Weltkindertag', 'TH'],
    ['10-03', 'Tag der Deutschen Einheit'],
    ['10-31', 'Reformationstag', 'BB HB HH MV NI SN ST SH TH'],
    ['11-01', 'Allerheiligen', 'BW BY NW RP SL'],
    ['12-25', '1. Weihnachtstag'],
    ['12-26', '2. Weihnachtstag'],
  ];
/** Days after Easter Sunday. */
const MOVABLE: ReadonlyArray<[offset: number, name: string, states?: string]> =
  [
    [-2, 'Karfreitag'],
    [1, 'Ostermontag'],
    [39, 'Christi Himmelfahrt'],
    [50, 'Pfingstmontag'],
    [60, 'Fronleichnam', 'BW BY HE NW RP SL'],
  ];

/** Gregorian Easter Sunday (Gauss, Lichtenberg). */
export function easterSunday(year: number): string {
  const k = Math.floor(year / 100);
  const m = 15 + Math.floor((3 * k + 3) / 4) - Math.floor((8 * k + 13) / 25);
  const s = 2 - Math.floor((3 * k + 3) / 4);
  const a = year % 19;
  const d = (19 * a + m) % 30;
  const r = Math.floor((d + Math.floor(a / 11)) / 29);
  const og = 21 + d - r;
  const sz = 7 - ((year + Math.floor(year / 4) + s) % 7);
  const oe = 7 - ((og - sz) % 7);
  return addDays(`${year}-03-01`, og + oe - 1);
}

const applies = (states: string | undefined, state: string | null) =>
  !states || (state !== null && states.split(' ').includes(state));

export function holidayName(date: string, state: string | null): string | null {
  const year = Number(date.slice(0, 4));
  for (const [monthDay, name, states] of FIXED)
    if (date.slice(5) === monthDay && applies(states, state)) return name;
  const easter = easterSunday(year);
  for (const [offset, name, states] of MOVABLE)
    if (addDays(easter, offset) === date && applies(states, state)) return name;
  // Wednesday before 23 November; public holiday in Saxony only.
  if (state === 'SN') {
    const eve = `${year}-11-22`;
    const weekday = new Date(`${eve}T00:00:00Z`).getUTCDay();
    if (date === addDays(eve, -((weekday + 4) % 7))) return 'Buß- und Bettag';
  }
  return null;
}

/** § 108 Abs. 3 AO: a Saturday, Sunday or public holiday moves the end of a
 * period to the next working day. */
export function nextWorkingDay(
  date: string,
  state: string | null,
): { date: string; reason: string | null } {
  let reason: string | null = null;
  for (;;) {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const why =
      weekday === 6
        ? 'Samstag'
        : weekday === 0
          ? 'Sonntag'
          : holidayName(date, state);
    if (!why) return { date, reason };
    reason ??= why;
    date = addDays(date, 1);
  }
}
