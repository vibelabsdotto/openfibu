import { accountsOnBothSides } from './check';
import {
  CAPITAL_TABLE,
  isOpening,
  type AssetFigures,
  type ComputedReport,
} from './compute';
import { allowed, type OfficialPosition, type Role } from './official';
import type {
  EBilanzReport,
  ReportOwner,
  Revision,
  StatementKind,
} from './report';
import { cleanText, escapeXml } from './xml';

/** Writes the XBRL instance: master data (GCD) and figures (GAAP). Mandatory
 * fields without a value are sent empty on purpose (xsi:nil), B.14.2.
 *
 * Ported from nullkommanix (MIT, Copyright (c) 2026 Maximilian Köhlenbeck,
 * see LICENSE.nullkommanix). */

const NAMESPACES = {
  xbrli: 'http://www.xbrl.org/2003/instance',
  xbrldi: 'http://xbrl.org/2006/xbrldi',
  link: 'http://www.xbrl.org/2003/linkbase',
  xlink: 'http://www.w3.org/1999/xlink',
  xsi: 'http://www.w3.org/2001/XMLSchema-instance',
  iso4217: 'http://www.xbrl.org/2003/iso4217',
};
const GHB = 'report.id.statementType.tax.statementTypeTax.GHB';
const TAX_NUMBER = 'http://www.rzf-nrw.de/Steuernummer';

const KINDS: Record<StatementKind, string> = {
  annual: 'E',
  opening: 'EB',
  liquidation_opening: 'LAB',
  liquidation_interim: 'LZB',
  liquidation_closing: 'LSB',
  cessation: 'AB',
};
const REVISIONS: Record<Revision, string> = {
  first: 'E',
  corrected: 'B',
  changed: 'G',
  corrected_and_changed: 'BG',
};
const STANDARDS = { uniform: 'HAOE', commercial: 'HGBM', tax: 'AO' } as const;

/** Whole cents as euro with two places. */
export const decimal = (cents: number): string =>
  `${cents < 0 ? '-' : ''}${Math.floor(Math.abs(cents) / 100)}.${String(
    Math.abs(cents) % 100,
  ).padStart(2, '0')}`;

/** Parts of the report that are announced in the master data. An announced
 * part needs a value, a part that is not announced must not appear, B.9.2. */
export function reportParts(
  r: EBilanzReport,
  c: ComputedReport,
): Record<string, boolean> {
  const opening = isOpening(r);
  const owners = r.form_group !== 'corporation';
  return {
    B: !opening,
    EB: opening,
    GuV: !opening,
    EV: !opening && r.balance_profit,
    BVV: !opening,
    SGE: owners && !opening,
    SGEP: r.form_group === 'partnership' && !opening,
    KKE: c.capital.length > 0,
    BAL: c.assets.size > 0,
    STU: c.transfers.length > 0,
    KS: r.taxonomy === '6.9' ? accountsOnBothSides(r, c) : c.details.length > 0,
  };
}

const ROLES: Array<[Role, string[]]> = [
  ['balanceSheet', ['B', 'EB']],
  ['incomeStatement', ['GuV']],
  ['appropriationProfits', ['EV']],
  ['transfersTaxAssets', ['BVV']],
  ['determinationOfTaxableIncome', ['SGE']],
  ['determinationOfTaxableIncomeBusinessPartnership', ['SGEP']],
];

const partnerKey = (n: number) => String(n).padStart(4, '0');
const NIL = ' xsi:nil="true"/>';

export function writeInstance(r: EBilanzReport, c: ComputedReport): string {
  const tax = c.taxonomy;
  const parts = reportParts(r, c);
  const contexts: string[] = [];
  const facts: string[] = [];
  const day = r.period.to;

  const context = (
    id: string,
    period: { from: string; to: string } | string,
    dimensions = '',
  ) => {
    const time =
      typeof period === 'string'
        ? `<xbrli:instant>${period}</xbrli:instant>`
        : `<xbrli:startDate>${period.from}</xbrli:startDate><xbrli:endDate>${period.to}</xbrli:endDate>`;
    contexts.push(
      `<xbrli:context id="${id}"><xbrli:entity><xbrli:identifier scheme="${TAX_NUMBER}">${escapeXml(entity(r))}</xbrli:identifier></xbrli:entity><xbrli:period>${time}</xbrli:period>${dimensions ? `<xbrli:scenario>${dimensions}</xbrli:scenario>` : ''}</xbrli:context>`,
    );
  };
  const amount = (
    p: OfficialPosition,
    cents: number | null,
    at = p.instant ? 'I' : 'D',
  ) => {
    const tag = `de-gaap-ci:${p.id}`;
    if (cents === null)
      return `<${tag} contextRef="${at}"${p.monetary ? ' unitRef="EUR"' : ''}${NIL}`;
    return `<${tag} contextRef="${at}" unitRef="EUR" decimals="2">${decimal(cents)}</${tag}>`;
  };

  context('I', day);
  context('D', { from: r.period.from, to: day });
  facts.push(...masterData(r, c, parts));

  // -- figures ---------------------------------------------------------------
  const sent = new Set<string>();
  for (const [role, names] of ROLES) {
    if (!names.some((n) => parts[n])) continue;
    for (const p of tax.roles.get(role) ?? []) {
      if (p.heading || sent.has(p.id)) continue;
      const value = c.values.get(p.id);
      if (value !== undefined) facts.push(amount(p, value));
      else if (
        (p.requirement === 'M' || p.requirement === 'S') &&
        allowed(p, r.form_group, r.income_format, r.standard !== 'commercial')
      )
        facts.push(amount(p, null));
      else continue;
      sent.add(p.id);
    }
  }
  if (c.previous.size && r.period.previous) {
    const { from, to } = r.period.previous;
    context('IV', to);
    context('DV', { from, to });
    for (const role of ['balanceSheet', 'incomeStatement'] as const)
      for (const p of tax.roles.get(role) ?? []) {
        const value = c.previous.get(p.id);
        if (value !== undefined)
          facts.push(amount(p, value, p.instant ? 'IV' : 'DV'));
      }
  }

  // -- development of the capital accounts, B.19 ------------------------------
  if (parts.KKE) facts.push(`<de-gaap-ci:kke contextRef="I"${NIL}`);
  c.capital.forEach((row, i) => {
    const id = `K${i + 1}`;
    context(
      id,
      { from: r.period.from, to: day },
      `${member('dim_kindsOfEquityAccounts', row.kind)}${member('dim_taxTrans', 'dim_taxBal')}<xbrldi:typedMember dimension="de-gaap-ci:dim_partnerKey"><de-gaap-ci:dim_keyType>${partnerKey(row.owner)}</de-gaap-ci:dim_keyType></xbrldi:typedMember>`,
    );
    facts.push(...figures(row.figures, id, CAPITAL_TABLE));
  });

  // -- asset schedule, B.14.12 ------------------------------------------------
  const order = (tax.roles.get('balanceSheet') ?? []).filter((p) =>
    c.assets.has(p.id),
  );
  order.forEach((p, i) => {
    const id = `A${i + 1}`;
    context(
      id,
      { from: r.period.from, to: day },
      `${member('dim_changes.nt.ass.gross', p.id)}${member('dim_taxTrans', r.standard === 'commercial' ? 'dim_comBal' : 'dim_taxBal')}`,
    );
    facts.push(...figures(c.assets.get(p.id)!, id, 'all', 'gross', 'accDepr'));
  });

  /** Mandatory movements without a figure are sent empty. */
  function figures(row: AssetFigures, at: string, ...always: string[]) {
    const result: string[] = [];
    const prefix = always[0] === CAPITAL_TABLE ? CAPITAL_TABLE : '';
    for (const p of tax.tables.values()) {
      const capital = p.id.startsWith('table.kke.');
      if (prefix ? !p.id.startsWith(prefix) : capital) continue;
      const value = row[p.id];
      if (value || always.includes(p.id) || (prefix && value !== undefined))
        result.push(amount(p, value ?? 0, at));
      else if (
        (p.requirement === 'M' || p.requirement === 'S') &&
        p.forms.has(r.form_group)
      )
        result.push(amount(p, null, at));
    }
    return result;
  }

  // -- reconciliation, B.15 ---------------------------------------------------
  if (parts.STU) {
    const change = (name: string, cents: number) =>
      `<${name} contextRef="D" unitRef="EUR" decimals="2">${decimal(cents)}</${name}>`;
    facts.push(
      '<de-gaap-ci:hbst.transfer.kind><de-gaap-ci:hbst.transfer.kind.changeValue contextRef="D"/></de-gaap-ci:hbst.transfer.kind>',
    );
    for (const t of c.transfers) {
      const kind = t.id.startsWith('bs.ass')
        ? 'bsAss'
        : t.id.startsWith('bs.')
          ? 'bsEqLiab'
          : 'isChangeNetIncome';
      const tag = `de-gaap-ci:hbst.transfer.${kind}`;
      facts.push(
        `<${tag}><${tag}.name contextRef="D">de-gaap-ci:${t.id}</${tag}.name>${
          t.current || !t.earlier
            ? change(`${tag}.changeValueActualPeriod`, t.current)
            : ''
        }${t.earlier ? change(`${tag}.changeValuePreviousPeriod`, t.earlier) : ''}</${tag}>`,
      );
    }
  }

  // -- accounts, B.12 ----------------------------------------------------------
  if (parts.KS)
    for (const d of c.details) {
      // 6.9 has no field for it, and in the use of the result such an entry
      // must not stand alone, B.12.2.
      if (
        !d.number &&
        (r.taxonomy === '6.9' || d.position.startsWith('incomeUse.'))
      )
        continue;
      const tag = 'de-gaap-ci:detailedInformation.accountbalances';
      const text = (name: string, value: string) =>
        value
          ? `<${tag}.${name} contextRef="D">${escapeXml(value)}</${tag}.${name}>`
          : `<${tag}.${name} contextRef="D"${NIL}`;
      const row = 'de-gaap-ci:detailedInformation.accountBalances';
      facts.push(
        `<${row}>${text('positionName', `de-gaap-ci:${d.position}`)}${text('accountNumber', d.number)}${text(
          'accountDescription',
          d.number ? cleanText(d.name) || `Konto ${d.number}` : '',
        )}<${tag}.amount contextRef="D" unitRef="EUR" decimals="2">${decimal(d.amount)}</${tag}.amount>${
          r.taxonomy === '6.9'
            ? ''
            : text('notPossible', d.number ? '' : 'true')
        }</${row}>`,
      );
    }

  const space = { ...NAMESPACES, ...namespaces(tax.date) };
  const root = Object.entries(space)
    .map(([prefix, uri]) => `xmlns:${prefix}="${uri}"`)
    .join(' ');
  const gcd = space['de-gcd'];
  const gaap = space['de-gaap-ci'];
  return [
    `<xbrli:xbrl ${root}>`,
    `<link:schemaRef xlink:type="simple" xlink:href="${gcd}/de-gcd-${tax.date}-shell.xsd"/>`,
    `<link:schemaRef xlink:type="simple" xlink:href="${gaap}/de-gaap-ci-${tax.date}-shell-fiscal.xsd"/>`,
    ...contexts,
    '<xbrli:unit id="EUR"><xbrli:measure>iso4217:EUR</xbrli:measure></xbrli:unit>',
    '<xbrli:unit id="PURE"><xbrli:measure>xbrli:pure</xbrli:measure></xbrli:unit>',
    ...facts,
    '</xbrli:xbrl>',
  ].join('\n');
}

const namespaces = (date: string) => ({
  'de-gcd': `http://www.xbrl.de/taxonomies/de-gcd-${date}`,
  'de-gaap-ci': `http://www.xbrl.de/taxonomies/de-gaap-ci-${date}`,
});
const member = (dimension: string, value: string) =>
  `<xbrldi:explicitMember dimension="de-gaap-ci:${dimension}">de-gaap-ci:${value}</xbrldi:explicitMember>`;
/** Without a tax number yet, the office stands for the company. */
const entity = (r: EBilanzReport) =>
  r.company.tax_number || r.company.tax_office_number || '0';

function masterData(
  r: EBilanzReport,
  c: ComputedReport,
  parts: Record<string, boolean>,
): string[] {
  const tax = c.taxonomy;
  const opening = isOpening(r);
  const field = (name: string, value?: string | null, attributes = '') => {
    const tag = `de-gcd:genInfo.${name}`;
    const text = value ? cleanText(value) : '';
    return text
      ? `<${tag} contextRef="D"${attributes}>${escapeXml(text)}</${tag}>`
      : `<${tag} contextRef="D"${attributes}${NIL}`;
  };
  const tuple = (name: string, ...content: string[]) =>
    `<de-gcd:genInfo.${name}>${content.join('')}</de-gcd:genInfo.${name}>`;
  /** The empty element itself is the statement. */
  const choice = (name: string, element: string) =>
    tuple(name, `<de-gcd:genInfo.${element} contextRef="D"/>`);
  const mandatory = (name: string) => {
    const f = tax.company.get(`genInfo.${name}`);
    return f?.requirement === 'M' && f.forms.has(r.form_group);
  };

  const base = 'report.id.reportElement.reportElements';
  const NOT_YET = `${base}.transmissionNotYetPossible`;
  const known = [...tax.company.keys()]
    .filter((id) => id.startsWith(`genInfo.${base}.`))
    .map((id) => id.slice(`genInfo.${base}.`.length));
  const elements = known
    .filter((k) => k !== 'head' && k !== 'transmissionNotYetPossible')
    .flatMap((k) =>
      parts[k]
        ? [`<de-gcd:genInfo.${base}.${k} contextRef="D"/>`]
        : mandatory(`${base}.${k}`)
          ? [field(`${base}.${k}`)]
          : [],
    );

  const { company, period } = r;
  const partnership = r.form_group === 'partnership';
  const previous = period.previous;
  const vessels = 'company.id.entityWithTaxablePurposeBusiness';
  const branch = 'company.id.domesticBranchOfForeignCompany';
  const owners: Array<ReportOwner | null> =
    r.form_group === 'sole_proprietor'
      ? []
      : r.owners.length
        ? r.owners
        : [null];
  return [
    field('doc.id.generationDate', r.generated_on),
    choice('report.id.reportStatus', 'report.id.reportStatus.reportStatus.E'),
    choice(
      'report.id.revisionStatus',
      `report.id.revisionStatus.revisionStatus.${REVISIONS[r.revision]}`,
    ),
    tuple('report.id.reportElement', ...elements),
    // Only in 6.9: why there are no accounts.
    ...(mandatory(NOT_YET)
      ? [
          field(
            NOT_YET,
            parts.KS
              ? null
              : 'Es liegen nicht zu Bilanz und GuV Kontensalden vor.',
          ),
        ]
      : []),
    choice(
      'report.id.statementType',
      `report.id.statementType.statementType.${KINDS[r.kind]}`,
    ),
    // Other legal forms name one of the choices without a value, B.14.3.1.11.
    tuple(
      'report.id.statementType.tax',
      partnership ? `<de-gcd:genInfo.${GHB} contextRef="D"/>` : field(GHB),
    ),
    field(
      'report.id.incomeStatementendswithBalProfit',
      String(!opening && r.balance_profit),
    ),
    choice(
      'report.id.accountingStandard',
      `report.id.accountingStandard.accountingStandard.${STANDARDS[r.standard]}`,
    ),
    choice(
      'report.id.specialAccountingStandard',
      'report.id.specialAccountingStandard.K',
    ),
    choice(
      'report.id.incomeStatementFormat',
      `report.id.incomeStatementFormat.incomeStatementFormat.${r.income_format}`,
    ),
    choice(
      'report.id.consolidationRange',
      'report.id.consolidationRange.consolidationRange.EA',
    ),
    tuple(
      'report.id.accordingTo',
      field('report.id.accordingTo.name'),
      tuple(
        'report.id.accordingTo.idNo',
        ...['ST13', 'STWID', 'BF4'].map((k) =>
          field(`company.id.idNo.type.companyId.${k}`),
        ),
      ),
      field('report.id.accordingTo.yearEnd'),
    ),
    field('report.period.fiscalYearBegin', period.from),
    // An opening balance sheet has no end of the year, B.14.3.1.
    field('report.period.fiscalYearEnd', opening ? null : period.to),
    field('report.period.balSheetClosingDate', period.to),
    field('report.period.fiscalPreviousYearBegin', previous?.from),
    field('report.period.fiscalPreviousYearEnd', previous?.to),
    field('report.period.balSheetClosingDatePreviousYear', previous?.to),
    field('company.id.name', company.name),
    choice(
      'company.id.legalStatus',
      `company.id.legalStatus.legalStatus.${company.legal_status}`,
    ),
    field('company.id.location.street', company.street),
    field('company.id.location.houseNo', company.house_no),
    field('company.id.location.zipCode', company.zip_code),
    field('company.id.location.city', company.city),
    field('company.id.location.country', company.country),
    tuple(
      'company.id.idNo',
      field('company.id.idNo.type.companyId.ST13', company.tax_number),
      field('company.id.idNo.type.companyId.STID', company.personal_tax_id),
      field('company.id.idNo.type.companyId.STWID', company.economic_id),
      field('company.id.idNo.type.companyId.BF4', company.tax_office_number),
    ),
    field('company.id.business', company.business),
    choice(
      'company.id.incomeClassification',
      `company.id.incomeClassification.${company.income}`,
    ),
    ...(partnership ? [field('company.id.optionKStGs1a', 'false')] : []),
    tuple(vessels, field(`${vessels}.merchantVesselsInInternationalTraffic`)),
    tuple(branch, field(`${branch}.other`)),
    ...owners.map(ownerData),
  ];

  function ownerData(o: ReportOwner | null): string {
    const b = 'company.id.shareholder';
    const status = `${b}.legalStatus.legalStatus.${o?.legal_status ?? 'NPP'}`;
    const unknown = o && !o.tax_number && !o.personal_tax_id && !o.economic_id;
    return tuple(
      b,
      field(`${b}.name`, o?.name),
      ...(o?.first_name ? [field(`${b}.FirstName`, o.first_name)] : []),
      // The same key links the partner with the capital accounts.
      field(`${b}.id`, o && partnerKey(o.number)),
      ...(partnership && o
        ? [
            choice(`${b}.group`, `${b}.group.${o.group}`),
            field(
              `${b}.currentnumber`,
              String(o.number),
              ' unitRef="PURE" decimals="0"',
            ),
          ]
        : []),
      field(`${b}.taxnumber`, o?.tax_number),
      field(`${b}.taxid`, o?.personal_tax_id),
      field(`${b}.WID`, o?.economic_id),
      ...(partnership && unknown && r.taxonomy !== '6.9'
        ? [field(`${b}.idNotAssigned`, 'true')]
        : []),
      o
        ? choice(`${b}.legalStatus`, status)
        : tuple(`${b}.legalStatus`, field(status)),
      tuple(
        `${b}.ShareDivideKey`,
        field(
          `${b}.ShareDivideKey.numerator`,
          o?.share && String(o.share.numerator),
        ),
        field(
          `${b}.ShareDivideKey.denominator`,
          o?.share && String(o.share.denominator),
        ),
      ),
      ...(partnership && o
        ? [
            field(
              `${b}.SpecialBalanceRequired`,
              String(o.special_balance_sheet),
            ),
            field(
              `${b}.extensionRequired`,
              String(o.supplementary_balance_sheet),
            ),
          ]
        : []),
    );
  }
}
