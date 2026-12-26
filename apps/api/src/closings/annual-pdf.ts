import PDFDocument from 'pdfkit';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AnnualClosing } from '../annual-accounts/closing';
import type { FormLine, FormSet } from '../annual-accounts/forms';
import type { CapitalEntry } from '../annual-accounts/xbrl/report';
import {
  isCashClosing,
  type CashClosing,
} from '../annual-accounts/cash-closing';
import {
  ENTRY_ACCOUNTS,
  type BookingProposal,
} from '../annual-accounts/proposals';
import {
  firstTraits,
  hasOwners,
  hasPartners,
  isCorporateTaxed,
  paysTradeTax,
  type ClosingTraits,
} from '../annual-accounts/traits';
import { day, money } from './annual-pdf-format';
import { today } from '../legal-forms/legal-forms.service';
import { capitalNames, resolutionText } from './resolution-text';
import type { FormStatements } from '../appropriations/form-statements';
import {
  balanceLayout,
  type AccountShare,
  type AnnualStatements,
  type StatementLine,
} from '../annual-accounts/statements';

/** PDF pages of a closing. They only show values, nothing is calculated here
 * except sums over the rows of a table. */

const LEFT = 50;
const INK = '#16232e';
const MUTED = '#4a5a66';
const RULE = '#c9d1d6';
const REGULAR = 'ClosingSans';
const BOLD = 'ClosingSans-Bold';

function fonts(doc: PDFKit.PDFDocument): void {
  for (const up of [
    ['..', '..'],
    ['..', '..', '..'],
  ]) {
    const dir = join(__dirname, ...up, 'assets', 'fonts');
    const regular = join(dir, 'LiberationSans-Regular.ttf');
    if (!existsSync(regular)) continue;
    doc.registerFont(REGULAR, regular);
    doc.registerFont(BOLD, join(dir, 'LiberationSans-Bold.ttf'));
    return;
  }
  throw new Error('closing font assets missing (apps/api/assets/fonts)');
}

interface Column {
  label: string;
  /** Share of the page width. */
  share: number;
  right?: boolean;
}
interface Row {
  cells: string[];
  bold?: boolean;
  muted?: boolean;
  indent?: number;
  /** Line above, for sums. */
  rule?: boolean;
}

export interface PdfOptions {
  /** Not frozen yet: every page says so. */
  draft: boolean;
  /** Somebody has to sign and the signed document is not on file yet. */
  unsigned: boolean;
  /** Fixed time, so that the same closing gives the same bytes. */
  created: Date;
}

/** What the page is until it is frozen and signed. The document that is
 * printed for the signature carries no such note. */
export const draftNote = (options: PdfOptions, toSign = false): string =>
  options.draft
    ? 'Entwurf, noch nicht festgehalten.'
    : options.unsigned && !toSign
      ? 'Entwurf, noch nicht unterschrieben.'
      : '';
/** The day of the adoption once it has happened. The date can be entered
 * before the meeting. */
export const adoptedDay = (
  c: Pick<AnnualClosing, 'resolution'>,
  options: PdfOptions,
): string | null => {
  const on = c.resolution?.adopted_on;
  return on && !options.draft && !options.unsigned && on <= today() ? on : null;
};

class Page {
  private readonly width: number;
  constructor(
    readonly doc: PDFKit.PDFDocument,
    private readonly company: string,
  ) {
    this.width = doc.page.width - 2 * LEFT;
  }
  private room(height: number) {
    if (this.doc.y + height > this.doc.page.height - 70) this.doc.addPage();
  }
  title(text: string, sub = '') {
    this.doc
      .font(REGULAR)
      .fontSize(9)
      .fillColor(MUTED)
      .text(this.company, LEFT, this.doc.y, { width: this.width });
    this.doc
      .moveDown(0.3)
      .font(BOLD)
      .fontSize(16)
      .fillColor(INK)
      .text(text, { width: this.width });
    if (sub)
      this.doc
        .moveDown(0.2)
        .font(REGULAR)
        .fontSize(10)
        .fillColor(MUTED)
        .text(sub, { width: this.width });
    this.doc.moveDown(1);
  }
  heading(text: string) {
    this.room(70);
    this.doc
      .moveDown(0.6)
      .font(BOLD)
      .fontSize(11)
      .fillColor(INK)
      .text(text, LEFT, this.doc.y, { width: this.width });
    this.doc.moveDown(0.4);
  }
  text(text: string, muted = false) {
    this.doc.font(REGULAR).fontSize(9.5);
    this.room(this.doc.heightOfString(text, { width: this.width }));
    this.doc
      .fillColor(muted ? MUTED : INK)
      .text(text, LEFT, this.doc.y, { width: this.width });
    this.doc.moveDown(0.5);
  }
  table(columns: Column[], rows: Row[], size = 9) {
    const { doc } = this;
    const total = columns.reduce((a, c) => a + c.share, 0);
    const widths = columns.map((c) => (c.share / total) * this.width);
    const draw = (row: Row, head = false) => {
      const cells = row.cells.slice(0, columns.length);
      doc.font(row.bold || head ? BOLD : REGULAR).fontSize(size);
      const boxes = widths.map((w, i) => {
        const pad = i === 0 ? (row.indent ?? 0) * 12 : 0;
        return { pad, width: w - pad - 6 };
      });
      const height =
        Math.max(
          ...cells.map((c, i) =>
            doc.heightOfString(c || ' ', { width: boxes[i].width }),
          ),
        ) + 4;
      if (!head && doc.y + height > doc.page.height - 70) {
        doc.addPage();
        header();
        doc.font(row.bold ? BOLD : REGULAR).fontSize(size);
      }
      const y = doc.y;
      if (row.rule)
        doc
          .moveTo(LEFT, y)
          .lineTo(LEFT + this.width, y)
          .lineWidth(0.6)
          .strokeColor(RULE)
          .stroke();
      let x = LEFT;
      doc.fillColor(row.muted || head ? MUTED : INK);
      cells.forEach((cell, i) => {
        doc.text(cell, x + boxes[i].pad, y + 2, {
          width: boxes[i].width,
          align: columns[i].right ? 'right' : 'left',
        });
        x += widths[i];
      });
      doc.x = LEFT;
      doc.y = y + height;
    };
    const header = () => {
      if (!columns.some((c) => c.label)) return;
      draw({ cells: columns.map((c) => c.label) }, true);
      doc
        .moveTo(LEFT, doc.y)
        .lineTo(LEFT + this.width, doc.y)
        .lineWidth(0.6)
        .strokeColor(RULE)
        .stroke();
      doc.y += 2;
    };
    if (doc.y > doc.page.height - 130) doc.addPage();
    header();
    rows.forEach((r) => draw(r));
    doc.y += 8;
  }
  signatures(place: string, date: string | null, names: string[]) {
    const { doc } = this;
    for (const name of names.length ? names : ['']) {
      this.room(80);
      doc.y += 40;
      const y = doc.y;
      const half = this.width / 2 - 10;
      const when = [place, date ? day(date) : ''].filter(Boolean).join(', ');
      if (when)
        doc
          .font(REGULAR)
          .fontSize(9.5)
          .fillColor(INK)
          .text(when, LEFT, y - 14, { width: half });
      for (const [x, label] of [
        [LEFT, 'Ort, Datum'],
        [LEFT + half + 20, name || 'Unterschrift'],
      ] as const) {
        doc
          .moveTo(x, y)
          .lineTo(x + half, y)
          .lineWidth(0.6)
          .strokeColor(MUTED)
          .stroke();
        doc
          .font(REGULAR)
          .fontSize(8.5)
          .fillColor(MUTED)
          .text(label, x, y + 4, { width: half });
      }
      doc.x = LEFT;
      doc.y = y + 20;
    }
  }
}

function render(
  title: string,
  company: string,
  options: PdfOptions,
  draw: (page: Page) => void,
  { landscape = false, toSign = false } = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: landscape ? 'landscape' : 'portrait',
      margin: LEFT,
      bufferPages: true,
      info: {
        Title: title,
        CreationDate: options.created,
        ModDate: options.created,
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      fonts(doc);
      doc.font(REGULAR);
      draw(new Page(doc, company));
      const { start, count } = doc.bufferedPageRange();
      for (let i = start; i < start + count; i++) {
        doc.switchToPage(i);
        // Writing below the margin would start a new page.
        doc.page.margins.bottom = 0;
        doc
          .font(REGULAR)
          .fontSize(8)
          .fillColor(MUTED)
          .text(
            `${[draftNote(options, toSign), title].filter(Boolean).join(' ')}. Seite ${i + 1} von ${count}`,
            LEFT,
            doc.page.height - 40,
            { width: doc.page.width - 2 * LEFT, lineBreak: false },
          );
      }
      doc.end();
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

const companyLine = (c: Pick<AnnualClosing, 'company'>): string =>
  [
    c.company.name,
    c.company.registered_office,
    [c.company.register_court, c.company.register_number]
      .filter(Boolean)
      .join(' '),
  ]
    .filter(Boolean)
    .join(', ');
const yearText = (c: Pick<AnnualClosing, 'period' | 'links'>): string =>
  `${c.period.short ? 'Rumpfgeschäftsjahr' : 'Geschäftsjahr'} ${day(c.period.from)} bis ${day(c.period.to)}${c.links?.liquidation ? ', in Auflösung' : ''}`;
/** Versions without traits are from the time of GmbH and UG only. */
export const traitsOf = (c: AnnualClosing): ClosingTraits =>
  c.traits ?? firstTraits(c.reserve !== null);
/** Last accounts of a winding up. */
const isFinal = (c: AnnualClosing): boolean => !!c.links?.liquidation?.ends;

function balanceRows(
  lines: readonly StatementLine[],
  before: readonly StatementLine[] | null,
  totalLabel: string,
): Row[] {
  const previous = new Map(before?.map((l) => [l.key, l]));
  const old = (key: string) =>
    before ? money(previous.get(key)?.amount ?? 0) : '';
  const rows: Row[] = [];
  let total = 0;
  let totalBefore = 0;
  for (const l of lines) {
    const was = previous.get(l.key)?.amount ?? 0;
    if (l.depth === 1) {
      total += l.amount;
      totalBefore += was;
    }
    if (l.amount === 0 && was === 0) continue;
    rows.push({
      cells: [`${l.number} ${l.label}`.trim(), money(l.amount), old(l.key)],
      bold: l.depth === 1,
      indent: l.depth - 1,
    });
    for (const m of l.memos)
      rows.push({
        cells: [
          `${m.label}: ${money(m.amount)} €${
            before
              ? ` (Vorjahr ${money(
                  previous.get(l.key)?.memos.find((p) => p.label === m.label)
                    ?.amount ?? 0,
                )} €)`
              : ''
          }`,
          '',
          '',
        ],
        muted: true,
        indent: l.depth,
      });
  }
  rows.push({
    cells: [totalLabel, money(total), before ? money(totalBefore) : ''],
    bold: true,
    rule: true,
  });
  return rows;
}
/** Capital accounts can end within the year: the line of the year before still
 * needs its place, § 265 Abs. 2 HGB. */
function withPrevious(
  lines: readonly StatementLine[],
  before: readonly StatementLine[] | null,
): StatementLine[] {
  const result = [...lines];
  before?.forEach((line, i) => {
    if (!line.amount || result.some((l) => l.key === line.key)) return;
    const at = result.findIndex((l) => l.key === before[i - 1]?.key);
    result.splice(at + 1, 0, { ...line, amount: 0, accounts: [], memos: [] });
  });
  return result;
}
/** Without a previous year the amounts move to the right edge. */
const threeColumns = (now: string, before: string): Column[] => [
  { label: '', share: before ? 68 : 84 },
  { label: now, share: 16, right: true },
  ...(before ? [{ label: before, share: 16, right: true }] : []),
];

function balanceSheet(
  page: Page,
  s: AnnualStatements,
  before: AnnualStatements | null,
  layout: 'micro' | 'full',
  labels: [string, string],
) {
  const lines = (list: readonly StatementLine[]) =>
    layout === 'full' ? list : balanceLayout(list, layout);
  for (const [title, side, total] of [
    ['Aktiva', 'assets', 'Summe Aktiva'],
    ['Passiva', 'liabilities', 'Summe Passiva'],
  ] as const) {
    page.heading(title);
    page.table(
      threeColumns(...labels),
      balanceRows(
        withPrevious(lines(s[side]), before && lines(before[side])),
        before && lines(before[side]),
        total,
      ),
    );
  }
}

export function annualAccountsPdf(
  c: AnnualClosing,
  options: PdfOptions,
): Promise<Buffer> {
  const before = c.previous_statements;
  const labels: [string, string] = [
    `${day(c.period.to)} €`,
    c.previous_period ? `${day(c.previous_period.to)} €` : '',
  ];
  return render(
    `Jahresabschluss ${c.period.year}`,
    companyLine(c),
    options,
    (page) => {
      page.title(
        `${isFinal(c) ? 'Schlussbilanz' : 'Jahresabschluss'} zum ${day(c.period.to)}`,
        yearText(c),
      );
      balanceSheet(page, c.statements, before, 'full', labels);
      if (c.notes.length) {
        page.heading('Angaben unter der Bilanz');
        c.notes.forEach((n) => page.text(n));
      }
      page.doc.addPage();
      page.title(
        'Gewinn- und Verlustrechnung',
        `Gesamtkostenverfahren, ${yearText(c)}`,
      );
      const previous = new Map(before?.income.map((l) => [l.key, l.amount]));
      const rows: Row[] = [];
      let heading = '';
      for (const l of c.statements.income) {
        const was = previous.get(l.key) ?? 0;
        if (l.heading) heading = l.heading;
        const result = l.key === '15' || l.key === '17';
        if (l.amount === 0 && was === 0 && !result) continue;
        const label = `${l.number} ${l.label}`;
        if (heading && (l.heading === heading || /^b\)/.test(l.number))) {
          rows.push({ cells: [heading, '', ''], indent: 0 });
          heading = '';
        }
        rows.push({
          cells: [
            label,
            // Expenses are shown as deductions.
            money(l.sign * l.amount),
            before ? money(l.sign * was) : '',
          ],
          bold: result,
          rule: result,
        });
      }
      const e = c.statements.equity;
      if ('result_use' in c.statements) {
        // Every form but GmbH and UG, § 158 Abs. 1 AktG as the model.
        const now = (c.statements as FormStatements).result_use;
        const was = before && (before as FormStatements).result_use;
        const keys = [...now, ...(was ?? [])];
        rows.push(
          ...keys
            .filter((u, i) => keys.findIndex((k) => k.key === u.key) === i)
            .sort((a, b) =>
              a.key === 'profit' ? 1 : b.key === 'profit' ? -1 : 0,
            )
            .map((u) => ({
              cells: [
                u.label,
                money(now.find((n) => n.key === u.key)?.amount ?? 0),
                was ? money(was.find((n) => n.key === u.key)?.amount ?? 0) : '',
              ],
              bold: u.key === 'profit',
              rule: u.key === 'profit',
            })),
        );
      } else if (e.after_appropriation) {
        const p = before?.equity;
        const old = (value: number | undefined) => (p ? money(value ?? 0) : '');
        const a = e.appropriation;
        const used = (
          [
            ['Entnahmen aus der Kapitalrücklage', 'release_capital', 1],
            ['Entnahmen aus der gesetzlichen Rücklage', 'release_legal', 1],
            ['Entnahmen aus der Rücklage für Anteile', 'release_parent', 1],
            ['Entnahmen aus satzungsmäßigen Rücklagen', 'release_statutory', 1],
            ['Entnahmen aus anderen Gewinnrücklagen', 'release_other', 1],
            ['Einstellungen in die Kapitalrücklage', 'add_capital', -1],
            ['Einstellungen in die gesetzliche Rücklage', 'add_legal', -1],
            ['Einstellungen in die Rücklage für Anteile', 'add_parent', -1],
            ['Einstellungen in satzungsmäßige Rücklagen', 'add_statutory', -1],
            ['Einstellungen in andere Gewinnrücklagen', 'add_other', -1],
            ['Vorabausschüttung', 'advance_dividend', -1],
          ] as const
        ).filter(([, key]) => a[key] !== 0);
        rows.push(
          {
            cells: [
              e.carry_forward < 0
                ? 'Verlustvortrag aus dem Vorjahr'
                : 'Gewinnvortrag aus dem Vorjahr',
              money(e.carry_forward),
              old(p?.carry_forward),
            ],
          },
          ...used.map(([label, key, sign]) => ({
            cells: [
              label,
              money(sign * a[key]),
              old(sign * (p?.appropriation[key] ?? 0)),
            ],
          })),
          {
            cells: [
              e.balance_profit < 0 ? 'Bilanzverlust' : 'Bilanzgewinn',
              money(e.balance_profit),
              old(p?.balance_profit),
            ],
            bold: true,
            rule: true,
          },
        );
      }
      page.table(threeColumns(...labels), rows);
      page.signatures(
        c.resolution?.place ?? '',
        c.resolution?.prepared_on ?? null,
        c.company.managers.map((m) => `${m}, ${c.company.management_label}`),
      );
    },
    { toSign: true },
  );
}

export function openingBalancePdf(
  c: AnnualClosing,
  options: PdfOptions,
): Promise<Buffer> {
  return render(
    `Eröffnungsbilanz ${day(c.period.from)}`,
    companyLine(c),
    options,
    (page) => {
      page.title(
        `${c.links?.liquidation ? 'Eröffnungsbilanz der Auflösung' : 'Eröffnungsbilanz'} zum ${day(c.period.from)}`,
      );
      balanceSheet(page, c.opening_statements!, null, 'full', [
        `${day(c.period.from)} €`,
        '',
      ]);
      page.signatures(
        '',
        null,
        c.company.managers.map((m) => `${m}, ${c.company.management_label}`),
      );
    },
    { toSign: true },
  );
}

/** Short balance sheet for the deposit, § 266 Abs. 1 Satz 4 HGB. */
export function registerBalancePdf(
  c: AnnualClosing,
  options: PdfOptions,
): Promise<Buffer> {
  return render(
    `Bilanz ${c.period.year} für die Hinterlegung`,
    companyLine(c),
    options,
    (page) => {
      page.title(`Bilanz zum ${day(c.period.to)}`, yearText(c));
      balanceSheet(page, c.statements, c.previous_statements, 'micro', [
        `${day(c.period.to)} €`,
        c.previous_period ? `${day(c.previous_period.to)} €` : '',
      ]);
      if (c.notes.length) {
        page.heading('Angaben unter der Bilanz');
        c.notes.forEach((n) => page.text(n));
      }
      if (options.draft || options.unsigned) {
        page.text(
          'Entwurf. Dieser Abschluss ist noch nicht unterschrieben. Bitte so nicht einreichen.',
        );
        return;
      }
      const adopted = adoptedDay(c, options);
      const signed = c.resolution?.prepared_on;
      page.text(
        [
          adopted
            ? `Festgestellt am ${day(adopted)}.`
            : 'Noch nicht festgestellt.',
          signed
            ? `Unterschrieben am ${day(signed)} von ${c.company.managers.join(', ')}.`
            : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
    },
  );
}

export function accountsPdf(
  c: AnnualClosing,
  options: PdfOptions,
): Promise<Buffer> {
  const rows = (
    lines: ReadonlyArray<{
      number: string;
      label: string;
      amount: number;
      accounts: AccountShare[];
    }>,
  ): Row[] =>
    lines
      .filter((l) => l.accounts.length)
      .flatMap((l): Row[] => [
        {
          cells: ['', `${l.number} ${l.label}`.trim(), money(l.amount)],
          bold: true,
          rule: true,
        },
        ...l.accounts
          .filter((a) => a.amount !== 0)
          .map((a) => ({ cells: [a.number, a.name, money(a.amount)] })),
      ]);
  const columns: Column[] = [
    { label: 'Konto', share: 12 },
    { label: 'Posten und Konten', share: 70 },
    { label: 'Betrag €', share: 18, right: true },
  ];
  return render(
    `Kontennachweis ${c.period.year}`,
    companyLine(c),
    options,
    (page) => {
      page.title(`Kontennachweis zum ${day(c.period.to)}`, yearText(c));
      page.heading('Aktiva');
      page.table(columns, rows(c.statements.assets));
      page.heading('Passiva');
      page.table(columns, rows(c.statements.liabilities));
      page.heading('Gewinn- und Verlustrechnung');
      page.table(columns, rows(c.statements.income));
    },
  );
}

export function assetSchedulePdf(
  c: AnnualClosing,
  options: PdfOptions,
): Promise<Buffer> {
  const { rows, total } = c.asset_schedule;
  const right = (label: string): Column => ({ label, share: 9, right: true });
  return render(
    `Anlagenspiegel ${c.period.year}`,
    companyLine(c),
    options,
    (page) => {
      page.title(
        `Anlagenspiegel zum ${day(c.period.to)}`,
        `${yearText(c)}. Beträge in Euro.`,
      );
      if (!rows.length) {
        page.text('Es gibt kein Anlagevermögen.');
        return;
      }
      page.table(
        [
          { label: 'Konto', share: 19 },
          right('Anschaffung Anfang'),
          right('Zugänge'),
          right('Abgänge'),
          right('Anschaffung Ende'),
          right('Abschreibung Anfang'),
          right('Abschreibung im Jahr'),
          right('Abschreibung Abgänge'),
          right('Abschreibung Ende'),
          right('Buchwert Anfang'),
          right('Buchwert Ende'),
        ],
        [...rows, total].map((r) => ({
          cells: [
            `${r.account} ${r.name}`.trim(),
            ...(
              [
                'cost_start',
                'additions',
                'disposals',
                'cost_end',
                'depreciation_start',
                'depreciation_year',
                'depreciation_disposals',
                'depreciation_end',
                'book_value_start',
                'book_value_end',
              ] as const
            ).map((key) => money(r[key])),
          ],
          bold: r === total,
          rule: r === total,
        })),
        7.5,
      );
    },
    { landscape: true },
  );
}

export function resolutionPdf(
  c: AnnualClosing,
  options: PdfOptions,
): Promise<Buffer> {
  const { equity: e, totals } = c.statements;
  const r = c.resolution;
  const traits = traitsOf(c);
  const text = resolutionText(c, traits, adoptedDay(c, options));
  const signed = (value: number, plus: string, minus: string) =>
    value < 0 ? minus : plus;
  const result = signed(e.net_income, 'Jahresüberschuss', 'Jahresfehlbetrag');
  const amounts: Column[] = [
    { label: '', share: 78 },
    { label: '€', share: 22, right: true },
  ];
  return render(
    `Beschluss ${c.period.year}`,
    companyLine(c),
    options,
    (page) => {
      page.title(
        'Niederschrift über die Beschlüsse zum Jahresabschluss',
        `${c.company.assembly ?? 'Gesellschafterversammlung'}, ${yearText(c)}`,
      );
      if (text.participants.length) {
        page.heading('Beteiligte');
        text.participants.forEach((p) => page.text(p));
      }
      page.text(text.opening);
      page.heading('1. Feststellung');
      page.text(
        `${text.adoption} Die Bilanzsumme beträgt ${money(totals.assets)} €, der ${result} ${money(Math.abs(e.net_income))} €.`,
      );
      const other = r?.other_reserves ?? 0;
      const distribution = r?.distribution ?? 0;
      const last: Row[] = [
        ...(other
          ? [
              {
                cells: [
                  `Einstellung in andere ${traits.capital === 'cooperative' ? 'Ergebnisrücklagen' : 'Gewinnrücklagen'}`,
                  money(-other),
                ],
              },
            ]
          : []),
        ...(distribution || (hasOwners(traits) && !traits.charitable)
          ? [{ cells: [text.distribution, money(-distribution)] }]
          : []),
        {
          cells: ['Vortrag auf neue Rechnung', money(c.carried_forward)],
          bold: true,
          rule: true,
        },
      ];
      if (hasPartners(traits)) {
        page.heading('2. Verteilung des Ergebnisses');
        const shares = capitalNames(c)
          .map((o) => ({
            name: o.name,
            amount: o.entries
              .filter((x) => x.movement === 'result_share')
              .reduce((sum, x) => sum + x.amount, 0),
          }))
          .filter((o) => o.name);
        if (shares.length)
          page.table(amounts, [
            ...shares.map((o) => ({ cells: [o.name, money(o.amount)] })),
            {
              cells: [result, money(e.net_income)],
              bold: true,
              rule: true,
            },
          ]);
        else
          page.text(
            `Der ${result} wird nach dem Gesellschaftsvertrag auf die ${c.company.shareholder_label} verteilt.`,
          );
      } else if ('result_use' in c.statements) {
        page.heading('2. Verwendung des Ergebnisses');
        const s = c.statements as FormStatements;
        const use = s.result_use.length
          ? s.result_use
          : [
              {
                key: 'carry',
                label: signed(
                  s.figures.carry,
                  'Gewinnvortrag',
                  'Verlustvortrag',
                ),
                amount: s.figures.carry,
              },
            ];
        page.table(amounts, [
          { cells: [result, money(e.net_income)] },
          ...use.map((u) => ({
            cells: [u.label, money(u.amount)],
            bold: u.key === 'profit',
            rule: u.key === 'profit',
          })),
          ...last,
        ]);
      } else {
        page.heading('2. Verwendung des Ergebnisses');
        const legal = e.appropriation.add_legal;
        const rest = e.balance_profit - e.net_income - e.carry_forward + legal;
        page.table(amounts, [
          { cells: [result, money(e.net_income)] },
          {
            cells: [
              signed(e.carry_forward, 'Gewinnvortrag', 'Verlustvortrag'),
              money(e.carry_forward),
            ],
          },
          ...(c.reserve || legal
            ? [
                {
                  cells: [
                    'Einstellung in die gesetzliche Rücklage (§ 5a Abs. 3 GmbHG)',
                    money(-legal),
                  ],
                },
              ]
            : []),
          ...(rest
            ? [{ cells: ['Andere Entnahmen und Einstellungen', money(rest)] }]
            : []),
          {
            cells: [
              signed(e.balance_profit, 'Bilanzgewinn', 'Bilanzverlust'),
              money(e.balance_profit),
            ],
            bold: true,
            rule: true,
          },
          ...last,
        ]);
      }
      if (text.note) page.text(text.note, true);
      page.signatures(
        r?.place ?? '',
        text.dated ? (r?.adopted_on ?? null) : null,
        text.signers,
      );
    },
    { toSign: true },
  );
}

/** Kapitalkontenentwicklung, one table per owner, §§ 120, 167 HGB. */
export function capitalAccountsPdf(
  c: AnnualClosing,
  options: PdfOptions,
): Promise<Buffer> {
  const names: Array<[string, string]> = [
    ['contribution', 'Einlagen'],
    ['withdrawal', 'Entnahmen'],
    ['reserve_6b', 'Rücklage nach § 6b EStG'],
    ['result_share', 'Anteil am Ergebnis'],
    ['transfer', 'Umbuchungen'],
  ];
  const right = (label: string): Column => ({ label, share: 12, right: true });
  return render(
    `Kapitalkonten ${c.period.year}`,
    companyLine(c),
    options,
    (page) => {
      page.title(
        `Kapitalkonten zum ${day(c.period.to)}`,
        `${yearText(c)}. Beträge in Euro.`,
      );
      const total = (entries: readonly CapitalEntry[], movement?: string) =>
        entries
          .filter((x) => !movement || x.movement === movement)
          .reduce((sum, x) => sum + x.amount, 0);
      const list = capitalNames(c);
      const row = (
        name: string,
        entries: readonly CapitalEntry[],
      ): string[] => [
        name,
        money(total(entries, 'opening')),
        ...names
          .filter(([key]) => key !== 'reserve_6b')
          .map(([key]) => money(total(entries, key))),
        money(total(entries)),
      ];
      const all = list.flatMap((o) => o.entries);
      page.table(
        [
          { label: '', share: 24 },
          right('Anfang'),
          ...names
            .filter(([key]) => key !== 'reserve_6b')
            .map(([, label]) => right(label)),
          right('Ende'),
        ],
        [
          ...list.map((o) => ({
            cells: row(
              o.name || (c.company.managers[0] ?? 'Inhaber'),
              o.entries,
            ),
          })),
          { cells: row('Zusammen', all), bold: true, rule: true },
        ],
        8.5,
      );
    },
    { landscape: true },
  );
}

/** Commercial result to taxable income, § 60 Abs. 2 EStDV. */
export function reconciliationPdf(
  c: AnnualClosing,
  options: PdfOptions,
): Promise<Buffer> {
  return render(
    `Überleitung ${c.period.year}`,
    companyLine(c),
    options,
    (page) => {
      page.title(
        'Überleitung von der Handelsbilanz zur Steuerbilanz',
        yearText(c),
      );
      page.text(
        c.adjustments === null
          ? 'Ob Handels- und Steuerbilanz voneinander abweichen, ist noch nicht geklärt.'
          : c.adjustments.length
            ? `Handels- und Steuerbilanz weichen in ${c.adjustments.length} Punkten voneinander ab. Sie stehen unten mit § 5 EStG.`
            : 'Handels- und Steuerbilanz weichen nicht voneinander ab.',
      );
      const traits = traitsOf(c);
      const corporateTaxed = isCorporateTaxed(traits);
      page.heading('Vom Ergebnis zum Einkommen');
      page.table(
        [
          { label: 'Schritt', share: 56 },
          { label: 'Grundlage', share: 26 },
          { label: '€', share: 18, right: true },
        ],
        // Steps of the corporate tax law stay at zero for owners and partners.
        c.taxes.bridge
          .filter((s) => corporateTaxed || s.amount !== 0 || s.basis === '')
          .map((s) => ({
            cells: [s.label, s.basis, money(s.amount)],
            bold: s.basis === '',
            rule: s.basis === '',
          })),
      );
      const { corporate, solidarity, trade } = c.taxes;
      const amounts: Column[] = [
        { label: '', share: 80 },
        { label: '€', share: 20, right: true },
      ];
      if (c.partner_income?.length) {
        page.heading('Anteile der Beteiligten');
        page.table(
          amounts,
          c.partner_income.map((p) => ({ cells: [p.name, money(p.total)] })),
        );
      }
      const rows: Row[] = [
        ...(corporateTaxed
          ? [
              ...(corporate.allowance
                ? [
                    {
                      cells: [
                        'Freibetrag (§ 24 KStG)',
                        money(-corporate.allowance),
                      ],
                    },
                  ]
                : []),
              {
                cells: [
                  'Zu versteuerndes Einkommen',
                  money(corporate.taxable_income),
                ],
              },
              { cells: ['Körperschaftsteuer', money(corporate.tax)] },
              { cells: ['Solidaritätszuschlag', money(solidarity.tax)] },
            ]
          : []),
        ...(!paysTradeTax(traits)
          ? []
          : trade.years
            ? trade.years.map((y) => ({
                cells: [
                  `Gewerbesteuer ${y.year}: ${y.months} Monate, Messbetrag ${money(y.base_amount)} €`,
                  y.tax === null ? 'offen' : money(y.tax),
                ],
              }))
            : [
                ...(trade.allowance
                  ? [
                      {
                        cells: [
                          'Freibetrag (§ 11 Abs. 1 GewStG)',
                          money(-trade.allowance),
                        ],
                      },
                    ]
                  : []),
                {
                  cells: [
                    'Gewerbeertrag, abgerundet',
                    money(trade.taxable_income),
                  ],
                },
                { cells: ['Steuermessbetrag', money(trade.base_amount)] },
                {
                  cells: [
                    `Gewerbesteuer, Hebesatz ${trade.rate ?? 'fehlt'} %`,
                    trade.tax === null ? 'offen' : money(trade.tax),
                  ],
                },
              ]),
      ];
      if (rows.length) {
        page.heading('Steuern');
        page.table(amounts, rows);
      }
      [
        ...c.taxes.notes,
        ...c.taxes.missing.map((m) => `Offen: ${m.message}`),
      ].forEach((n) => page.text(n, true));
    },
  );
}

export const formValue = (l: FormLine): string => {
  if (l.status === 'missing') return 'FEHLT';
  if (l.status === 'empty' || l.value === null) return 'nichts eintragen';
  if (typeof l.value === 'string') return day(l.value);
  if (l.unit === 'full_euro')
    return Math.trunc(l.value / 10_000).toLocaleString('de-DE');
  return l.unit === 'percent' ? `${l.value} %` : money(l.value);
};
/** What is to be decided or looked up at this line. How well the line numbers
 * are documented stands once on top, see formNotes. */
export const formHint = (l: FormLine, form: FormSet): string =>
  [
    // The register form is filled by name, it has no line numbers.
    form.key !== 'register' &&
    l.evidence === 'unresolved' &&
    l.status !== 'empty'
      ? 'Zeile im Formular über die Bezeichnung suchen'
      : '',
    l.note ?? '',
  ]
    .filter(Boolean)
    .join('. ');

/** Notes for the whole form. Older versions keep the text they were frozen
 * with. */
export const formNotes = (form: FormSet, year: number): string[] => [
  ...form.notes,
  ...(form.key !== 'register' &&
  form.form_year === year &&
  form.sheets.some(
    (s) => s.needed && s.lines.some((l) => l.evidence === 'secondary'),
  )
    ? [
        'Passt eine Zeilennummer nicht zum Formular, gilt die Bezeichnung, nicht die Nummer.',
      ]
    : []),
];

/** The register asks when and by whom the accounts were signed and adopted.
 * Until that has happened the sheet says so instead of naming a date. */
export function registerAsOf(
  form: FormSet,
  c: Pick<AnnualClosing, 'resolution'>,
  options: PdfOptions,
): FormSet {
  const open = new Map<string, string>([
    ...(options.draft || options.unsigned
      ? ([
          ['Unterschrieben am', 'Erst nach der Unterschrift.'],
          ['Unterschrieben von', 'Erst nach der Unterschrift.'],
        ] as const)
      : []),
    ...(adoptedDay(c, options)
      ? []
      : ([['Festgestellt am', 'Erst nach dem Beschluss.']] as const)),
  ]);
  return {
    ...form,
    sheets: form.sheets.map((s) => ({
      ...s,
      lines: s.lines.map((l) =>
        open.has(l.label)
          ? {
              ...l,
              value: null,
              status: 'missing' as const,
              note: open.get(l.label),
            }
          : l,
      ),
    })),
  };
}

export function formPdf(
  c: Pick<AnnualClosing, 'company' | 'period'>,
  form: FormSet,
  options: PdfOptions,
): Promise<Buffer> {
  return render(form.title, companyLine(c), options, (page) => {
    page.title(`Ausfüllblatt ${form.title}`, yearText(c));
    formNotes(form, c.period.year).forEach((n) => page.text(n));
    if (form.issues.length) {
      page.heading('Noch offen');
      form.issues.forEach((i) => page.text(`• ${i.message}`));
    }
    const numbered = form.key !== 'register';
    for (const sheet of form.sheets) {
      page.heading(
        sheet.title === sheet.part
          ? sheet.title
          : `${sheet.part}: ${sheet.title}`,
      );
      page.text(
        sheet.needed ? sheet.reason : `Nicht nötig. ${sheet.reason}`,
        true,
      );
      if (!sheet.needed || !sheet.lines.length) continue;
      page.table(
        [
          { label: numbered ? 'Zeile' : '', share: numbered ? 13 : 1 },
          { label: 'Bezeichnung', share: 40 },
          { label: 'Wert', share: 22, right: true },
          { label: 'Hinweis', share: 25 },
        ],
        sheet.lines.map((l) => ({
          cells: [
            [l.line ?? '', l.code ? `Kz ${l.code}` : '']
              .filter(Boolean)
              .join('\n'),
            l.label,
            formValue(l),
            formHint(l, form),
          ],
          bold: l.status === 'missing',
          muted: l.status === 'empty',
        })),
        8.5,
      );
    }
  });
}

/** Own voucher for a proposed entry. Entered as the document of the draft. */
export function voucherPdf(
  c: AnnualClosing | CashClosing,
  p: BookingProposal,
  options: PdfOptions,
): Promise<Buffer> {
  return render(
    `Eigenbeleg ${p.document_number}`,
    companyLine(c),
    { ...options, draft: false, unsigned: false },
    (page) => {
      page.title(`Eigenbeleg ${p.document_number}`, yearText(c));
      const name = (number: string) =>
        [
          number,
          p.new_accounts.find((a) => a.number === number)?.name ??
            (isCashClosing(c)
              ? (c.body?.capital ?? []).map((x) => ({
                  number: x.account,
                  name: x.name,
                }))
              : [
                  ...c.statements.assets,
                  ...c.statements.liabilities,
                  ...c.statements.income,
                ].flatMap((l) => l.accounts)
            ).find((a) => a.number === number)?.name ??
            ENTRY_ACCOUNTS[number] ??
            '',
        ]
          .join(' ')
          .trim();
      page.table(
        [
          { label: '', share: 25 },
          { label: '', share: 75 },
        ],
        [
          { cells: ['Vorgang', p.title] },
          { cells: ['Buchungsdatum', day(p.date)] },
          { cells: ['Soll', name(p.debit)] },
          { cells: ['Haben', name(p.credit)] },
          { cells: ['Betrag', `${money(p.amount)} €`], bold: true },
          { cells: ['Grund', p.reason] },
        ],
      );
      if (isCashClosing(c)) return;
      if (p.item === 'taxes') {
        page.heading('Berechnung');
        const { corporate, trade } = c.taxes;
        page.table(
          [
            { label: '', share: 78 },
            { label: '€', share: 22, right: true },
          ],
          p.key === 'gewst'
            ? [
                ...(trade.years ?? []).map((y) => ({
                  cells: [
                    `Davon ${y.year} (${y.months} Monate)`,
                    money(y.tax ?? 0),
                  ],
                })),
                {
                  cells: [
                    'Gewerbeertrag, abgerundet',
                    money(trade.taxable_income),
                  ],
                },
                { cells: ['Steuermessbetrag', money(trade.base_amount)] },
                {
                  cells: [
                    `Gewerbesteuer, Hebesatz ${trade.rate ?? ''} %`,
                    money(trade.tax ?? 0),
                  ],
                },
              ]
            : [
                {
                  cells: [
                    'Zu versteuerndes Einkommen',
                    money(corporate.taxable_income),
                  ],
                },
                {
                  cells: [
                    `Körperschaftsteuer ${corporate.rate} %`,
                    money(corporate.tax),
                  ],
                },
                {
                  cells: [
                    'Solidaritätszuschlag 5,5 %',
                    money(c.taxes.solidarity.tax),
                  ],
                },
              ],
        );
      }
      if (p.key === 'ruecklage') {
        const e = c.statements.equity;
        page.heading('Berechnung');
        page.table(
          [
            { label: '', share: 78 },
            { label: '€', share: 22, right: true },
          ],
          [
            { cells: ['Jahresüberschuss', money(e.net_income)] },
            {
              cells: ['Verlustvortrag', money(Math.min(0, e.carry_forward))],
            },
            {
              cells: [
                traitsOf(c).reserve === 'ug'
                  ? 'Davon ein Viertel'
                  : `Einstellung nach ${c.reserve?.basis ?? 'Satzung'}`,
                money(c.reserve?.required ?? 0),
              ],
              bold: true,
              rule: true,
            },
          ],
        );
      }
      page.signatures('', null, c.company.managers.slice(0, 1));
    },
    { toSign: true },
  );
}
