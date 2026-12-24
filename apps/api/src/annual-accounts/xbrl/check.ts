import { euroText, isOpening, type ComputedReport } from './compute';
import { shortLabel, type OfficialPosition, type Taxonomy } from './official';
import {
  ownerName,
  type EBilanzReport,
  type OwnerGroup,
  type ReportIssue,
} from './report';

/** Checks of the tax authorities that can be done without their library.
 * Chapters of the technical guide 6.10 stand next to each rule. */

/** First digits of the 13-digit tax number per federal state. */
const STATES = [
  ...['28', '9', '11', '30', '24', '22', '26', '40'],
  ...['23', '5', '27', '10', '32', '31', '21', '41'],
];
/** 13 digits in the form of ELSTER: office, a fixed 0, number. */
export const validTaxNumber = (value: string): boolean =>
  /^\d{4}0\d{8}$/.test(value) && STATES.some((s) => value.startsWith(s));

/** Identification number of a person, check digit after ISO 7064 Mod 11,10. */
export function validPersonalTaxId(value: string): boolean {
  if (!/^[1-9]\d{10}$/.test(value)) return false;
  let product = 10;
  for (const digit of value.slice(0, 10)) {
    const sum = (Number(digit) + product) % 10 || 10;
    product = (sum * 2) % 11;
  }
  return (11 - product) % 10 === Number(value[10]);
}
/** DE, nine digits, and the five digits of the business. */
export const validEconomicId = (value: string): boolean =>
  /^DE\d{9}-\d{5}$/.test(value);

const OHG = new Set(['OHG', 'AGOHG', 'GOHG']);
const KG = new Set(['KG', 'AGKG', 'GKG']);
/** B.14.3.1.22 */
const ONLY_OHG: OwnerGroup[] = ['genPartnerPersLiableOHG', 'genPartnerTrustee'];
const ONLY_KG: OwnerGroup[] = [
  'genPartnerFullyLiable',
  'genPartnerTrustee',
  'limPartner',
  'limPartnerOther',
  'limPartnerTrustee',
  'trusteeForLimPartner',
];
/** B.14.3.1.9 */
const ONLY_TRADE = new Set([
  'AG',
  'EG',
  'GMBH',
  'KOG',
  'REIT',
  'SCE',
  'SE',
  'KGAA',
]);
const LEGAL_STATUS = 'genInfo.company.id.legalStatus.legalStatus.';

export function checkReport(
  report: EBilanzReport,
  c: ComputedReport,
): ReportIssue[] {
  const issues: ReportIssue[] = [...c.issues];
  const add =
    (level: ReportIssue['level']) =>
    (code: string, message: string, positions?: string[]) =>
      issues.push({
        level,
        code,
        message,
        ...(positions ? { positions } : {}),
      });
  const error = add('error');
  const warning = add('warning');
  master(report, c.taxonomy, error);
  if (report.form_group === 'partnership') partners(report, error);

  const opening = isOpening(report);
  const assets = c.values.get('bs.ass') ?? 0;
  const liabilities = c.values.get('bs.eqLiab') ?? 0;
  if (assets !== liabilities)
    error(
      'balance',
      `Aktiva (${euroText(assets)}) und Passiva (${euroText(liabilities)}) sind nicht gleich.`,
    );
  if (
    (c.tax_values.get('bs.ass') ?? 0) !== (c.tax_values.get('bs.eqLiab') ?? 0)
  )
    error(
      'balance_tax',
      'Nach der Überleitung sind Aktiva und Passiva nicht gleich.',
    );
  if (report.form_group === 'corporation' && !opening)
    corporation(report, c, error);

  sums(c.taxonomy, c.values, error);
  if (c.transfers.length) sums(c.taxonomy, c.tax_values, error);
  for (const [id, value] of c.tax_values)
    if (value !== 0 && c.taxonomy.positions.get(id)?.closed_tax)
      error(
        'position_tax',
        `„${shortLabel(c.taxonomy, id)}“ gibt es in der Steuerbilanz nicht. Der Betrag muss übergeleitet werden.`,
        [id],
      );
  // Only 6.9 accepts a statement without any account, B.12 of its guide.
  if (report.taxonomy === '6.9' && !accountsOnBothSides(report, c))
    warning(
      'accounts_missing',
      'Es gibt nicht zu Bilanz und GuV Konten. Der Kontennachweis wird mit Begründung weggelassen.',
    );
  for (const [id, value] of c.values)
    if (
      value < 0 &&
      /^bs\.(ass|eqLiab\.(liab|accruals))\./.test(id) &&
      !id.startsWith('bs.ass.deficitNotCoveredByCapital') &&
      c.details.some((d) => d.position === id && d.number)
    )
      warning(
        'negative_position',
        `„${shortLabel(c.taxonomy, id)}“ ist negativ (${euroText(value)}). Gehört das auf die andere Seite der Bilanz?`,
        [id],
      );
  return issues;
}

/** Accounts for the balance sheet and, if there is one, the income statement. */
export const accountsOnBothSides = (
  report: EBilanzReport,
  c: ComputedReport,
): boolean =>
  (isOpening(report) ? ['bs.'] : ['bs.', 'is.']).every((side) =>
    c.details.some((d) => d.number && d.position.startsWith(side)),
  );

type Add = (code: string, message: string, positions?: string[]) => void;

function master(r: EBilanzReport, tax: Taxonomy, error: Add) {
  const c = r.company;
  const opening = isOpening(r);
  const blank = (v: string) => !v.trim();
  if (blank(c.name)) error('company_name', 'Der Firmenname fehlt.');
  if (blank(c.street) || !/^\d{5}$/.test(c.zip_code) || blank(c.city))
    error(
      'company_address',
      'Die Anschrift ist nicht vollständig (Straße, PLZ, Ort).',
    );
  if (c.tax_number && !validTaxNumber(c.tax_number))
    error(
      'tax_number_13',
      'Die 13-stellige ELSTER-Steuernummer hat nicht die richtige Form.',
    );
  // B.14.3.1.18: without a tax number an opening balance sheet needs BF4.
  if (!c.tax_number && r.kind !== 'opening')
    error('tax_number_13', 'Die 13-stellige ELSTER-Steuernummer fehlt.');
  if (!/^\d{4}$/.test(c.tax_office_number))
    error('tax_office_number', 'Die vierstellige Nummer des Finanzamts fehlt.');
  if (c.personal_tax_id && !validPersonalTaxId(c.personal_tax_id))
    error(
      'personal_tax_id',
      'Die Steuer-Identifikationsnummer ist nicht gültig.',
    );
  if (c.economic_id && !validEconomicId(c.economic_id))
    error(
      'economic_id',
      'Die Wirtschafts-Identifikationsnummer hat nicht die richtige Form (DE123456789-00001).',
    );
  if (blank(c.business))
    error('business', 'Der Gegenstand des Unternehmens fehlt.');
  const status = tax.company.get(`${LEGAL_STATUS}${c.legal_status}`);
  if (
    !status ||
    status.closed ||
    // Every group: a partner, not a company. The KGaA has two.
    status.forms.size > 2 ||
    !status.forms.has(r.form_group)
  )
    error('legal_status', 'Die Rechtsform passt nicht zu dieser E-Bilanz.');
  if (ONLY_TRADE.has(c.legal_status) && c.income !== 'trade')
    error('income', 'Diese Rechtsform hat nur Einkünfte aus Gewerbebetrieb.');

  // Dates, B.8.4 and B.14.3.1.2 to 8, B.18
  const { from, to, previous } = r.period;
  if (to < from) error('period', 'Das Geschäftsjahr endet vor seinem Beginn.');
  const nextYear = `${Number(from.slice(0, 4)) + 1}${from.slice(4)}`;
  if (!r.kind.startsWith('liquidation') && to >= nextYear)
    error('period', 'Ein Geschäftsjahr hat höchstens zwölf Monate.');
  if (opening && from !== to)
    error('period', 'Eine Eröffnungsbilanz gilt für einen Tag.');
  if (previous && previous.to >= from)
    error('previous_period', 'Das Vorjahr muss vor dem Geschäftsjahr liegen.');
  if (c.income === 'selfEmployment' && from.slice(0, 4) !== to.slice(0, 4))
    error(
      'period',
      'Bei selbständiger Arbeit ist das Geschäftsjahr das Kalenderjahr.',
    );
  // Interim and closing balance sheets of a liquidation are not checked, B.18.
  // The new version is accepted one year earlier; an opening balance sheet
  // may use the version of the year before.
  const fits =
    r.taxonomy === '6.9'
      ? from >= '2025-01-01' && (opening || from < '2027-01-01')
      : from >= '2026-01-01' && to < '2028-12-31';
  if (
    !fits &&
    r.kind !== 'liquidation_interim' &&
    r.kind !== 'liquidation_closing'
  )
    error(
      'taxonomy_year',
      `Für dieses Geschäftsjahr ist die Taxonomie ${r.taxonomy} nicht vorgesehen.`,
    );
}

function partners(r: EBilanzReport, error: Add) {
  if (!r.owners.length) {
    error('partners', 'Die Gesellschafter fehlen.');
    return;
  }
  const seen = new Set<number>();
  let parts = 0;
  for (const o of r.owners) {
    if (!o.name.trim())
      error('partner_name', `Gesellschafter ${o.number}: Der Name fehlt.`);
    if (!Number.isInteger(o.number) || o.number < 1 || o.number > 9999)
      error(
        'partner_number',
        `${ownerName(o)}: Die laufende Nummer ist nicht 1 bis 9999.`,
      );
    if (seen.has(o.number))
      error('partner_number', `Die laufende Nummer ${o.number} ist doppelt.`);
    seen.add(o.number);
    if (!o.group)
      error(
        'partner_group',
        `${ownerName(o)}: Die Stellung in der Gesellschaft fehlt.`,
      );
    else if (
      (OHG.has(r.company.legal_status) && !ONLY_OHG.includes(o.group)) ||
      (KG.has(r.company.legal_status) && !ONLY_KG.includes(o.group))
    )
      error(
        'partner_group',
        `${ownerName(o)}: Diese Stellung gibt es bei der Rechtsform nicht.`,
      );
    if (!o.tax_number && !o.personal_tax_id && !o.economic_id) {
      // 6.10 has a field for "not assigned yet", 6.9 has not.
      if (r.taxonomy === '6.9')
        error(
          'partner_tax_id',
          `${ownerName(o)}: Steuer-ID, Steuernummer oder Wirtschafts-ID fehlt.`,
        );
    }
    if (o.tax_number && !validTaxNumber(o.tax_number))
      error(
        'partner_tax_id',
        `${ownerName(o)}: Die Steuernummer ist nicht richtig.`,
      );
    if (o.tax_number && o.tax_number === r.company.tax_number)
      error(
        'partner_tax_id',
        `${ownerName(o)}: Die Steuernummer ist die der Gesellschaft.`,
      );
    if (o.personal_tax_id && !validPersonalTaxId(o.personal_tax_id))
      error(
        'partner_tax_id',
        `${ownerName(o)}: Die Steuer-ID ist nicht gültig.`,
      );
    if (o.economic_id && !validEconomicId(o.economic_id))
      error(
        'partner_tax_id',
        `${ownerName(o)}: Die Wirtschafts-ID ist nicht richtig.`,
      );
    if (
      !o.share ||
      !Number.isInteger(o.share.numerator) ||
      !Number.isInteger(o.share.denominator) ||
      o.share.numerator < 0 ||
      o.share.denominator < 1 ||
      o.share.numerator > o.share.denominator
    )
      error(
        'partner_share',
        `${ownerName(o)}: Der Anteil fehlt oder ist nicht richtig.`,
      );
    else parts += o.share.numerator / o.share.denominator;
  }
  if (r.owners.every((o) => o.share) && parts < 1 - 1e-9)
    error('partner_share', 'Die Anteile ergeben zusammen weniger als eins.');
  if (!r.owners.some((o) => o.group?.startsWith('genPartner')))
    error('partner_liable', 'Mindestens ein Gesellschafter muss voll haften.');
}

/** Result of balance sheet, income statement and its use, B.9.1, B.14.3.2.3. */
function corporation(r: EBilanzReport, c: ComputedReport, error: Add) {
  const EQUITY = 'bs.eqLiab.equity';
  const at = (id: string) => c.tax_values.get(id) ?? 0;
  const difference = at(
    `${EQUITY}.netIncome.taxBalanceGenerally.transferDiffTaxAccounts`,
  );
  const result = at('is.netIncome');
  if (r.balance_profit) {
    if (at(`${EQUITY}.profitLoss`) !== at('incomeUse.gainLoss'))
      error(
        'balance_profit',
        'Der Bilanzgewinn stimmt nicht mit der Ergebnisverwendung überein.',
      );
    if (at('incomeUse.gainLoss.netIncome') + difference !== result)
      error(
        'use_of_result',
        'Das Ergebnis der Verwendung stimmt nicht mit der GuV überein.',
      );
    if (!c.values.has(`${EQUITY}.profitLoss`))
      error('balance_profit', 'Der Bilanzgewinn fehlt.');
    if (
      c.values.has(`${EQUITY}.netIncome`) ||
      c.values.has(`${EQUITY}.retainedEarnings`)
    )
      error(
        'balance_profit',
        'Neben dem Bilanzgewinn darf kein Jahresergebnis und kein Vortrag stehen.',
      );
  } else {
    if (c.values.has(`${EQUITY}.profitLoss`))
      error('balance_profit', 'Ein Bilanzgewinn ist hier nicht vorgesehen.');
    if (at(`${EQUITY}.netIncome`) + difference !== result)
      error(
        'result',
        'Das Ergebnis der Bilanz stimmt nicht mit der GuV überein.',
      );
  }
  const planned = c.values.get('incomeUse.gainLoss.dividensPlanned');
  const paid = c.values.get(
    'incomeUse.distributionInLineWithLegalRequirements',
  );
  if (planned !== undefined && paid !== undefined && paid < planned)
    error('distribution', 'Die Ausschüttung ist kleiner als beschlossen.');
}

/** Calculation rules B.14.11, mandatory totals B.14.14, outline B.14.10. */
function sums(tax: Taxonomy, values: ReadonlyMap<string, number>, error: Add) {
  const parts = new Map<string, number>();
  for (const [id, value] of values) {
    const p = tax.positions.get(id);
    if (!p) continue;
    if (p.total)
      parts.set(
        p.total.id,
        (parts.get(p.total.id) ?? 0) + p.total.weight * value,
      );
    const above = p.parent ? tax.positions.get(p.parent) : undefined;
    if (above?.monetary && !values.has(above.id))
      error(
        'outline',
        `Zu „${shortLabel(tax, id)}“ fehlt die Position darüber.`,
        [id],
      );
  }
  for (const [id, sum] of parts) {
    const value = values.get(id);
    if (value !== sum)
      error(
        'sum',
        `„${shortLabel(tax, id)}“ ist ${euroText(value ?? 0)}, die Teile ergeben ${euroText(sum)}.`,
        [id],
      );
  }
  for (const [id, value] of values) {
    const p = tax.positions.get(id);
    if (p?.requirement === 'S' && value !== 0 && !parts.has(id) && !exempt(p))
      error(
        'total_without_parts',
        `„${shortLabel(tax, id)}“ ist eine Summe und braucht eine genauere Position.`,
        [id],
      );
  }
}
const exempt = (p: OfficialPosition) =>
  /^bs\.(ass\.deficitNotCoveredByCapital|eqLiab\.equity)(\.|$)/.test(p.id) &&
  !p.id.startsWith('bs.eqLiab.equity.netIncome.taxBalanceGenerally');
