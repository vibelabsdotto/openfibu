import PDFDocument from 'pdfkit';
import type { InvoiceShape } from './invoices.service';
import { formatPlain, rateToPct, toEur } from '../money';

type TaxGroup = { ratePct: number; net: number; tax: number };
const LEFT = 50;
const WIDTH = 495;
const RIGHT = LEFT + WIDTH;
const INK = '#16232e';
const MUTED = '#4a5a66';
const RULE = '#dfe4e7';

function value(snapshot: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const v = snapshot[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}
/** Format exact decimals without changing invoice arithmetic or SCALE4 prices. */
function decimal(plain: string, minimumDecimals = 0): string {
  const [integer, fraction = ''] = plain.split('.');
  const decimals = fraction.replace(/0+$/, '').padEnd(minimumDecimals, '0');
  return (
    integer.replace(/\B(?=(\d{3})+(?!\d))/g, '.') +
    (decimals ? `,${decimals}` : '')
  );
}
function date(value: string): string {
  return value.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3.$2.$1');
}
function title(invoice: InvoiceShape): string {
  const kind = invoice.correction_of
    ? 'Stornorechnung'
    : invoice.document_type === 'quote'
      ? 'Angebot'
      : 'Rechnung';
  return invoice.status === 'draft'
    ? kind === 'Angebot'
      ? 'Angebotsentwurf'
      : `${kind}sentwurf`
    : `${kind} ${invoice.number}`;
}
/** Pre-wrap all cells so PDFKit cannot advance only one column to another page. */
function lines(doc: PDFKit.PDFDocument, text: string, width: number): string[] {
  return text.split(/\r?\n/).flatMap((paragraph) => {
    const result: string[] = [];
    let line = '';
    for (const word of paragraph.trim().split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (doc.widthOfString(next) <= width) {
        line = next;
        continue;
      }
      if (line) {
        result.push(line);
        line = '';
      }
      for (const ch of word) {
        if (line && doc.widthOfString(line + ch) > width) {
          result.push(line);
          line = '';
        }
        line += ch;
      }
    }
    result.push(line);
    return result;
  });
}

/** Pure PDF renderer. Logo bytes must have been validated by the storage boundary. */
export function renderInvoicePdf(
  invoice: InvoiceShape,
  groups: TaxGroup[],
  logo?: Buffer,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: LEFT,
      bufferPages: true,
      info: { Title: title(invoice) },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      const seller = invoice.seller_snapshot;
      const buyer = invoice.buyer_snapshot;
      const sellerName = value(
        seller,
        'company',
        'legal_name',
        'name',
        'display_name',
      );
      const sellerCity = [
        value(seller, 'zip', 'postal_code'),
        value(seller, 'city'),
      ]
        .filter(Boolean)
        .join(' ');
      const labelled = (label: string, text: string) =>
        text ? `${label}: ${text}` : '';
      const footerColumns = [
        {
          heading: 'Unternehmen',
          text: [
            sellerName,
            value(seller, 'street'),
            sellerCity,
            labelled('Geschäftsführer', value(seller, 'managing_director')),
            labelled('Sitz', value(seller, 'registered_office')),
          ]
            .filter(Boolean)
            .join('\n'),
        },
        {
          heading: 'Kontakt & Rechtliches',
          text: [
            value(seller, 'email'),
            value(seller, 'phone'),
            value(seller, 'website'),
            labelled('Handelsregister', value(seller, 'commercial_register')),
            labelled('USt-IdNr.', value(seller, 'tax_id', 'vat_id')),
            labelled('Steuernummer', value(seller, 'tax_number')),
          ]
            .filter(Boolean)
            .join('\n'),
        },
        {
          heading: 'Bankverbindung',
          text: [
            labelled('IBAN', value(seller, 'iban', 'bank_iban')),
            labelled('BIC', value(seller, 'bic')),
          ]
            .filter(Boolean)
            .join('\n'),
        },
      ];
      const footerWidth = 155;
      const footerLine = 10;
      doc.font('Helvetica').fontSize(7.5);
      const footer = footerColumns.map((column) => {
        const wrapped = column.text ? lines(doc, column.text, footerWidth) : [];
        return { ...column, lines: wrapped, overflow: wrapped.length > 14 };
      });
      const footerHeight = Math.max(
        32,
        ...footer.map(
          (c) => 20 + (c.overflow ? 2 : c.lines.length) * footerLine,
        ),
      );
      const footerTop = 790 - footerHeight;
      const bodyBottom = Math.min(690, footerTop - 26);
      // A single reserved region is used by every body section, not just the table.
      doc.page.margins.bottom = doc.page.height - bodyBottom;
      const newPage = () => {
        doc.addPage();
        doc.page.margins.bottom = doc.page.height - bodyBottom;
        doc.x = LEFT;
        doc.y = LEFT;
      };
      const textLine = (
        text: string,
        x: number,
        y: number,
        width: number,
        align: 'left' | 'right' = 'left',
      ) => {
        doc.text(text, x, y, { width, align, lineBreak: false });
      };
      const flow = (
        text: string,
        size = 9,
        width = WIDTH,
        x = LEFT,
        gap = 12,
        bold = false,
        align: 'left' | 'right' = 'left',
      ) => {
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
        for (const line of lines(doc, text, width)) {
          if (doc.y + gap > bodyBottom) newPage();
          const y = doc.y;
          textLine(line, x, y, width, align);
          doc.y = y + gap;
        }
        doc.x = LEFT;
      };
      const space = (amount: number) => {
        doc.y += amount;
      };

      // Small seller logo above the right-hand company address.
      if (logo)
        doc.image(logo, 415, 36, {
          fit: [130, 36],
          // PDFKit aligns at the given top coordinate when valign is unset.
          align: 'right',
        });
      else {
        doc.fillColor(INK).font('Helvetica-Bold').fontSize(14);
        const wordmark = value(seller, 'display_name') || sellerName;
        const wordmarkLines = lines(doc, wordmark, 230);
        if (wordmarkLines.length <= 2)
          wordmarkLines.forEach((line, index) =>
            textLine(line, 315, 50 + index * 17, 230, 'right'),
          );
      }
      doc.y = 86;
      doc.fillColor(MUTED);
      flow(
        [sellerName, value(seller, 'street'), sellerCity]
          .filter(Boolean)
          .join('\n'),
        8.5,
        185,
        360,
        11.5,
        false,
        'right',
      );
      const companyEnd = doc.y;
      const companyPage = doc.bufferedPageRange().count;
      doc.y = companyPage === 1 ? 133 : companyEnd + 20;
      flow(
        invoice.document_type === 'quote'
          ? 'Angebotsempfänger'
          : 'Rechnungsempfänger',
        8,
        280,
        LEFT,
        12,
      );
      space(10);
      const recipientTop = doc.y;
      const recipientPage = doc.bufferedPageRange().count;
      const recipient = value(
        buyer,
        'company',
        'legal_name',
        'name',
        'buyer_name',
        'display_name',
      );
      const addressee = value(buyer, 'name');
      const identity = (text: string) => text.replace(/\s+/g, ' ').trim();
      doc.fillColor(INK);
      flow(recipient, 10.5, 280, LEFT, 14, true);
      flow(
        [
          identity(addressee) !== identity(recipient) ? addressee : '',
          value(buyer, 'street'),
          [value(buyer, 'zip', 'postal_code'), value(buyer, 'city')]
            .filter(Boolean)
            .join(' '),
        ]
          .filter(Boolean)
          .join('\n'),
        10,
        280,
        LEFT,
        14,
      );
      const recipientEnd = doc.y;
      const meta = [
        invoice.issue_date ? `Datum: ${date(invoice.issue_date)}` : '',
        invoice.delivery_date
          ? `Leistungsdatum: ${date(invoice.delivery_date)}`
          : '',
        invoice.due_date
          ? `${invoice.status === 'draft' ? 'Geplante Fälligkeit' : 'Fällig'}: ${date(invoice.due_date)}`
          : '',
        invoice.document_type === 'quote' && invoice.valid_until
          ? `Gültig bis: ${date(invoice.valid_until)}`
          : '',
      ].filter(Boolean);
      if (meta.length) {
        // Very long recipients may span pages. Metadata follows them in that case.
        doc.y =
          doc.bufferedPageRange().count === recipientPage
            ? Math.max(recipientTop, companyEnd + 14)
            : recipientEnd + 12;
        doc.fillColor(MUTED);
        flow(meta.join('\n'), 8.5, 185, 360, 13);
      }
      doc.y =
        Math.max(
          doc.y,
          recipientEnd,
          doc.bufferedPageRange().count === companyPage ? companyEnd : 0,
        ) + 32;
      if (doc.bufferedPageRange().count === 1) doc.y = Math.max(235, doc.y);
      if (doc.y + 80 > bodyBottom) newPage();
      doc.fillColor(INK);
      flow(title(invoice), 22, WIDTH, LEFT, 28, true);
      space(18);

      if (invoice.pending_tax) {
        const p = invoice.pending_tax;
        flow('Formal unvollständige Rechnung', 10, WIDTH, LEFT, 14, true);
        flow(
          `Tatsächlich abgeschlossener Leistungszeitraum: ${date(p.service_period_start)} bis ${date(p.service_period_end)}. Alle Positionen gehören zu diesem Zeitraum.`,
          9,
        );
        space(6);
        flow(
          'Die Steuernummer wurde beantragt und ist noch nicht erteilt. Eine USt-IdNr. liegt nicht vor. Diese Rechnung ist insoweit formal unvollständig. Nach Erteilung ergänzen wir die Angabe durch ein eindeutig zugeordnetes Dokument nach § 31 Absatz 5 UStDV. Eine Zusage zum Vorsteuerabzug ist damit nicht verbunden.',
          9,
        );
        space(16);
      }

      doc.font('Helvetica').fontSize(9);
      const rows = invoice.items.map((it) => [
        String(it.position),
        it.description,
        `${decimal(it.quantity)} ${it.unit}`,
        decimal(formatPlain(it.net_price, 4), 2),
        `${decimal(String(rateToPct(it.tax_rate)))}%`,
        decimal(it.line_net_eur, 2),
      ]);
      const numericWidth = (column: number, minimum: number, maximum: number) =>
        Math.min(
          maximum,
          Math.max(
            minimum,
            ...rows.map((row) => doc.widthOfString(row[column]) + 12),
          ),
        );
      const widths = [
        24,
        0,
        64,
        numericWidth(3, 66, 100),
        numericWidth(4, 34, 45),
        numericWidth(5, 64, 100),
      ];
      widths[1] = WIDTH - widths.reduce((sum, w) => sum + w, 0);
      const colX = widths.map(
        (_, i) => LEFT + widths.slice(0, i).reduce((sum, w) => sum + w, 0),
      );
      const drawCell = (text: string, column: number, y: number) =>
        textLine(
          text,
          colX[column] + (column === 0 ? 6 : 0),
          y,
          widths[column] - 8,
          column >= 3 ? 'right' : 'left',
        );
      const tableHeader = (continuation = '') => {
        if (continuation) {
          doc.fillColor(MUTED);
          flow(continuation, 8, WIDTH, LEFT, 12);
          space(8);
        }
        const y = doc.y;
        doc.rect(LEFT, y, WIDTH, 26).fill('#f0f3f4');
        doc.font('Helvetica-Bold').fontSize(8).fillColor(MUTED);
        ['Pos', 'Beschreibung', 'Menge', 'Preis €', 'USt', 'Netto €'].forEach(
          (text, i) => drawCell(text, i, y + 9),
        );
        doc.font('Helvetica').fontSize(9).fillColor(INK);
        doc.y = y + 34;
        doc.x = LEFT;
      };
      if (doc.y + 60 > bodyBottom) newPage();
      tableHeader();
      for (const row of rows) {
        const cells = row.map((text, i) => lines(doc, text, widths[i] - 8));
        const count = Math.max(...cells.map((c) => c.length));
        const height = Math.max(30, count * 13 + 14);
        const capacity = bodyBottom - LEFT - 54;
        if (
          doc.y + Math.min(height, 42) > bodyBottom ||
          (height <= capacity && doc.y + height > bodyBottom)
        ) {
          newPage();
          tableHeader('Positionen (Fortsetzung)');
        }
        let offset = 0;
        while (offset < count) {
          const available = Math.floor((bodyBottom - doc.y - 14) / 13);
          if (available < 1) {
            newPage();
            tableHeader(`Position ${row[0]} (Fortsetzung)`);
            continue;
          }
          const take = Math.min(count - offset, available);
          const y = doc.y;
          cells.forEach((cell, col) =>
            cell
              .slice(offset, offset + take)
              .forEach((line, index) => drawCell(line, col, y + index * 13)),
          );
          offset += take;
          doc.y = y + Math.max(30, take * 13 + 14);
          doc
            .moveTo(LEFT, doc.y - 7)
            .lineTo(RIGHT, doc.y - 7)
            .lineWidth(0.5)
            .strokeColor(RULE)
            .stroke();
          doc.x = LEFT;
          if (offset < count) {
            newPage();
            tableHeader(`Position ${row[0]} (Fortsetzung)`);
          }
        }
      }

      // One tax row per rate; show each taxable base only when rates are mixed.
      const summary = [
        ['Nettobetrag', `${decimal(invoice.net_total_eur, 2)} €`],
        ...groups.map((g) => [
          `Umsatzsteuer ${decimal(String(g.ratePct))} %${groups.length > 1 ? ` auf ${decimal(toEur(g.net), 2)} €` : ''}`,
          `${decimal(toEur(g.tax), 2)} €`,
        ]),
      ];
      const summaryHeight = summary.length * 21 + 50;
      if (doc.y + summaryHeight + 14 > bodyBottom) newPage();
      space(14);
      const summaryX = 255;
      doc.font('Helvetica').fontSize(9).fillColor(MUTED);
      for (const [label, amount] of summary) {
        const y = doc.y;
        const wrapped = lines(doc, label, 205);
        wrapped.forEach((line, i) => textLine(line, summaryX, y + i * 12, 205));
        textLine(amount, 461, y, 84, 'right');
        doc.y = y + Math.max(21, wrapped.length * 12 + 5);
      }
      const totalY = doc.y + 2;
      doc
        .moveTo(summaryX, totalY)
        .lineTo(RIGHT, totalY)
        .lineWidth(0.8)
        .strokeColor(INK)
        .stroke();
      doc.font('Helvetica-Bold').fontSize(11).fillColor(INK);
      const totalLabel = invoice.correction_of
        ? 'Stornobetrag'
        : invoice.document_type === 'quote'
          ? 'Angebotsbetrag'
          : 'Rechnungsbetrag';
      textLine(totalLabel, summaryX, totalY + 12, 175);
      doc.fontSize(14);
      textLine(
        `${decimal(invoice.gross_total_eur, 2)} €`,
        421,
        totalY + 10,
        124,
        'right',
      );
      doc.y = totalY + 46;
      doc.x = LEFT;
      if (invoice.notes) {
        doc.fillColor(MUTED);
        flow(invoice.notes, 9, WIDTH, LEFT, 12.5);
      }

      // Pathological legal fields remain complete in an appendix, never clipped.
      let appendixPage: number | undefined;
      if (footer.some((c) => c.overflow)) {
        newPage();
        appendixPage = doc.bufferedPageRange().count;
        doc.fillColor(INK);
        flow('Vollständige Unternehmensangaben', 16, WIDTH, LEFT, 22, true);
        space(16);
        for (const column of footer.filter((c) => c.overflow)) {
          flow(column.heading, 10, WIDTH, LEFT, 15, true);
          flow(column.text, 9, WIDTH, LEFT, 13);
          space(14);
        }
      }
      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        doc.page.margins.bottom = 0;
        doc
          .moveTo(LEFT, footerTop)
          .lineTo(RIGHT, footerTop)
          .lineWidth(0.6)
          .strokeColor(RULE)
          .stroke();
        footer.forEach((column, index) => {
          if (!column.text) return;
          const x = LEFT + index * 170;
          doc.font('Helvetica-Bold').fontSize(7.5).fillColor(INK);
          textLine(column.heading, x, footerTop + 12, footerWidth);
          doc.font('Helvetica').fillColor(MUTED);
          const content = column.overflow
            ? [`Vollständige Angaben ab Seite ${appendixPage}`]
            : column.lines;
          content.forEach((line, lineIndex) =>
            textLine(
              line,
              x,
              footerTop + 26 + lineIndex * footerLine,
              footerWidth,
            ),
          );
        });
        doc.font('Helvetica').fontSize(7).fillColor(MUTED);
        textLine(
          `Seite ${i + 1} von ${range.count}`,
          LEFT,
          803,
          WIDTH,
          'right',
        );
      }
      doc.flushPages();
      doc.end();
    } catch (error) {
      doc.destroy();
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
