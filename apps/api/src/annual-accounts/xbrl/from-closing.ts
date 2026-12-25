import { ebilanzStatus } from '../../legal-forms/ebilanz-status';
import type { ClosingContent } from '../closing';
import type { EBilanzFiles, PositionAmount } from '../ebilanz';
import type { AccountShare, AnnualStatements } from '../statements';
import {
  accountPosition,
  EQUITY_POSITIONS,
  POSITIONS,
  VAT_POSITIONS,
} from '../taxonomy';
import { taxOfficeNumber } from '../tax-number';
import { addressParts, equityMovement } from '../equity-movement';
import { taxonomyFor } from './official';
import type {
  EBilanzReport,
  ReportAssetRow,
  ReportIssue,
  ReportPosition,
  ReportTransfer,
  TaxonomyVersion,
} from './report';

/** The guided closing of a corporation as input of the E-Bilanz. Reads only
 * what the closing states, so a frozen version gives the same file later. */

export type ClosingReport = 'annual' | 'opening';

/** Problems of the closing the generator cannot see. The others are checks of
 * the import file for another program and have their own check here. */
const CLOSING_ISSUES = new Set([
  'account_without_position',
  'account_decision',
  'statements_open',
  'deviations_unknown',
  'opening_capital',
  'position_totals',
  'position_result',
  'legal_form_pending',
]);

const PROPERTY_TAX = '7680';
const OTHER_TAXES = 'is.netIncome.otherTaxes.other';

/** Positions of the closing in the words of the taxonomy version. The mapping
 * of accounts is written for 6.9; 6.10 has a field of its own for the property
 * tax. */
function reportPositions(
  positions: readonly PositionAmount[],
  version: TaxonomyVersion,
): ReportPosition[] {
  return positions.flatMap((p) => {
    const property =
      version !== '6.9' && p.id === OTHER_TAXES
        ? p.accounts.filter((a) => a.number === PROPERTY_TAX)
        : [];
    if (!property.length) return [p];
    const amount = property.reduce((sum, a) => sum + a.amount, 0);
    const rest = p.accounts.filter((a) => a.number !== PROPERTY_TAX);
    return [
      { id: 'is.netIncome.otherTaxes.GrSt', amount, accounts: property },
      ...(rest.length
        ? [{ id: p.id, amount: p.amount - amount, accounts: rest }]
        : []),
    ];
  });
}

/** Balance sheet and income statement of the year before. */
function previousPositions(
  s: AnnualStatements,
  c: ClosingContent,
): Array<{ id: string; amount: number }> {
  const amounts = new Map<string, number>();
  const add = (id: string, amount: number) =>
    amount !== 0 && amounts.set(id, (amounts.get(id) ?? 0) + amount);
  const mapping = {
    decisions: decisionsOf(c),
    overrides: c.account_positions,
  };
  let vat = 0;
  /** Debit positive. */
  const book = (account: AccountShare, debit: number) => {
    const at = accountPosition(account.number, mapping);
    if (at.kind === 'vat') vat += debit;
    if (at.kind !== 'position') return;
    const natural =
      POSITIONS.get(at.position)!.balance === 'debit' ? debit : -debit;
    if (natural < 0 && at.opposite) add(at.opposite, -natural);
    else add(at.position, natural);
  };
  for (const line of s.assets) for (const a of line.accounts) book(a, a.amount);
  for (const line of s.liabilities)
    for (const a of line.accounts) book(a, -a.amount);
  for (const line of s.income)
    for (const a of line.accounts) book(a, -line.sign * a.amount);
  add(vat >= 0 ? VAT_POSITIONS.debit : VAT_POSITIONS.credit, Math.abs(vat));
  const EQUITY = 'bs.eqLiab.equity';
  if (s.equity.after_appropriation)
    add(`${EQUITY}.profitLoss`, s.equity.balance_profit);
  else {
    add(`${EQUITY}.retainedEarnings`, s.equity.carry_forward);
    add(`${EQUITY}.netIncome`, s.equity.net_income);
  }
  add('bs.ass.deficitNotCoveredByCapital', s.equity.deficit);
  add(`${EQUITY}.deficitNotCoveredByCapital`, s.equity.deficit);
  return [...amounts].map(([id, amount]) => ({ id, amount }));
}

const decisionsOf = (c: ClosingContent) =>
  Object.fromEntries(
    Object.entries(c.answers).flatMap(([key, value]) =>
      key.startsWith('account_') &&
      (value === 'deductible' || value === 'not_deductible')
        ? [[key.slice('account_'.length), value]]
        : [],
    ),
  ) as Record<string, 'deductible' | 'not_deductible'>;

function assetRows(c: ClosingContent): ReportAssetRow[] {
  const rows = new Map<string, ReportAssetRow>();
  for (const row of c.asset_schedule.rows) {
    const at = accountPosition(row.account, {
      overrides: c.account_positions,
    });
    if (at.kind !== 'position') continue;
    const sum = rows.get(at.position) ?? {
      id: at.position,
      cost_start: 0,
      additions: 0,
      disposals: 0,
      transfers: 0,
      depreciation_start: 0,
      depreciation_year: 0,
      depreciation_extraordinary: 0,
      depreciation_special: 0,
      depreciation_disposals: 0,
      depreciation_transfers: 0,
      write_ups: 0,
    };
    sum.cost_start += row.cost_start;
    sum.additions += row.additions;
    sum.disposals += row.disposals;
    sum.depreciation_start += row.depreciation_start;
    sum.depreciation_year += row.depreciation_year;
    sum.depreciation_disposals += row.depreciation_disposals;
    rows.set(at.position, sum);
  }
  return [...rows.values()];
}

/** Changes from the commercial to the tax balance sheet. The closing states
 * the effect on the result and equity, a position has its own sign. */
function transfersOf(c: ClosingContent): {
  transfers: ReportTransfer[];
  missing: string[];
} {
  const missing: string[] = [];
  const transfers = (c.adjustments ?? []).flatMap((a) => {
    const position = a.position ? POSITIONS.get(a.position) : undefined;
    if (!position) {
      missing.push(a.label);
      return [];
    }
    const sign = position.balance === 'debit' ? 1 : -1;
    return [
      {
        id: position.id,
        current: sign * a.amount || 0,
        earlier: sign * (a.earlier ?? 0) || 0,
      },
    ];
  });
  return { transfers, missing };
}

/** § 2 Abs. 1 EStG: only the owners can have another kind of income. */
const INCOME: Partial<Record<string, EBilanzReport['company']['income']>> = {
  freelance: 'selfEmployment',
  agriculture: 'forestryAndAgriculture',
};

/** B.18: corporations send balance sheets of their own while they are wound up.
 * Partnerships keep their normal years, § 148 Abs. 4 HGB. */
function statementKind(
  c: ClosingContent,
  opening: boolean,
): EBilanzReport['kind'] {
  const winding = c.links?.liquidation;
  if (!winding?.own_years) return opening ? 'opening' : 'annual';
  if (opening) return 'liquidation_opening';
  return winding.ends ? 'liquidation_closing' : 'liquidation_interim';
}

/** null: the closing has no such balance sheet. */
export function reportFromClosing(
  c: ClosingContent,
  which: ClosingReport,
  /** Date in the file, YYYY-MM-DD. */
  generatedOn: string,
): { report: EBilanzReport; issues: ReportIssue[] } | null {
  const files: EBilanzFiles | null =
    which === 'annual' ? c.ebilanz : c.opening_ebilanz;
  if (!files) return null;
  const opening = which === 'opening';
  const { period, company, answers } = c;
  const text = (key: string) => {
    const value = answers[key];
    return typeof value === 'string' ? value.trim() : '';
  };
  const issues: ReportIssue[] = files.issues
    .filter((i) => CLOSING_ISSUES.has(i.code))
    .map((i) => ({
      level: 'error',
      code: i.code,
      message: i.accounts?.length
        ? `${i.message} ${i.accounts.map((a) => `${a.number} ${a.name}`).join(', ')}`
        : i.message,
    }));
  const problem = (code: string, message: string) =>
    issues.push({ level: 'error', code, message });
  const form = c.ebilanz_form?.[which] ?? null;
  const status = ebilanzStatus(company.legal_form_key);
  // Years without a stored version get the newest one and the check refuses.
  const version: TaxonomyVersion =
    taxonomyFor(period.from, period.to) ?? '6.10';
  const [street, house_no] = addressParts(company.street);
  const address = {
    street,
    house_no,
    zip_code: company.zip,
    city: company.city,
    country: 'Deutschland',
  };
  if (!company.managers.length)
    problem('sender', 'Wer sendet die E-Bilanz? Name und Anschrift fehlen.');

  const { transfers, missing } = opening
    ? { transfers: [], missing: [] }
    : transfersOf(c);
  if (missing.length)
    problem(
      'adjustment_position',
      `Bei diesen Abweichungen fehlt die Position der Bilanz: ${missing.join(', ')}.`,
    );
  // One balance sheet for both purposes, or the commercial one with its
  // reconciliation. Only the second may show the year before, B.8.3.
  const commercial = transfers.length > 0;
  const equity = equityMovement(
    c.statements,
    c.previous_statements,
    c.opening_statements,
  );
  return {
    issues,
    report: {
      taxonomy: version,
      form_group: status?.form_group ?? 'corporation',
      kind: statementKind(c, opening),
      revision:
        (opening
          ? c.ebilanz_form?.opening_corrected
          : c.ebilanz_form?.corrected) ||
        files.ini.includes('\r\nrevisionStatus=B\r\n')
          ? 'corrected'
          : 'first',
      standard: commercial ? 'commercial' : 'uniform',
      balance_profit:
        !opening &&
        files.positions.some((p) => p.id === EQUITY_POSITIONS.balance_profit),
      income_format: 'GKV',
      generated_on: generatedOn,
      period: {
        from: period.from,
        to: opening ? period.from : period.to,
        previous: opening ? null : c.previous_period,
      },
      company: {
        name: company.name,
        legal_status: status?.legal_status ?? '',
        ...address,
        tax_number: text('tax_number'),
        tax_office_number: taxOfficeNumber(answers),
        personal_tax_id: text('owner_tax_id'),
        economic_id: text('economic_id'),
        business: text('business'),
        income: INCOME[c.traits?.activity ?? 'commercial'] ?? 'trade',
      },
      sender: company.managers.length
        ? {
            name: company.managers[0],
            ...address,
            phone: company.phone,
            email: company.email,
          }
        : null,
      // Tax numbers and kind of the owners are not part of the closing, so the
      // optional list stays empty instead of incomplete.
      owners: form?.owners ?? [],
      positions: reportPositions(files.positions, version),
      previous_positions:
        commercial && c.previous_statements
          ? previousPositions(c.previous_statements, c)
          : [],
      capital: form?.capital ?? [],
      asset_schedule: opening ? [] : assetRows(c),
      equity: opening
        ? null
        : form
          ? form.equity
          : {
              opening: equity.opening,
              adjustments: 0,
              contributions: equity.contributions,
              withdrawals: equity.withdrawals,
            },
      tax_adjustments: form?.tax_adjustments ?? [],
      transfers,
    },
  };
}
