import { aggregateUstva, type UstvaInput } from '../common/tax';
import { TAX_CASES, taxCaseIssues } from '../common/tax-cases';
import { buildUstvaElsterXml } from './elster-xml';
import { ustvaOfficialForm2026 } from './official-form-2026';
import { zmCsv, zmReport } from './zm';

/**
 * EU-B2B-Dienstleistung (§ 3a Abs. 2 UStG, Steuerfall eu-b2b-service):
 * UStVA Kz 21 und Zusammenfassende Meldung aus derselben Berechnung.
 * Rein rechnerisch, ohne Datenbank.
 */
const TENANT = 'tenant-test';
const GOOGLE_VAT = 'IE6388047V';

function service(
  id: string,
  amount: number,
  overrides: Partial<UstvaInput> = {},
): UstvaInput {
  return {
    id,
    type: 'entry',
    posting_kind: 'manual',
    amount,
    tax_amount: 0,
    currency: 'EUR',
    booking_date: '2026-11-03',
    tax_date: null,
    reversal_of: null,
    status: 'posted',
    tax_category: 'eu-b2b-service',
    tax_subcase: 'section-18b-no-2',
    tax_rate_status: 'not-applicable',
    tax_rate: null,
    input_tax_deduction: 'not-applicable',
    input_tax_deduction_percent: null,
    input_tax_deduction_basis: null,
    input_tax_deduction_reason: null,
    tax_context: {
      legal_basis: '§ 3a Abs. 2 UStG, § 3 Abs. 11 UStG',
      tax_country: 'IE',
      customer_country: 'IE',
      reporting_scheme: 'ustva',
      vat_id: GOOGLE_VAT,
    },
    tax_model_version: 'datev-v1',
    tax_rule_version: 'datev-v1-2026.1',
    coa_framework: '04',
    coa_number: '1800',
    counter_coa_framework: '04',
    counter_coa_number: '4336',
    ...overrides,
  };
}

const kz = (form: ReturnType<typeof ustvaOfficialForm2026>, code: string) =>
  form?.fields.find((field) => field.kz === code);

describe('EU-B2B-Dienstleistung in UStVA Kz 21', () => {
  it('meldet eine Buchung auf 4336 mit irischer USt-IdNr. in Q4/2026 in Kz 21', () => {
    // 310,25 EUR Google-Play-Auszahlung, SCALE=4.
    const sums = aggregateUstva(
      [service('11111111-1111-4111-8111-111111111111', 3102500)],
      '2026-Q4',
      'soll',
      TENANT,
    );
    expect(sums.blocking_issues).toEqual([]);
    expect(sums.kz21_eu_b2b_service_basis).toBe(3102500);
    expect(sums.locked_totals.kz21_eu_b2b_service_basis).toBe(3102500);
    expect(sums.kz83_balance).toBe(0);
    expect(sums.mapping_version).toContain('+eu-b2b-kz21-v1');

    const form = ustvaOfficialForm2026(sums);
    expect(form?.blocked).toBe(false);
    expect(kz(form, '21')).toMatchObject({
      line: 35,
      kind: 'basis',
      value: '310',
      minor: 3100000,
      journal_minor: 3102500,
    });
    expect(form?.not_modelled).not.toContain('21');
    expect(kz(form, '83')?.value).toBe('0.00');

    const xml = buildUstvaElsterXml({
      form: form!,
      company: {
        name: 'Beispiel UG',
        street: 'Teststraße 1',
        zip: '01067',
        city: 'Dresden',
        phone: '',
        email: '',
        tax_number: '201/123/45678',
      },
      taxNumber13: '3201012345678',
      created: '20261208',
      corrected: false,
    });
    expect(xml).toContain('<Zeitraum>44</Zeitraum>');
    expect(xml).toContain('<Kz21>310</Kz21>');
  });

  it('sperrt eine Buchung ohne USt-IdNr. statt sie zu melden', () => {
    const { vat_id: _omitted, ...legacy } = service('x', 1).tax_context;
    void _omitted;
    const sums = aggregateUstva(
      [
        service('22222222-2222-4222-8222-222222222222', 45600, {
          tax_context: legacy,
        }),
      ],
      '2026-Q4',
      'soll',
      TENANT,
    );
    expect(sums.kz21_eu_b2b_service_basis).toBe(0);
    expect(sums.blocking_issues.map((issue) => issue.reason)).toEqual([
      'tax_context_required',
    ]);
    expect(ustvaOfficialForm2026(sums)?.blocked).toBe(true);
    expect(zmReport(sums)).toMatchObject({ blocked: true, lines: [] });
  });

  it('prüft Konto, Land, USt-IdNr. und Rechtsgrundlage', () => {
    const codes = (overrides: Partial<UstvaInput>) =>
      taxCaseIssues(service('c', 10000, overrides), 'posting').map(
        (issue) => issue.code,
      );
    expect(codes({})).toEqual([]);
    expect(codes({ counter_coa_number: '4400' })).toContain(
      'invalid_eu_b2b_service',
    );
    expect(codes({ coa_number: '4336', counter_coa_number: '1800' })).toContain(
      'invalid_eu_b2b_service',
    );
    expect(
      codes({
        tax_context: {
          ...service('c', 1).tax_context,
          vat_id: 'FR12345678901',
        },
      }),
    ).toContain('eu_b2b_service_vat_id_country_mismatch');
    expect(
      codes({
        tax_context: {
          ...service('c', 1).tax_context,
          customer_country: 'DE',
          tax_country: 'DE',
          vat_id: 'DE123456789',
        },
      }),
    ).toContain('eu_b2b_service_customer_country_invalid');
    expect(
      codes({
        tax_context: {
          ...service('c', 1).tax_context,
          legal_basis: '§ 13b UStG',
        },
      }),
    ).toContain('eu_b2b_service_legal_basis_mismatch');
    expect(codes({ amount: -10000 })).toContain(
      'eu_b2b_service_reversal_reference_required',
    );
    expect(
      codes({
        amount: -10000,
        reversal_of: 'aaaaaaaa-0000-4000-8000-000000000000',
      }),
    ).toEqual([]);
    // Griechenland meldet mit EL, nicht GR.
    expect(
      codes({
        tax_context: {
          ...service('c', 1).tax_context,
          customer_country: 'GR',
          tax_country: 'GR',
          vat_id: 'EL123456789',
        },
      }),
    ).toEqual([]);
  });

  it('liest archivierte Snapshots ohne Kz-21-Feld mit ihrem damaligen Stand', () => {
    const sums = aggregateUstva([], '2026-Q4', 'soll', TENANT);
    const legacy: Record<string, unknown> = { ...sums };
    delete legacy.kz21_eu_b2b_service_basis;
    const form = ustvaOfficialForm2026(legacy);
    expect(form).not.toBeNull();
    expect(form?.not_modelled).toContain('21');
    expect(kz(form, '21')).toBeUndefined();
    expect(ustvaOfficialForm2026(sums)?.not_modelled).not.toContain('21');
  });

  it('zeigt den Fall mit Pflichtfeldern und Freigaben im Katalog', () => {
    const entry = TAX_CASES.find((item) => item.id === 'eu-b2b-service');
    expect(entry).toMatchObject({
      support: { capture: true, posting: true, ustva: true, datev: false },
      blocking_reason: null,
      reporting: { ustva: ['21'], zm: 'S' },
      context_defaults: {
        legal_basis: '§ 3a Abs. 2 UStG',
        reporting_scheme: 'ustva-zm',
      },
    });
    expect(entry?.required_fields).toEqual(
      expect.arrayContaining([
        'tax_context.legal_basis',
        'tax_context.customer_country',
        'tax_context.tax_country',
        'tax_context.vat_id',
        'tax_context.reporting_scheme',
      ]),
    );
    expect(entry?.field_hints?.['tax_context.vat_id']).toContain(
      'Leistungsempfänger',
    );
  });
});

describe('Zusammenfassende Meldung', () => {
  const rows = [
    service('33333333-3333-4333-8333-333333333333', 45600, {
      booking_date: '2026-10-31',
    }),
    service('44444444-4444-4444-8444-444444444444', 3102500),
    service('55555555-5555-4555-8555-555555555555', 1000000, {
      tax_context: {
        legal_basis: '§ 3a Abs. 2 UStG',
        tax_country: 'NL',
        customer_country: 'NL',
        reporting_scheme: 'ustva-zm',
        vat_id: 'NL123456789B01',
      },
    }),
  ];

  it('summiert Q4/2026 je USt-IdNr. mit Art S und Kennzeichen 1', () => {
    const sums = aggregateUstva(rows, '2026-Q4', 'soll', TENANT);
    const zm = zmReport(sums);
    expect(zm).toMatchObject({
      report: 'zm',
      period: '2026-Q4',
      blocked: false,
      contains_drafts: false,
      ustva_kz21_journal_minor: 4148100,
      total: { journal_minor: 4148100, minor: 4140000, value: '414' },
    });
    expect(zm.lines).toEqual([
      expect.objectContaining({
        country_code: 'IE',
        vat_id: GOOGLE_VAT,
        value: '314',
        journal_minor: 3148100,
        art_der_leistung: 'S',
        kennzeichen_sonstige_leistung: '1',
        source_ids: [
          '33333333-3333-4333-8333-333333333333',
          '44444444-4444-4444-8444-444444444444',
        ],
      }),
      expect.objectContaining({
        country_code: 'NL',
        vat_id: 'NL123456789B01',
        value: '100',
        art_der_leistung: 'S',
        kennzeichen_sonstige_leistung: '1',
      }),
    ]);
    expect(zmCsv(zm)).toBe(
      [
        '#v3.0',
        '#ve3.2.1',
        'Umsatzsteuer-Identifikationsnummer (USt-IdNr.),Summe (Euro),Art der Leistung',
        'IE6388047V,314,S',
        'NL123456789B01,100,S',
        '',
      ].join('\r\n'),
    );
  });

  it('weist Entwürfe aus und übernimmt Blocker der UStVA', () => {
    const drafts = aggregateUstva(
      rows.map((row) => ({ ...row, status: 'draft' })),
      '2026-11',
      'soll',
      TENANT,
    );
    const zm = zmReport(drafts);
    expect(zm.contains_drafts).toBe(true);
    expect(zm.draft_ids).toHaveLength(3);

    const unclear = aggregateUstva(
      [
        ...rows,
        service('66666666-6666-4666-8666-666666666666', 5000, {
          tax_category: null,
          tax_subcase: null,
        }),
      ],
      '2026-Q4',
      'soll',
      TENANT,
    );
    expect(zmReport(unclear)).toMatchObject({
      blocked: true,
      blocking_reasons: expect.arrayContaining(['tax_case_unknown']),
    });
  });
});
