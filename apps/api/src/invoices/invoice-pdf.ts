import PDFDocument from 'pdfkit';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { InvoiceShape } from './invoices.service';
import { formatPlain, toEur } from '../money';
import { hasAmounts } from './required-fields/validation';
import { REVERSE_CHARGE_STATEMENT } from './eu-reverse-charge';
import { highlightGlyphs, type Glyph } from './highlight';
import {
  computeInvoiceAmounts,
  type InvoiceDiscount,
  type InvoiceTaxGroup,
} from './invoice-math';

type TaxGroup = { ratePct: number; net: number; tax: number };
// Structural types keep the renderer compatible with the existing service shape.
// DocumentSettings and Discount from document-settings are assignable to these.
interface PdfDocumentSettings {
  service_timing?: import('./service-period').ServiceTiming | null;
  subject?: string | null;
  header_text?: string | null;
  footer_text?: string | null;
  currency?: 'EUR' | 'USD' | 'GBP' | 'CHF';
  language?: 'de' | 'en';
  payment_method?:
    | 'bank_transfer'
    | 'cash'
    | 'direct_debit'
    | 'paypal'
    | 'credit_card'
    | 'netting'
    | 'cheque';
  contact_person?: string | null;
  cost_center?: string | null;
  cash_discount?: { days: number; percent: string } | null;
  discount?: InvoiceDiscount | null;
  tax_regime?:
    | 'domestic'
    | 'domestic_exempt'
    | 'reverse_charge'
    | 'reverse_charge_eu'
    | 'non_taxable_abroad'
    | 'intra_community'
    | 'export'
    | 'small_business';
  tax_exemption_reason?: string | null;
}
type PdfInvoiceShape = Omit<InvoiceShape, 'items' | 'document_settings'> & {
  document_settings?: PdfDocumentSettings | null;
  items: (InvoiceShape['items'][number] & {
    name?: string | null;
    discount?: InvoiceDiscount | null;
  })[];
};
const LEFT = 50;
const WIDTH = 495;
const RIGHT = LEFT + WIDTH;
const INK = '#16232e';
const MUTED = '#4a5a66';
const RULE = '#dfe4e7';
const HIGHLIGHT = '#b42318';

export const FONT_REGULAR = 'InvoiceSans';
export const FONT_BOLD = 'InvoiceSans-Bold';
/**
 * Eingebettete Fonts (Liberation Sans, OFL-1.1, metrikkompatibel zu
 * Arial/Helvetica): PDF/A-3 verlangt eingebettete Fonts, Base-14-Helvetica
 * ist nie eingebettet. Das Layout bleibt durch metrikompatible Glyphen stabil.
 */
function invoiceFontPaths(): { regular: string; bold: string } {
  const candidates = [
    join(__dirname, '..', '..', 'assets', 'fonts'),
    join(__dirname, '..', '..', '..', 'assets', 'fonts'),
  ];
  for (const dir of candidates) {
    const regular = join(dir, 'LiberationSans-Regular.ttf');
    const bold = join(dir, 'LiberationSans-Bold.ttf');
    if (existsSync(regular) && existsSync(bold)) return { regular, bold };
  }
  throw new Error('invoice font assets missing (apps/api/assets/fonts)');
}
export function registerInvoiceFonts(doc: PDFKit.PDFDocument): void {
  const { regular, bold } = invoiceFontPaths();
  doc.registerFont(FONT_REGULAR, regular);
  doc.registerFont(FONT_BOLD, bold);
  doc.font(FONT_REGULAR);
}

function value(snapshot: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const v = snapshot[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}
/** Format exact decimals without changing invoice arithmetic or SCALE4 prices. */
function decimal(plain: string, minimumDecimals = 0, language = 'de'): string {
  const [integer, fraction = ''] = plain.split('.');
  const decimals = fraction.replace(/0+$/, '').padEnd(minimumDecimals, '0');
  return (
    integer.replace(/\B(?=(\d{3})+(?!\d))/g, language === 'en' ? ',' : '.') +
    (decimals ? `${language === 'en' ? '.' : ','}${decimals}` : '')
  );
}
function displayDate(value: string, language: string): string {
  return language === 'en'
    ? value
    : value.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3.$2.$1');
}
function title(invoice: PdfInvoiceShape): string {
  const english = invoice.document_settings?.language === 'en';
  const kind = invoice.correction_of
    ? english
      ? 'Cancellation invoice'
      : 'Stornorechnung'
    : invoice.document_type === 'quote'
      ? english
        ? 'Quote'
        : 'Angebot'
      : english
        ? 'Invoice'
        : 'Rechnung';
  return invoice.status === 'draft'
    ? english
      ? `Draft ${kind.toLowerCase()}`
      : kind === 'Angebot'
        ? 'Angebotsentwurf'
        : `${kind}sentwurf`
    : `${kind} ${invoice.number}`;
}
const joined = (glyphs: Glyph[]) => glyphs.map((glyph) => glyph.ch).join('');
/** Break at spaces; a word wider than the line breaks inside. */
function wrap(glyphs: Glyph[], fits: (line: Glyph[]) => boolean): Glyph[][] {
  const result: Glyph[][] = [];
  let line: Glyph[] = [];
  let word: Glyph[] = [];
  const endWord = () => {
    if (!word.length) return;
    const highlighted = !!line.at(-1)?.highlighted && word[0].highlighted;
    const next = line.length
      ? [...line, { ch: ' ', highlighted }, ...word]
      : word;
    if (fits(next)) line = next;
    else {
      if (line.length) result.push(line);
      line = [];
      for (const glyph of word) {
        if (line.length && !fits([...line, glyph])) {
          result.push(line);
          line = [];
        }
        line.push(glyph);
      }
    }
    word = [];
  };
  const endLine = () => {
    endWord();
    result.push(line);
    line = [];
  };
  for (const glyph of glyphs) {
    if (glyph.ch === '\n') endLine();
    else if (/\s/.test(glyph.ch)) endWord();
    else word.push(glyph);
  }
  endLine();
  return result;
}
/** Pre-wrap all cells so PDFKit cannot advance only one column to another page. */
export function lines(
  doc: PDFKit.PDFDocument,
  text: string,
  width: number,
): string[] {
  const plain = [...text].map((ch) => ({ ch, highlighted: false }));
  return wrap(plain, (line) => doc.widthOfString(joined(line)) <= width).map(
    joined,
  );
}

/** Room for the seller logo in points. */
export const LOGO_BOX: [number, number] = [130, 36];

/** Pure PDF renderer. Logo bytes must have been validated by the storage boundary. */
export function renderInvoicePdf(
  invoice: PdfInvoiceShape,
  groups: readonly (TaxGroup | InvoiceTaxGroup)[] = [],
  logo?: Buffer,
): Promise<Buffer> {
  const settings = invoice.document_settings ?? {};
  const language = settings.language ?? 'de';
  const currency = settings.currency ?? 'EUR';
  const t = (de: string, en: string) => (language === 'en' ? en : de);
  const number = (plain: string, minimumDecimals = 0) =>
    decimal(plain, minimumDecimals, language);
  const money = (minor: number | bigint | null) =>
    minor === null
      ? t('unvollständig', 'incomplete')
      : `${number(toEur(minor), 2)} ${currency}`;
  const date = (day: string) => displayDate(day, language);
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: LEFT,
      bufferPages: true,
      info: {
        Title: title(invoice),
        ...(settings.subject ? { Subject: settings.subject } : {}),
      },
    });
    registerInvoiceFonts(doc);
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      // Draft previews cannot trust stale totals or undiscounted caller groups.
      // Archived originals are returned by the service without calling this renderer.
      const completeAmounts =
        invoice.items.length > 0 && invoice.items.every(hasAmounts);
      const amounts =
        completeAmounts &&
        (invoice.status === 'draft' ||
          groups.length === 0 ||
          settings.discount ||
          invoice.items.some((it) => it.discount))
          ? computeInvoiceAmounts(invoice.items, settings.discount)
          : null;
      const taxGroups =
        amounts?.groups ??
        groups.map((group) => ({
          rate: 'rate' in group ? group.rate : group.ratePct,
          net: group.net,
          tax: group.tax,
        }));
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
      const letterhead = value(seller, 'letterhead');
      const footerColumns = [
        {
          heading: t('Unternehmen', 'Company'),
          text: [
            sellerName,
            value(seller, 'street'),
            sellerCity,
            // With a company profile the details of its legal form are frozen
            // in one block; older snapshots keep their single fields.
            ...(letterhead
              ? [letterhead]
              : [
                  labelled(
                    t('Geschäftsführer', 'Managing director'),
                    value(seller, 'managing_director'),
                  ),
                  labelled(
                    t('Sitz', 'Registered office'),
                    value(seller, 'registered_office'),
                  ),
                ]),
          ]
            .filter(Boolean)
            .join('\n'),
        },
        {
          heading: t('Kontakt & Rechtliches', 'Contact & legal details'),
          text: [
            value(seller, 'email'),
            value(seller, 'phone'),
            value(seller, 'website'),
            letterhead
              ? ''
              : labelled(
                  t('Handelsregister', 'Commercial register'),
                  value(seller, 'commercial_register'),
                ),
            labelled(
              t('USt-IdNr.', 'VAT ID'),
              value(seller, 'tax_id', 'vat_id'),
            ),
            labelled(
              t('Steuernummer', 'Tax number'),
              value(seller, 'tax_number'),
            ),
          ]
            .filter(Boolean)
            .join('\n'),
        },
        {
          heading: t('Bankverbindung', 'Bank details'),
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
      doc.font(FONT_REGULAR).fontSize(7.5);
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
        doc.font(bold ? FONT_BOLD : FONT_REGULAR).fontSize(size);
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
      /** Free text of the user; highlighted parts are bold and red. */
      const flowText = (text: string, gap: number, color: string) => {
        const parts = (line: Glyph[]) => {
          const result: Glyph[][] = [];
          for (const glyph of line) {
            const last = result.at(-1);
            if (last?.[0].highlighted === glyph.highlighted) last.push(glyph);
            else result.push([glyph]);
          }
          return result;
        };
        const width = (part: Glyph[]) =>
          doc
            .font(part[0].highlighted ? FONT_BOLD : FONT_REGULAR)
            .widthOfString(joined(part));
        doc.fontSize(9);
        const wrapped = wrap(
          highlightGlyphs(text),
          (line) =>
            parts(line).reduce((sum, part) => sum + width(part), 0) <= WIDTH,
        );
        for (const line of wrapped) {
          if (doc.y + gap > bodyBottom) newPage();
          const y = doc.y;
          let x = LEFT;
          for (const part of parts(line)) {
            const partWidth = width(part);
            doc.fillColor(part[0].highlighted ? HIGHLIGHT : color);
            textLine(joined(part), x, y, WIDTH);
            x += partWidth;
          }
          doc.y = y + gap;
        }
        doc.font(FONT_REGULAR).fillColor(color);
        doc.x = LEFT;
      };

      // Small seller logo above the right-hand company address.
      if (logo)
        doc.image(logo, 415, 36, {
          fit: LOGO_BOX,
          // PDFKit aligns at the given top coordinate when valign is unset.
          align: 'right',
        });
      else {
        doc.fillColor(INK).font(FONT_BOLD).fontSize(14);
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
          ? t('Angebotsempfänger', 'Quote recipient')
          : t('Rechnungsempfänger', 'Invoice recipient'),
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
      // Domestic mail carries no country; abroad the name reads better than its code.
      const country = value(buyer, 'country');
      const countryLine =
        !country || country === (value(seller, 'country') || 'DE')
          ? ''
          : /^[A-Z]{2}$/.test(country)
            ? (new Intl.DisplayNames([language], { type: 'region' }).of(
                country,
              ) ?? country)
            : country;
      const identity = (text: string) => text.replace(/\s+/g, ' ').trim();
      doc.fillColor(INK);
      flow(recipient, 10.5, 280, LEFT, 14, true);
      flow(
        [
          identity(addressee) !== identity(recipient) ? addressee : '',
          value(buyer, 'address_extra'),
          value(buyer, 'street'),
          [value(buyer, 'zip', 'postal_code'), value(buyer, 'city')]
            .filter(Boolean)
            .join(' '),
          countryLine,
          // § 14a Abs. 1 UStG: the recipient's VAT ID under reverse charge.
          invoice.document_settings?.tax_regime === 'reverse_charge_eu'
            ? `${t('USt-IdNr.', 'VAT ID')}: ${value(buyer, 'tax_id')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n'),
        10,
        280,
        LEFT,
        14,
      );
      const recipientEnd = doc.y;
      const timingMode = invoice.document_settings?.service_timing?.mode;
      const timingMonth = invoice.document_settings?.service_timing?.month;
      const monthLabel =
        timingMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(timingMonth)
          ? new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'de-DE', {
              month: 'long',
              year: 'numeric',
              timeZone: 'UTC',
            }).format(new Date(`${timingMonth}-01T00:00:00Z`))
          : '?';
      const meta = [
        timingMode === 'month'
          ? `${t('Leistungsmonat', 'Service month')}: ${monthLabel}`
          : timingMode === 'issue_date'
            ? `${t('Leistungsdatum entspricht Rechnungsdatum', 'Service date equals invoice date')}: ${invoice.issue_date ? date(invoice.issue_date) : '?'}`
            : '',
        (!timingMode || timingMode === 'range') &&
        (invoice.service_period_start || invoice.service_period_end)
          ? `${t('Leistungszeitraum', 'Service period')}: ${invoice.service_period_start ? date(invoice.service_period_start) : '?'} ${t('bis', 'to')} ${invoice.service_period_end ? date(invoice.service_period_end) : '?'}`
          : '',
        invoice.issue_date
          ? `${t('Datum', 'Date')}: ${date(invoice.issue_date)}`
          : '',
        (!timingMode || timingMode === 'date') && invoice.delivery_date
          ? `${t('Leistungsdatum', 'Service date')}: ${date(invoice.delivery_date)}`
          : '',
        invoice.due_date
          ? `${invoice.status === 'draft' ? t('Geplante Fälligkeit', 'Planned due date') : t('Fällig', 'Due date')}: ${date(invoice.due_date)}`
          : '',
        invoice.document_type === 'quote' && invoice.valid_until
          ? `${t('Gültig bis', 'Valid until')}: ${date(invoice.valid_until)}`
          : '',
        labelled(
          t('Ansprechpartner', 'Contact person'),
          settings.contact_person ?? '',
        ),
        labelled(t('Referenz', 'Reference'), value(buyer, 'buyer_reference')),
        // BT-19: cost centre given by the customer, not an internal one.
        labelled(
          t('Kostenstelle des Kunden', 'Customer cost centre'),
          settings.cost_center ?? '',
        ),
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
      if (invoice.status === 'draft') {
        const missing = [
          !sellerName && t('Aussteller', 'Seller'),
          !value(buyer, 'name') && t('Empfänger', 'Recipient'),
          !invoice.issue_date && t('Rechnungsdatum', 'Issue date'),
          !invoice.payment_terms && t('Zahlungsbedingungen', 'Payment terms'),
          !invoice.items.length && t('Positionen', 'Items'),
          !completeAmounts && t('Beträge', 'Amounts'),
        ].filter(Boolean);
        if (missing.length) {
          flow(
            `${t('Noch unvollständig', 'Still incomplete')}: ${missing.join(', ')}.`,
            9,
          );
          space(10);
        }
      }
      if (settings.subject) {
        flow(settings.subject, 12, WIDTH, LEFT, 17, true);
        space(10);
      }
      if (settings.header_text) {
        flowText(settings.header_text, 13, INK);
        space(16);
      }

      if (invoice.pending_tax) {
        const p = invoice.pending_tax;
        flow(
          t('Formal unvollständige Rechnung', 'Formally incomplete invoice'),
          10,
          WIDTH,
          LEFT,
          14,
          true,
        );
        if (p.service_scope === 'monthly_services') {
          flow(
            t(
              'Die tatsächlichen Einzelzeiträume und der Vorausabrechnungscharakter laufender Monatsleistungen sind je Position angegeben. Nur ausdrücklich belegte Positionen sind abgeschlossen.',
              'The actual individual service periods and advance billing of ongoing monthly services are stated for each item. Only items with explicit supporting evidence are completed.',
            ),
            9,
          );
        } else if (p.mode !== 'owner_force') {
          flow(
            t(
              `Tatsächlich abgeschlossener Leistungszeitraum: ${date(p.service_period_start ?? '')} bis ${date(p.service_period_end ?? '')}. Alle Positionen gehören zu diesem Zeitraum.`,
              `Actual completed service period: ${date(p.service_period_start ?? '')} to ${date(p.service_period_end ?? '')}. All items relate to this period.`,
            ),
            9,
          );
        }
        space(6);
        flow(
          p.mode === 'owner_force'
            ? t(
                'Die Steuernummer oder USt-IdNr. des Rechnungsausstellers fehlt. Diese Rechnung ist insoweit formal unvollständig. § 31 Absatz 5 UStDV ermöglicht eine eindeutig zugeordnete Berichtigung, befreit aber nicht von der Pflichtangabe. Die fehlende Nummer ist separat zu ergänzen. Eine Zusage zum Vorsteuerabzug ist damit nicht verbunden.',
                'The issuer’s tax number or VAT ID is missing. This invoice is formally incomplete in this respect. Section 31(5) UStDV allows a clearly referenced correction but does not waive the mandatory information. The missing number must be supplemented separately. This does not guarantee entitlement to input VAT deduction.',
              )
            : t(
                'Die Steuernummer wurde beantragt und ist noch nicht erteilt. Eine USt-IdNr. liegt nicht vor. Diese Rechnung ist insoweit formal unvollständig. Dieser Hinweis ersetzt die fehlende Pflichtangabe nicht. Nach Erteilung ergänzen wir die Angabe durch ein eindeutig zugeordnetes Dokument nach § 31 Absatz 5 UStDV. Eine Zusage zum Vorsteuerabzug ist damit nicht verbunden.',
                'A tax number has been requested but has not yet been issued. No VAT ID is available. This invoice is formally incomplete in this respect. This notice does not replace the missing mandatory information. Once issued, we will supply it in a clearly referenced supplementary document under section 31(5) UStDV. This does not guarantee entitlement to input VAT deduction.',
              ),
          9,
        );
        space(16);
      }

      doc.font(FONT_REGULAR).fontSize(9);
      const discountLabel = (label: string, discount: InvoiceDiscount) =>
        discount.kind === 'percent'
          ? `${label} ${number(discount.value)} %`
          : label;
      const rows = invoice.items.map((it, index) => {
        const calculated = amounts?.lines[index];
        const description = [
          it.name,
          it.description,
          (it.service_period_start || it.service_period_end) &&
          !/(?:Leistungszeitraum|Service period):/.test(it.description)
            ? `${t('Leistungszeitraum', 'Service period')}: ${it.service_period_start ? date(it.service_period_start) : '?'} ${t('bis', 'to')} ${it.service_period_end ? date(it.service_period_end) : '?'}`
            : '',
          it.tax_exemption_reason,
          it.discount && calculated
            ? `${discountLabel(t('Positionsrabatt', 'Line discount'), it.discount)}: -${money(calculated.discount_amount)}`
            : '',
          settings.discount && calculated
            ? `${t('Rechnungsrabatt anteilig', 'Allocated invoice discount')}: -${money(calculated.document_discount_amount)}`
            : '',
        ]
          .filter(Boolean)
          .join('\n');
        return [
          String(it.position),
          description,
          `${it.quantity === null ? '?' : number(it.quantity)} ${it.unit}`,
          it.net_price === null ? '?' : number(formatPlain(it.net_price, 4), 2),
          it.tax_rate === null ? '?' : `${number(it.tax_rate)}%`,
          calculated
            ? number(toEur(calculated.line_net), 2)
            : it.line_net === null
              ? '?'
              : number(toEur(it.line_net), 2),
        ];
      });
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
        doc.font(FONT_BOLD).fontSize(8).fillColor(MUTED);
        [
          t('Pos', 'No.'),
          t('Beschreibung', 'Description'),
          t('Menge', 'Quantity'),
          `${t('Preis', 'Price')} ${currency}`,
          t('USt', 'VAT'),
          `${t('Netto', 'Net')} ${currency}`,
        ].forEach((text, i) => drawCell(text, i, y + 9));
        doc.font(FONT_REGULAR).fontSize(9).fillColor(INK);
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
          tableHeader(t('Positionen (Fortsetzung)', 'Items (continued)'));
        }
        let offset = 0;
        while (offset < count) {
          const available = Math.floor((bodyBottom - doc.y - 14) / 13);
          if (available < 1) {
            newPage();
            tableHeader(
              t(
                `Position ${row[0]} (Fortsetzung)`,
                `Item ${row[0]} (continued)`,
              ),
            );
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
            tableHeader(
              t(
                `Position ${row[0]} (Fortsetzung)`,
                `Item ${row[0]} (continued)`,
              ),
            );
          }
        }
      }

      // Table nets already include the allocated document discount.
      // The subtotal explains that deduction, rather than applying it twice.
      const documentDiscount =
        amounts?.lines.reduce(
          (sum, line) => sum + BigInt(line.document_discount_amount),
          0n,
        ) ?? 0n;
      const netTotal = amounts?.net_total ?? invoice.net_total;
      const grossTotal = amounts?.gross_total ?? invoice.gross_total;
      const summary: string[][] = [];
      if (settings.discount && amounts) {
        summary.push(
          [
            t(
              'Zwischensumme nach Positionsrabatten',
              'Subtotal after line discounts',
            ),
            money(BigInt(amounts.net_total) + documentDiscount),
          ],
          [
            discountLabel(
              t('Rechnungsrabatt', 'Invoice discount'),
              settings.discount,
            ),
            `-${money(documentDiscount)}`,
          ],
        );
      }
      summary.push(
        [t('Nettobetrag', 'Net amount'), money(netTotal)],
        // § 34a Satz 1 Nr. 4 UStDV: one sum, no tax line.
        ...(settings.tax_regime === 'small_business' ? [] : taxGroups).map(
          (g) => [
            `${t('Umsatzsteuer', 'VAT')} ${number(String(g.rate))} %${taxGroups.length > 1 ? ` ${t('auf', 'on')} ${money(g.net)}` : ''}`,
            money(g.tax),
          ],
        ),
      );
      const summaryX = 150;
      const summaryLabelWidth = 195;
      const summaryAmountWidth = 190;
      const amountX = RIGHT - summaryAmountWidth;
      doc.font(FONT_REGULAR).fontSize(9).fillColor(MUTED);
      const summaryRows = summary.map(([label, amount]) => {
        const wrapped = lines(doc, label, summaryLabelWidth);
        return {
          wrapped,
          amount,
          height: Math.max(21, wrapped.length * 12 + 5),
        };
      });
      const summaryHeight =
        summaryRows.reduce((sum, row) => sum + row.height, 0) + 50;
      if (doc.y + summaryHeight + 14 > bodyBottom) newPage();
      space(14);
      for (const row of summaryRows) {
        if (doc.y + row.height + 50 > bodyBottom) newPage();
        const y = doc.y;
        row.wrapped.forEach((line, i) =>
          textLine(line, summaryX, y + i * 12, summaryLabelWidth),
        );
        textLine(row.amount, amountX, y, summaryAmountWidth, 'right');
        doc.y = y + row.height;
      }
      const totalY = doc.y + 2;
      doc
        .moveTo(summaryX, totalY)
        .lineTo(RIGHT, totalY)
        .lineWidth(0.8)
        .strokeColor(INK)
        .stroke();
      doc.font(FONT_BOLD).fontSize(11).fillColor(INK);
      const totalLabel = invoice.correction_of
        ? t('Stornobetrag', 'Cancellation amount')
        : invoice.document_type === 'quote'
          ? t('Angebotsbetrag', 'Quote total')
          : t('Rechnungsbetrag', 'Invoice total');
      textLine(totalLabel, summaryX, totalY + 12, summaryLabelWidth);
      doc.fontSize(14);
      textLine(
        money(grossTotal),
        amountX,
        totalY + 10,
        summaryAmountWidth,
        'right',
      );
      doc.y = totalY + 46;
      doc.x = LEFT;
      doc.fillColor(MUTED);
      const methods = {
        bank_transfer: t('Überweisung', 'Bank transfer'),
        cash: t('Barzahlung', 'Cash'),
        direct_debit: t('Lastschrift', 'Direct debit'),
        paypal: t('Online-Zahlung', 'Online payment'),
        netting: t('Verrechnung', 'Netting'),
        cheque: t('Scheck', 'Cheque'),
        credit_card: t('Kreditkarte', 'Credit card'),
      };
      // A cancellation never repeats the debit announcement or the cash
      // discount of the original (createCorrectionTx already strips both).
      const correction = Boolean(invoice.correction_of);
      if (
        settings.payment_method &&
        !(correction && settings.payment_method === 'direct_debit')
      ) {
        flow(
          `${t('Zahlungsart', 'Payment method')}: ${methods[settings.payment_method]}`,
          9,
        );
        space(6);
      }
      const paymentTerms = invoice.payment_terms;
      if (
        paymentTerms &&
        typeof paymentTerms === 'object' &&
        'text' in paymentTerms &&
        typeof paymentTerms.text === 'string' &&
        paymentTerms.text.trim()
      ) {
        flow(paymentTerms.text, 9, WIDTH, LEFT, 12.5);
        space(8);
      }
      if (settings.cash_discount && !correction) {
        const { days, percent } = settings.cash_discount;
        flow(
          t(
            `Bei Zahlung innerhalb von ${days} Tagen ab Rechnungsdatum: ${number(percent)} % Skonto. Der Rechnungsbetrag oben ist ohne Skontoabzug.`,
            `For payment within ${days} days of the invoice date: ${number(percent)} % early payment discount. The invoice total above is before any early payment discount.`,
          ),
          9,
          WIDTH,
          LEFT,
          12.5,
        );
        space(8);
      }
      const regimes = {
        domestic: t(
          'Inland, umsatzsteuerpflichtig',
          'Domestic, subject to VAT',
        ),
        domestic_exempt: t('Inland, umsatzsteuerfrei', 'Domestic, VAT exempt'),
        reverse_charge: t(
          'Steuerschuldnerschaft des Leistungsempfängers',
          'Reverse charge',
        ),
        reverse_charge_eu: t(
          `${REVERSE_CHARGE_STATEMENT}. Sonstige Leistung, Leistungsort nach § 3a Abs. 2 UStG im Mitgliedstaat des Leistungsempfängers.`,
          `Reverse charge (${REVERSE_CHARGE_STATEMENT}). Service taxable in the recipient's member state, Art. 44 and 196 VAT Directive.`,
        ),
        non_taxable_abroad: t(
          'Nicht im Inland steuerbar',
          'Outside domestic VAT scope',
        ),
        intra_community: t(
          'Innergemeinschaftliche Lieferung',
          'Intra-community supply',
        ),
        export: t('Ausfuhrlieferung', 'Export supply'),
        small_business: t(
          'Kleinunternehmerregelung',
          'Small business VAT scheme',
        ),
      };
      // Plain domestic VAT is internal bookkeeping; only special regimes
      // carry a statutory hint for the recipient.
      // § 34a UStDV: the reference to the exemption is the reason itself.
      const smallBusiness = settings.tax_regime === 'small_business';
      if (
        settings.tax_regime &&
        settings.tax_regime !== 'domestic' &&
        !(smallBusiness && settings.tax_exemption_reason && language !== 'en')
      ) {
        flow(
          `${t('Steuerregelung', 'Tax treatment')}: ${regimes[settings.tax_regime]}`,
          9,
        );
        space(6);
      }
      if (
        settings.tax_exemption_reason &&
        !(
          settings.tax_regime === 'reverse_charge_eu' &&
          settings.tax_exemption_reason === REVERSE_CHARGE_STATEMENT
        )
      ) {
        flow(
          smallBusiness
            ? settings.tax_exemption_reason
            : `${t('Steuerbefreiungsgrund', 'Tax exemption reason')}: ${settings.tax_exemption_reason}`,
          9,
        );
        space(8);
      }
      if (invoice.notes) {
        flowText(invoice.notes, 12.5, MUTED);
      }
      if (settings.footer_text) {
        space(12);
        flowText(settings.footer_text, 12.5, MUTED);
      }

      // Pathological legal fields remain complete in an appendix, never clipped.
      let appendixPage: number | undefined;
      if (footer.some((c) => c.overflow)) {
        newPage();
        appendixPage = doc.bufferedPageRange().count;
        doc.fillColor(INK);
        flow(
          t('Vollständige Unternehmensangaben', 'Full company details'),
          16,
          WIDTH,
          LEFT,
          22,
          true,
        );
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
        if (invoice.status === 'draft') {
          doc.font(FONT_BOLD).fontSize(11).fillColor(MUTED);
          textLine(t('ENTWURF', 'DRAFT / ENTWURF'), LEFT, 29, 200);
        }
        doc
          .moveTo(LEFT, footerTop)
          .lineTo(RIGHT, footerTop)
          .lineWidth(0.6)
          .strokeColor(RULE)
          .stroke();
        footer.forEach((column, index) => {
          if (!column.text) return;
          const x = LEFT + index * 170;
          doc.font(FONT_BOLD).fontSize(7.5).fillColor(INK);
          textLine(column.heading, x, footerTop + 12, footerWidth);
          doc.font(FONT_REGULAR).fillColor(MUTED);
          const content = column.overflow
            ? [
                t(
                  `Vollständige Angaben ab Seite ${appendixPage}`,
                  `Full details from page ${appendixPage}`,
                ),
              ]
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
        doc.font(FONT_REGULAR).fontSize(7).fillColor(MUTED);
        textLine(
          t(
            `Seite ${i + 1} von ${range.count}`,
            `Page ${i + 1} of ${range.count}`,
          ),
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
