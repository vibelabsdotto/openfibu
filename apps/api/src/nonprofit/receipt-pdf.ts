import PDFDocument from 'pdfkit';
import {
  FONT_BOLD,
  FONT_REGULAR,
  lines,
  registerInvoiceFonts,
} from '../invoices/invoice-pdf';
import { deDate } from '../common/report-output';
import { type ReceiptContent, receiptLayout } from './receipt-content';

const LEFT = 56;
const WIDTH = 483;
const BOTTOM = 800;
const INK = '#16232e';
const RULE = '#9aa7b0';

export class ReceiptTooLongError extends Error {}

/** One DIN A4 page per receipt; the annex of a collective receipt follows.
 * `number` is null for a draft, which is marked as such. */
export function renderReceiptPdf(
  content: ReceiptContent,
  number: string | null,
): Promise<Buffer> {
  const layout = receiptLayout(content);
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 48, left: LEFT, right: LEFT, bottom: 20 },
      info: { Title: `${layout.title} ${number ?? 'Entwurf'}` },
    });
    registerInvoiceFonts(doc);
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    let y = 48;
    const write = (
      text: string,
      size: number,
      { bold = false, x = LEFT, width = WIDTH, top = y } = {},
    ) => {
      doc
        .font(bold ? FONT_BOLD : FONT_REGULAR)
        .fontSize(size)
        .fillColor(INK);
      let at = top;
      for (const line of lines(doc, text, width)) {
        doc.text(line, x, at, { lineBreak: false });
        at += size * 1.32;
      }
      return at;
    };
    const box = (x: number, top: number, checked: boolean) => {
      doc.lineWidth(0.8).strokeColor(INK).rect(x, top, 8, 8).stroke();
      if (checked)
        doc
          .moveTo(x + 1.5, top + 1.5)
          .lineTo(x + 6.5, top + 6.5)
          .moveTo(x + 6.5, top + 1.5)
          .lineTo(x + 1.5, top + 6.5)
          .stroke();
    };
    const frame = (top: number, bottom: number) =>
      doc
        .lineWidth(0.5)
        .strokeColor(RULE)
        .rect(LEFT - 6, top, WIDTH + 12, bottom - top)
        .stroke();
    try {
      write(number ? `Nr. ${number}` : 'Entwurf, nicht gültig', 9, {
        bold: !number,
        x: LEFT + 340,
        width: 143,
      });
      y = write(layout.issuer_label, 6.5, { width: 320 }) + 2;
      const issuer = content.issuer;
      y =
        write(
          [issuer.name, issuer.street, `${issuer.zip} ${issuer.city}`]
            .filter((part) => part.trim())
            .join('\n'),
          10,
          { width: 320 },
        ) + 12;
      y = write(layout.title, 13, { bold: true }) + 1;
      y = write(layout.subject, 8) + 9;
      for (const block of layout.blocks) {
        if (block.type === 'field') {
          const top = y;
          const end = write(block.value, 10, {
            top: write(block.label, 7.5, { top: y + 4 }) + 1,
          });
          y = end + 3;
          frame(top, y);
          y += 8;
        } else if (block.type === 'fields') {
          const widths = [130, 225, 116];
          let x = LEFT;
          let end = y;
          block.fields.forEach((field, i) => {
            const top = write(field.label, 7.5, {
              x,
              width: widths[i],
              top: y + 4,
            });
            end = Math.max(
              end,
              write(field.value, 10, { x, width: widths[i], top: top + 1 }),
            );
            x += widths[i] + 6;
          });
          frame(y, end + 3);
          y = end + 12;
        } else if (block.type === 'check') {
          box(LEFT, y + 1.5, true);
          y = write(block.text, 9, { x: LEFT + 16, width: WIDTH - 16 }) + 7;
        } else if (block.type === 'yes_no') {
          write('Ja', 9, { x: LEFT + 350 });
          box(LEFT + 366, y + 1.5, block.yes);
          write('Nein', 9, { x: LEFT + 400 });
          box(LEFT + 426, y + 1.5, !block.yes);
          y = write(block.text, 9, { width: 340 }) + 8;
        } else y = write(block.text, 9) + 7;
      }
      y += 26;
      if (content.issued_on)
        write(`${content.place}, ${deDate(content.issued_on)}`, 10, {
          top: y - 14,
        });
      doc
        .lineWidth(0.6)
        .strokeColor(INK)
        .moveTo(LEFT, y)
        .lineTo(LEFT + WIDTH, y)
        .stroke();
      y =
        write('(Ort, Datum und Unterschrift des Zuwendungsempfängers)', 7.5, {
          top: y + 2,
        }) + 8;
      y = write('Hinweis:', 7.5, { bold: true });
      for (const note of layout.notes) y = write(note, 7.5) + 4;
      if (y > BOTTOM) throw new ReceiptTooLongError('receipt_exceeds_one_page');
      if (layout.annex) {
        const { columns, rows, total } = layout.annex;
        const width = WIDTH / columns.length;
        const head = () => {
          doc.addPage();
          y = 48;
          y =
            write(
              `Anlage zur Sammelbestätigung${number ? ` Nr. ${number}` : ''}`,
              12,
              { bold: true },
            ) + 8;
          y =
            Math.max(
              ...columns.map((c, i) =>
                write(c, 7.5, {
                  x: LEFT + i * width,
                  width: width - 8,
                  top: y,
                }),
              ),
            ) + 4;
        };
        const line = (cells: string[], bold = false) => {
          if (y + 18 > BOTTOM) head();
          doc
            .lineWidth(0.4)
            .strokeColor(RULE)
            .moveTo(LEFT, y)
            .lineTo(LEFT + WIDTH, y)
            .stroke();
          cells.forEach((c, i) =>
            write(c, 9, {
              x: LEFT + i * width,
              width: width - 8,
              top: y + 3,
              bold,
            }),
          );
          y += 17;
        };
        head();
        for (const row of rows) line(row);
        line(
          columns.map((_, i) =>
            i === 0 ? 'Gesamtsumme' : i === columns.length - 1 ? total : '',
          ),
          true,
        );
      }
      doc.end();
    } catch (error) {
      reject(error instanceof Error ? error : new Error('receipt_pdf_failed'));
    }
  });
}
