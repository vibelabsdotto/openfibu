import PDFDocument from 'pdfkit';
import {
  FONT_BOLD,
  FONT_REGULAR,
  lines,
  registerInvoiceFonts,
} from '../invoices/invoice-pdf';
import { formatDe } from '../money';

/** One report as table sections; CSV and PDF print the same content. */
export interface ReportSection {
  heading: string;
  note?: string;
  /** First column is text, the others are right-aligned. */
  columns: string[];
  rows: ReportRow[];
}
export interface ReportRow {
  /** Numbers are minor units and printed as EUR. */
  cells: (string | number)[];
  strong?: boolean;
}
export interface ReportDocument {
  title: string;
  issuer: string;
  subtitle: string;
  sections: ReportSection[];
}

export const deDate = (day: string) =>
  day.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3.$2.$1');

const cellText = (value: string | number) =>
  typeof value === 'number' ? formatDe(value) : value;

export function reportCsv(report: ReportDocument): string {
  const cell = (value: string | number) => {
    // Plain decimal comma; a leading formula sign in text is defused.
    const text =
      typeof value === 'number'
        ? formatDe(value).replaceAll('.', '')
        : value.replace(/^([=+\-@\t\r])/, "'$1");
    return /[;"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const out = [
    [report.title],
    [report.issuer],
    [report.subtitle],
    ...report.sections.flatMap((s) => [
      [],
      [s.heading],
      ...(s.note ? [[s.note]] : []),
      s.columns,
      ...s.rows.map((r) => r.cells),
    ]),
  ];
  return `\uFEFF${out.map((row) => row.map(cell).join(';')).join('\r\n')}\r\n`;
}

const LEFT = 50;
const WIDTH = 495;
const BOTTOM = 780;

/** `created`: fixed date, so that a frozen report gives the same file. */
export function reportPdf(
  report: ReportDocument,
  created = new Date(),
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: LEFT,
      bufferPages: true,
      info: {
        Title: report.title,
        Author: report.issuer,
        CreationDate: created,
        ModDate: created,
      },
    });
    registerInvoiceFonts(doc);
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    let y = LEFT;
    const ensure = (height: number) => {
      if (y + height <= BOTTOM) return false;
      doc.addPage();
      y = LEFT;
      return true;
    };
    const flow = (
      text: string,
      size: number,
      bold = false,
      color = '#16232e',
    ) => {
      doc.font(bold ? FONT_BOLD : FONT_REGULAR).fontSize(size);
      for (const line of lines(doc, text, WIDTH)) {
        ensure(size * 1.4);
        doc
          .font(bold ? FONT_BOLD : FONT_REGULAR)
          .fontSize(size)
          .fillColor(color)
          .text(line, LEFT, y, { lineBreak: false });
        y += size * 1.4;
      }
    };
    try {
      flow(report.issuer, 10, false, '#4a5a66');
      flow(report.title, 18, true);
      flow(report.subtitle, 10, false, '#4a5a66');
      for (const section of report.sections) {
        y += 14;
        ensure(70);
        flow(section.heading, 12, true);
        if (section.note) flow(section.note, 8.5, false, '#4a5a66');
        y += 4;
        const count = section.columns.length;
        const number = count > 5 ? 66 : count > 3 ? 80 : 95;
        const first = WIDTH - number * (count - 1);
        const row = (cells: string[], strong: boolean, rule: string) => {
          const draw = () => {
            doc
              .font(strong ? FONT_BOLD : FONT_REGULAR)
              .fontSize(count > 5 ? 8 : 9)
              .fillColor('#16232e');
            return cells.map((c, i) =>
              lines(doc, c, (i === 0 ? first : number) - 8),
            );
          };
          const wrapped = draw();
          const height = Math.max(...wrapped.map((w) => w.length)) * 12 + 6;
          if (ensure(height)) draw();
          wrapped.forEach((cell, i) =>
            cell.forEach((line, n) => {
              const x = i === 0 ? LEFT : LEFT + first + number * (i - 1);
              const width = i === 0 ? first - 8 : number;
              doc.text(line, x, y + 3 + n * 12, {
                width,
                align: i === 0 ? 'left' : 'right',
                lineBreak: false,
              });
            }),
          );
          y += height;
          doc
            .moveTo(LEFT, y)
            .lineTo(LEFT + WIDTH, y)
            .lineWidth(strong ? 0.8 : 0.4)
            .strokeColor(rule)
            .stroke();
        };
        row(section.columns, true, '#16232e');
        for (const r of section.rows)
          row(r.cells.map(cellText), r.strong ?? false, '#dfe4e7');
      }
      const pages = doc.bufferedPageRange();
      for (let page = 0; page < pages.count; page++) {
        doc.switchToPage(page);
        // The footer sits below the margin; without this PDFKit adds a page.
        doc.page.margins.bottom = 0;
        doc
          .font(FONT_REGULAR)
          .fontSize(8)
          .fillColor('#4a5a66')
          .text(`Seite ${page + 1} von ${pages.count}`, LEFT, 805, {
            width: WIDTH,
            align: 'right',
            lineBreak: false,
          });
      }
      doc.end();
    } catch (error) {
      reject(error instanceof Error ? error : new Error('report_pdf_failed'));
    }
  });
}
