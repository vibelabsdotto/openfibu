import { aggregateUstva, type UstvaInput } from '../common/tax';
import { taxCaseIssues } from '../common/tax-cases';
import { zmReport } from '../ustva/zm';
import { assertEditorFinalization } from './document-settings';
import {
  euReverseChargeIssues,
  REVERSE_CHARGE_STATEMENT,
} from './eu-reverse-charge';
import type { InvoiceShape } from './invoices.service';
import { invoicePostingTaxFields } from './posting-tax-fields';
import { buildZugferdXml } from './zugferd-format';

/**
 * Ausgangsrechnung mit EU-Reverse-Charge (§ 3a Abs. 2, § 13b UStG):
 * Pflichtangaben, Buchungssteuerfelder, Kz 21/ZM und ZUGFeRD-Kategorie AE.
 * Rein rechnerisch, ohne Datenbank. Form wie die Google-Entwürfe.
 */
const GOOGLE_VAT = 'IE9825613N';
const ITEM_ID = '22222222-2222-4222-8222-222222222222';
const seller = {
  name: 'VibeLabs UG (haftungsbeschränkt)',
  street: 'Musterstraße 1',
  zip: '10115',
  city: 'Berlin',
  country: 'DE',
  tax_id: 'DE123456789',
  tax_number: '30/123/45678',
  email: 'rechnung@example.org',
  phone: '+49 30 123456',
  iban: 'DE89370400440532013000',
};
const buyer = {
  name: 'Google Commerce Limited',
  street: 'Gordon House, Barrow Street',
  zip: 'D04 E5W5',
  city: 'Dublin 4',
  country: 'IE',
  tax_id: GOOGLE_VAT,
  email: '',
};
const reason =
  'Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge, § 13b UStG)';

function invoice(overrides: Partial<InvoiceShape> = {}): InvoiceShape {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    document_type: 'invoice',
    number: 'RE-2026-0042',
    status: 'final',
    seller_snapshot: seller,
    buyer_snapshot: buyer,
    contact_id: null,
    source_quote_id: null,
    issue_date: '2026-12-01',
    due_date: '2026-12-31',
    valid_until: null,
    delivery_date: null,
    document_settings: {
      currency: 'EUR',
      language: 'de',
      payment_method: 'bank_transfer',
      tax_regime: 'reverse_charge_eu',
      tax_exemption_reason: REVERSE_CHARGE_STATEMENT,
      service_timing: { mode: 'month', month: '2026-11' },
    },
    finalized_xml: null,
    finalized_pdf_b64: null,
    xml_sha256: null,
    pdf_sha256: null,
    notes: '',
    net_total: 3102500,
    net_total_eur: '310.25',
    tax_total: 0,
    tax_total_eur: '0.00',
    gross_total: 3102500,
    gross_total_eur: '310.25',
    buyer_name: buyer.name,
    paid_sum: 0,
    paid_sum_eur: '0.00',
    remaining: 3102500,
    remaining_eur: '310.25',
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    totals_complete: true,
    document_ids: [],
    attachments: [],
    payments: [],
    reminders: [],
    items: [
      {
        id: ITEM_ID,
        position: 1,
        article_id: null,
        name: 'App-Verkäufe Google Play November 2026',
        description: 'Vermittelte App-Verkäufe November 2026',
        quantity: '1',
        unit: 'Stk',
        net_price: 3102500,
        net_price_eur: '310.25',
        tax_rate: '0',
        service_period_start: '2026-11-01',
        service_period_end: '2026-11-30',
        tax_exemption_reason: reason,
        line_net: 3102500,
        line_net_eur: '310.25',
        line_tax: 0,
        line_tax_eur: '0.00',
        line_gross: 3102500,
        line_gross_eur: '310.25',
      },
    ],
    ...overrides,
  };
}

const codes = (issues: { path: string }[]) => issues.map((i) => i.path);

describe('EU-Reverse-Charge-Rechnung: Pflichtangaben', () => {
  it('akzeptiert die Google-Rechnung mit beiden USt-IdNrn. und 0 %', () => {
    const shape = invoice();
    expect(euReverseChargeIssues(shape, shape.items)).toEqual([]);
    expect(() =>
      assertEditorFinalization(shape, shape.items, 'zugferd'),
    ).not.toThrow();
  });

  it('sperrt fehlende oder unpassende Angaben mit Pfad', () => {
    const shape = invoice({
      seller_snapshot: { ...seller, tax_id: '' },
      buyer_snapshot: { ...buyer, tax_id: 'FR12345678901' },
    });
    expect(codes(euReverseChargeIssues(shape, shape.items))).toEqual([
      'seller_snapshot.tax_id',
      'buyer_snapshot.tax_id',
    ]);
    const domestic = invoice({
      buyer_snapshot: { ...buyer, country: 'DE', tax_id: 'DE999999999' },
    });
    expect(codes(euReverseChargeIssues(domestic, domestic.items))).toContain(
      'buyer_snapshot.country',
    );
    const noVatId = invoice({ buyer_snapshot: { ...buyer, tax_id: '' } });
    expect(codes(euReverseChargeIssues(noVatId, noVatId.items))).toEqual([
      'buyer_snapshot.tax_id',
    ]);
  });

  it('verlangt 0 % und einen Hinweis je Position', () => {
    const shape = invoice({
      document_settings: {
        ...invoice().document_settings,
        tax_exemption_reason: null,
      },
    });
    const items = [
      { ...shape.items[0], tax_rate: '19' },
      { ...shape.items[0], tax_exemption_reason: null },
    ];
    expect(codes(euReverseChargeIssues(shape, items))).toEqual([
      'items.0.tax_rate',
      'items.1.tax_exemption_reason',
    ]);
    expect(() => assertEditorFinalization(shape, items, 'zugferd')).toThrow();
  });

  it('lässt 0 % ohne Reverse Charge weiterhin nicht zu', () => {
    const shape = invoice({
      document_settings: { tax_regime: 'domestic' },
    });
    expect(() => assertEditorFinalization(shape, shape.items, 'pdf')).toThrow();
  });
});

describe('EU-Reverse-Charge-Rechnung: Buchung, Kz 21 und ZM', () => {
  const fields = invoicePostingTaxFields(
    0,
    seller,
    buyer,
    '2026-11-30',
    'reverse_charge_eu',
  );
  const leg = (
    id: string,
    kind: string,
    debit: string,
    credit: string,
    date: string,
  ): UstvaInput => ({
    ...fields,
    tax_context: {
      ...fields.tax_context,
      invoice_service: {
        version: 'ordinary-service-v1',
        item_id: ITEM_ID,
        service_date: '2026-11-30',
      },
    },
    id,
    type: 'entry',
    posting_kind: kind,
    amount: 3102500,
    tax_amount: 0,
    currency: 'EUR',
    booking_date: date,
    tax_date: date,
    reversal_of: null,
    status: 'posted',
    invoice_id: '11111111-1111-4111-8111-111111111111',
    invoice_payment_id:
      kind === 'invoice-payment'
        ? '33333333-3333-4333-8333-333333333333'
        : null,
    invoice_tax_method: 'ist',
    invoice_service_payments: [],
    coa_framework: '04',
    coa_number: debit,
    counter_coa_framework: '04',
    counter_coa_number: credit,
  });
  const revenue = leg(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'invoice-revenue',
    '10000',
    '4336',
    '2026-11-30',
  );
  const payment = leg(
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'invoice-payment',
    '1800',
    '10000',
    '2026-12-15',
  );

  it('bucht den Steuerfall eu-b2b-service ohne deutsche Umsatzsteuer', () => {
    expect(fields).toMatchObject({
      tax_category: 'eu-b2b-service',
      tax_subcase: 'section-18b-no-2',
      tax_rate_status: 'not-applicable',
      tax_rate: null,
      input_tax_deduction: 'not-applicable',
      tax_context: {
        customer_country: 'IE',
        tax_country: 'IE',
        vat_id: GOOGLE_VAT,
        reporting_scheme: 'ustva-zm',
      },
    });
    expect(() =>
      invoicePostingTaxFields(
        19,
        seller,
        buyer,
        '2026-11-30',
        'reverse_charge_eu',
      ),
    ).toThrow();
    // Schreibprüfung vor der Kontenauflösung und gespeicherte Zeilen.
    expect(
      taxCaseIssues(
        { ...revenue, coa_number: undefined, counter_coa_number: undefined },
        'posting',
      ),
    ).toEqual([]);
    expect(taxCaseIssues(revenue, 'ustva')).toEqual([]);
    expect(taxCaseIssues(payment, 'ustva')).toEqual([]);
    expect(
      taxCaseIssues({ ...revenue, counter_coa_number: '4400' }, 'ustva').map(
        (i) => i.code,
      ),
    ).toContain('invalid_eu_b2b_service');
    expect(
      taxCaseIssues(
        { ...revenue, posting_kind: 'invoice-cancellation' },
        'ustva',
      ).map((i) => i.code),
    ).toContain('invalid_eu_b2b_service');
  });

  it.each(['soll', 'ist'] as const)(
    'meldet den Erlös in Kz 21 und der ZM, nie die Zahlung (%s)',
    (method) => {
      const sums = aggregateUstva(
        [
          revenue,
          { ...payment, booking_date: '2026-11-30', tax_date: '2026-11-30' },
        ],
        '2026-11',
        method,
        'tenant-test',
      );
      expect(sums.blocking_issues).toEqual([]);
      expect(sums.kz21_eu_b2b_service_basis).toBe(3102500);
      expect(sums.booking_count).toBe(1);
      const zm = zmReport(sums);
      expect(zm.blocked).toBe(false);
      expect(zm.lines).toEqual([
        expect.objectContaining({
          vat_id: GOOGLE_VAT,
          value: '310',
          kennzeichen_sonstige_leistung: '1',
          source_ids: [revenue.id],
        }),
      ]);
    },
  );
});

describe('EU-Reverse-Charge-Rechnung: ZUGFeRD', () => {
  it('erzeugt CII mit Kategorie AE und beiden USt-IdNrn.', () => {
    const xml = buildZugferdXml(invoice());
    expect(xml).toContain('<ram:CategoryCode>AE</ram:CategoryCode>');
    expect(xml).not.toContain('<ram:CategoryCode>S</ram:CategoryCode>');
    expect(xml).toContain(
      `<ram:ExemptionReason>${REVERSE_CHARGE_STATEMENT}</ram:ExemptionReason>`,
    );
    expect(xml).toContain(
      '<ram:ExemptionReasonCode>VATEX-EU-AE</ram:ExemptionReasonCode>',
    );
    expect(xml).toMatch(
      new RegExp(
        `<ram:BuyerTradeParty>[\\s\\S]*<ram:ID schemeID="VA">${GOOGLE_VAT}</ram:ID>[\\s\\S]*</ram:BuyerTradeParty>`,
      ),
    );
    expect(xml).toContain('<ram:ID schemeID="VA">DE123456789</ram:ID>');
    expect(xml).toContain('<ram:CountryID>IE</ram:CountryID>');
  });

  it('bleibt ohne Reverse Charge auf Inlandsrechnungen beschränkt', () => {
    expect(() =>
      buildZugferdXml(
        invoice({
          document_settings: {
            tax_regime: 'domestic',
            service_timing: { mode: 'month', month: '2026-11' },
          },
          items: [{ ...invoice().items[0], tax_rate: '19' }],
        }),
      ),
    ).toThrow();
  });
});
