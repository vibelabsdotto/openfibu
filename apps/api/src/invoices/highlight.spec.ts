import { highlightGlyphs, withoutHighlight } from './highlight';
import { renderInvoicePdf } from './invoice-pdf';
import type { InvoiceShape } from './invoices.service';
import { highlightedPieces } from './pdf.testing';
import { buildZugferdXml } from './zugferd-format';

const invoice = (overrides: Partial<InvoiceShape> = {}): InvoiceShape =>
  ({
    id: '11111111-1111-4111-8111-111111111111',
    document_type: 'invoice',
    number: 'RE-2026-0043',
    status: 'final',
    seller_snapshot: {
      name: 'Beispiel UG (haftungsbeschränkt)',
      street: 'Musterstraße 1',
      zip: '10115',
      city: 'Berlin',
      country: 'DE',
      tax_id: 'DE123456789',
      tax_number: '30/123/45678',
      email: 'rechnung@example.org',
      phone: '+49 30 123456',
      iban: 'DE89370400440532013000',
    },
    buyer_snapshot: {
      name: 'Kunde GmbH',
      street: 'Kundenweg 2',
      zip: '01067',
      city: 'Dresden',
      country: 'DE',
      email: 'kunde@example.org',
    },
    issue_date: '2026-12-01',
    due_date: '2026-12-15',
    delivery_date: '2026-12-01',
    document_settings: {
      currency: 'EUR',
      language: 'de',
      payment_method: 'bank_transfer',
      tax_regime: 'domestic',
    },
    notes: '',
    net_total: 1000000,
    tax_total: 190000,
    gross_total: 1190000,
    paid_sum: 0,
    remaining: 1190000,
    attachments: [],
    payments: [],
    items: [
      {
        id: '22222222-2222-4222-8222-222222222222',
        position: 1,
        article_id: null,
        name: 'Beratung',
        description: '',
        quantity: '1',
        unit: 'Std',
        net_price: 1000000,
        tax_rate: '19',
        line_net: 1000000,
        line_tax: 190000,
        line_gross: 1190000,
      },
    ],
    ...overrides,
  }) as unknown as InvoiceShape;

const reds = async (overrides: Partial<InvoiceShape>) =>
  highlightedPieces(await renderInvoicePdf(invoice(overrides), []));
const highlighted = (text: string) =>
  highlightGlyphs(text)
    .filter((glyph) => glyph.highlighted)
    .map((glyph) => glyph.ch)
    .join('');

describe('highlighted invoice text', () => {
  it('reads **text** and leaves other asterisks as written', () => {
    expect(highlighted('Bitte **neue IBAN** beachten')).toBe('neue IBAN');
    expect(highlighted('**A** und **B\nC**')).toBe('AB\nC');
    expect(withoutHighlight('Bitte **neue IBAN** beachten')).toBe(
      'Bitte neue IBAN beachten',
    );
    for (const text of [
      '*** Achtung ***',
      '2 ** 3 ** 4',
      'Preis** ab Lager',
      '****',
    ]) {
      expect(highlighted(text)).toBe('');
      expect(withoutHighlight(text)).toBe(text);
    }
  });

  it('prints it red in introduction, additional text and closing text', async () => {
    const settings = invoice().document_settings!;
    const text = 'Bitte **neue IBAN** beachten';
    expect(await reds({ notes: 'Bitte neue IBAN beachten' })).toBe(0);
    expect(await reds({ notes: text })).toBe(1);
    expect(
      await reds({
        notes: text,
        document_settings: {
          ...settings,
          header_text: text,
          footer_text: text,
        },
      }),
    ).toBe(3);
    expect(await reds({ document_type: 'quote', notes: text })).toBe(1);
  });

  it('wraps long highlighted text over several lines', async () => {
    expect(
      await reds({
        notes: `**${'Neue Bankverbindung beachten. '.repeat(20)}!**`,
      }),
    ).toBeGreaterThan(4);
  });

  it('keeps the asterisks out of the e-invoice data', () => {
    const xml = buildZugferdXml(
      invoice({ notes: 'Bitte **neue IBAN** beachten' }),
    );
    expect(xml).toContain('Bitte neue IBAN beachten');
    expect(xml).not.toContain('**');
  });
});
