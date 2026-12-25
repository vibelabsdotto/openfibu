import type { FederalState } from './federal-states';

/** Yearly accounts for the supervision of foundations (Stiftungsaufsicht), one
 * entry per state law. The articles or the authority can say otherwise, so the
 * months are a proposal that the user can change. */
export interface SupervisionRule {
  basis: string;
  /** Months after the fiscal year; null: the law names none. */
  months: number | null;
  /** law: has to be handed in; request: only if the authority asks. */
  duty: 'law' | 'request';
  /** What the law wants instead of or besides the yearly accounts. */
  note?: string;
}

interface StateRule extends SupervisionRule {
  /** Foundation for a family, where the law treats it differently. */
  family?: Partial<SupervisionRule>;
}

const RULES: Record<FederalState, StateRule> = {
  BW: { basis: '§ 9 Abs. 2 StiftG BW', months: 6, duty: 'law' },
  BY: {
    basis: 'Art. 14 Abs. 1 BayStG',
    months: 9,
    duty: 'law',
    family: { basis: 'Art. 10 Abs. 1 BayStG', duty: 'request' },
  },
  BE: {
    basis: '§ 8 Abs. 1 StiftG Bln',
    months: 6,
    duty: 'law',
    note: 'Mit Prüfbericht sind es 10 Monate.',
    family: { basis: '§ 9 StiftG Bln', duty: 'request', note: undefined },
  },
  BB: {
    basis: '§ 6 Abs. 1 StiftGBbg',
    months: 6,
    duty: 'request',
    note: 'Das Gesetz verlangt sie nur von steuerbegünstigten Stiftungen.',
  },
  HB: {
    basis: '§ 6 BremStiftG',
    months: null,
    duty: 'request',
    note: 'Nur auf Verlangen.',
  },
  HH: {
    basis: '§ 5 Abs. 3 HmbStiftG',
    months: 6,
    duty: 'law',
    note: 'Mit Prüfbericht sind es 9 Monate. Zu Lebzeiten des Stifters und nach der Satzung kann die Vorlage entfallen (§ 5 Abs. 4 HmbStiftG).',
  },
  HE: {
    basis: '§ 6 Abs. 1 Nr. 2 HStiftG',
    months: 9,
    duty: 'law',
    family: { note: 'Es genügt der Bericht über die Erfüllung des Zwecks.' },
  },
  MV: { basis: '§ 4 Abs. 2 Nr. 2 StiftG M-V', months: 9, duty: 'law' },
  NI: {
    basis: '§ 5 Abs. 3 NStiftG',
    months: 9,
    duty: 'law',
    family: { basis: '§ 4 Abs. 2 NStiftG', duty: 'request' },
  },
  NW: {
    basis: '§ 6 Abs. 1 StiftG NRW',
    months: 12,
    duty: 'law',
    family: { basis: '§ 5 Abs. 2 StiftG NRW', duty: 'request' },
  },
  RP: {
    basis: '§ 7 Abs. 2 LStiftG',
    months: 9,
    duty: 'law',
    note: 'Fertig sein muss die Jahresrechnung nach 6 Monaten (§ 6 LStiftG).',
    family: {
      duty: 'request',
      note: 'Fertig sein muss die Jahresrechnung trotzdem nach 6 Monaten (§ 6 LStiftG).',
    },
  },
  SL: {
    basis: '§ 7 StiftG SL',
    months: 6,
    duty: 'law',
    family: { basis: '§ 7 Abs. 4 StiftG SL', duty: 'request' },
  },
  SN: {
    basis: '§ 7 Abs. 3 SächsStiftG',
    months: 6,
    duty: 'law',
    note: 'Ohne Steuerbegünstigung gehört der Bericht eines Prüfers dazu.',
  },
  ST: { basis: '§ 5 Abs. 3 StiftG LSA', months: 12, duty: 'law' },
  SH: {
    basis: '§ 8 Abs. 1, 4 StiftG SH',
    months: 8,
    duty: 'law',
    family: {
      note: 'Es genügen der Bericht über den Zweck und der Nachweis, dass das Vermögen erhalten ist.',
    },
  },
  TH: {
    basis: '§ 8 Abs. 4, § 12 Abs. 2 ThürStiftG',
    months: 9,
    duty: 'law',
    note: 'Fertig sein muss die Jahresrechnung nach 6 Monaten.',
  },
};

export function supervisionRule(
  state: string | null,
  family: boolean,
): SupervisionRule | null {
  if (!state || !(state in RULES)) return null;
  const { family: change, ...rule } = RULES[state as FederalState];
  return family ? { ...rule, ...change } : rule;
}
