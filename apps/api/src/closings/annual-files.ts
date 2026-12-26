import {
  isCashClosing,
  type CashClosing,
} from '../annual-accounts/cash-closing';
import type { AnnualClosing } from '../annual-accounts/closing';
import { encodeWindows1252 } from '../annual-accounts/ebilanz';
import { closingEBilanz, ebilanzXml } from '../annual-accounts/xbrl';
import type { FormSet } from '../annual-accounts/forms';
import { reportPdf } from '../common/report-output';
import { isAdopted } from '../annual-accounts/traits';
import { capitalNames } from './resolution-text';
import {
  accountsPdf,
  annualAccountsPdf,
  assetSchedulePdf,
  capitalAccountsPdf,
  draftNote,
  formHint,
  formNotes,
  formPdf,
  formValue,
  openingBalancePdf,
  reconciliationPdf,
  registerAsOf,
  registerBalancePdf,
  resolutionPdf,
  traitsOf,
  voucherPdf,
  type PdfOptions,
} from './annual-pdf';

/** Every file of a closing by its name. */

export interface ClosingFile {
  name: string;
  label: string;
}
export interface FileContent {
  name: string;
  type: string;
  content: Buffer;
}

const cell = (value: string) =>
  // A leading formula sign would be run by a spreadsheet; numbers stay as is.
  `"${(/^[=+@]|^-(?![\d.,]+$)/.test(value) ? `'${value}` : value).replace(/"/g, '""')}"`;

export function formCsv(form: FormSet, year: number): Buffer {
  const rows = [
    ['Vordruck', 'Zeile', 'Kennzahl', 'Bezeichnung', 'Wert', 'Hinweis'],
    ...form.sheets
      .filter((s) => s.needed)
      .flatMap((s) =>
        s.lines.map((l) => [
          s.part,
          l.line ?? '',
          l.code ?? '',
          l.label,
          formValue(l),
          formHint(l, form),
        ]),
      ),
    ...formNotes(form, year).map((n) => ['', '', '', 'Hinweis', '', n]),
  ];
  return Buffer.from(
    '\ufeff' + rows.map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n',
    'utf8',
  );
}

/** Documents that stay with the company or are signed. */
export const closingDocuments = (
  c: AnnualClosing | CashClosing,
): ClosingFile[] =>
  isCashClosing(c)
    ? c.reports.map(({ name, label }) => ({ name, label }))
    : balanceDocuments(c);

const balanceDocuments = (c: AnnualClosing): ClosingFile[] => [
  { name: 'jahresabschluss.pdf', label: 'Jahresabschluss zum Unterschreiben' },
  ...(isAdopted(traitsOf(c), c.company.assembly)
    ? [
        {
          name: 'beschluss.pdf',
          label: 'Beschluss über Feststellung und Ergebnis',
        },
      ]
    : []),
  ...(capitalNames(c).length
    ? [{ name: 'kapitalkonten.pdf', label: 'Kapitalkonten' }]
    : []),
  ...(c.opening_statements
    ? [{ name: 'eroeffnungsbilanz.pdf', label: 'Eröffnungsbilanz' }]
    : []),
  { name: 'kontennachweis.pdf', label: 'Kontennachweis' },
  { name: 'anlagenspiegel.pdf', label: 'Anlagenspiegel' },
  { name: 'ueberleitung.pdf', label: 'Überleitung zur Steuerbilanz' },
];

const PDF = 'application/pdf';

/** null: this closing has no file with that name. */
export async function closingFile(
  c: AnnualClosing | CashClosing,
  name: string,
  options: PdfOptions,
): Promise<FileContent | null> {
  const pdf = async (content: Promise<Buffer>): Promise<FileContent> => ({
    name,
    type: PDF,
    content: await content,
  });
  const text = (type: string, content: Buffer): FileContent => ({
    name,
    type,
    content,
  });
  const sheet = /^ausfuellblatt-([a-z_]+)\.(pdf|csv)$/.exec(name);
  if (sheet) {
    const stored = c.forms.find((f) => f.key === sheet[1]);
    if (!stored) return null;
    const form =
      stored.key === 'register' && !isCashClosing(c)
        ? registerAsOf(stored, c, options)
        : stored;
    return sheet[2] === 'pdf'
      ? pdf(formPdf(c, form, options))
      : text('text/csv; charset=utf-8', formCsv(form, c.period.year));
  }
  const voucher = /^eigenbeleg-([a-z0-9-]+)\.pdf$/.exec(name);
  if (voucher) {
    const proposal = c.proposals?.find((p) => p.key === voucher[1]);
    return proposal ? pdf(voucherPdf(c, proposal, options)) : null;
  }
  if (isCashClosing(c)) {
    const found = c.reports.find((r) => r.name === name);
    if (!found) return null;
    const { report } = found;
    const note = draftNote(options, c.signature?.document === name);
    return pdf(
      reportPdf(
        note ? { ...report, subtitle: `${report.subtitle}. ${note}` } : report,
        options.created,
      ),
    );
  }
  switch (name) {
    case 'jahresabschluss.pdf':
      return pdf(annualAccountsPdf(c, options));
    case 'beschluss.pdf':
      return isAdopted(traitsOf(c), c.company.assembly)
        ? pdf(resolutionPdf(c, options))
        : null;
    case 'kapitalkonten.pdf':
      return capitalNames(c).length
        ? pdf(capitalAccountsPdf(c, options))
        : null;
    case 'eroeffnungsbilanz.pdf':
      return c.opening_statements ? pdf(openingBalancePdf(c, options)) : null;
    case 'kontennachweis.pdf':
      return pdf(accountsPdf(c, options));
    case 'anlagenspiegel.pdf':
      return pdf(assetSchedulePdf(c, options));
    case 'ueberleitung.pdf':
      return pdf(reconciliationPdf(c, options));
    case 'bilanz-hinterlegung.pdf':
      return pdf(registerBalancePdf(c, options));
  }
  for (const [which, prefix] of [
    ['annual', 'openfibu-ebilanz'],
    ['opening', 'openfibu-eroeffnungsbilanz'],
  ] as const) {
    if (name !== `${prefix}-${c.period.year}.xbrl`) continue;
    const report = closingEBilanz(
      c,
      which,
      options.created.toLocaleDateString('sv-SE', {
        timeZone: 'Europe/Berlin',
      }),
    );
    return (
      report &&
      text('application/xml; charset=utf-8', Buffer.from(ebilanzXml(report)))
    );
  }
  for (const [files, ini] of [
    [c.ebilanz, `openfibu-ebilanz-${c.period.year}.ini`],
    [c.opening_ebilanz, `openfibu-eroeffnungsbilanz-${c.period.year}.ini`],
  ] as const) {
    if (!files?.ini) continue;
    if (name === ini)
      return text('application/octet-stream', encodeWindows1252(files.ini));
    if (name === files.csv_name)
      return text(
        'text/csv; charset=windows-1252',
        encodeWindows1252(files.csv),
      );
  }
  return null;
}
