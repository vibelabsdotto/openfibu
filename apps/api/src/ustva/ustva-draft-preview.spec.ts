import {
  aggregateUstva,
  USTVA_MONEY_FIELDS,
  type UstvaInput,
} from '../common/tax';

/**
 * Entwurf-vs.-Lock-Konsistenz der UStVA-Vorschau (Ticket-Nachtrag).
 * Rein rechnerisch, ohne Datenbank: Dieselben Zeilen müssen als Entwurf
 * und als festgeschrieben identische Kennziffern liefern; unvollständige
 * Entwürfe bleiben Blocker und ungezählt.
 */
const TENANT = 'tenant-test';
const PERIOD = '2026-09';

function row(overrides: Partial<UstvaInput> & { id: string }): UstvaInput {
  return {
    type: 'entry',
    posting_kind: 'manual',
    amount: 0,
    tax_amount: 0,
    currency: 'EUR',
    booking_date: '2026-09-10',
    tax_date: null,
    reversal_of: null,
    status: 'draft',
    tax_category: null,
    tax_subcase: null,
    tax_rate_status: 'not-applicable',
    tax_rate: null,
    input_tax_deduction: 'not-applicable',
    input_tax_deduction_percent: null,
    input_tax_deduction_basis: null,
    input_tax_deduction_reason: null,
    tax_context: {},
    tax_model_version: 'datev-v1',
    tax_rule_version: 'datev-v1-2026.1',
    ...overrides,
  };
}

const sale = (status: string): UstvaInput =>
  row({
    id: '11111111-1111-4111-8111-111111111111',
    status,
    tax_category: 'domestic-sale',
    tax_subcase: 'ordinary',
    tax_rate_status: 'known',
    tax_rate: 19,
    amount: 1900000,
    tax_amount: 361000,
    coa_framework: '04',
    coa_number: '1200',
    counter_coa_framework: '04',
    counter_coa_number: '4400',
    tax_components_valid: true,
  });

const rcService = (status: string): UstvaInput =>
  row({
    id: '22222222-2222-4222-8222-222222222222',
    status,
    tax_category: 'rc-incoming-foreign-service',
    tax_subcase: 'other-service',
    tax_rate_status: 'known',
    tax_rate: 19,
    input_tax_deduction: 'deductible',
    tax_context: {
      supplier_country: 'CH',
      legal_basis: '§13b Abs.2 Nr.1',
      tax_country: 'DE',
      reporting_scheme: 'ustva',
    },
    tax_date: '2026-09-10',
    amount: 34400,
    tax_amount: 6536,
    coa_framework: '04',
    coa_number: '6300',
    counter_coa_framework: '04',
    counter_coa_number: '1800',
    tax_case_evidence: { valid: true, documents: [{ id: 'doc-1' }] },
    tax_components_valid: true,
  });

const purchase = (status: string): UstvaInput =>
  row({
    id: '33333333-3333-4333-8333-333333333333',
    status,
    tax_category: 'domestic-purchase',
    tax_subcase: 'ordinary',
    tax_rate_status: 'known',
    tax_rate: 19,
    input_tax_deduction: 'deductible',
    amount: 1000000,
    tax_amount: 190000,
    coa_framework: '04',
    coa_number: '6300',
    counter_coa_framework: '04',
    counter_coa_number: '1800',
    tax_components_valid: true,
  });

describe('UStVA-Vorschau mit Entwürfen', () => {
  it('liefert als Entwurf dieselben Kennziffern wie festgeschrieben', () => {
    const draft = aggregateUstva(
      [sale('draft'), rcService('draft')],
      PERIOD,
      'soll',
      TENANT,
    );
    const posted = aggregateUstva(
      [sale('posted'), rcService('posted')],
      PERIOD,
      'soll',
      TENANT,
    );
    for (const field of USTVA_MONEY_FIELDS)
      expect(posted[field]).toBe(draft[field]);
    expect(posted.booking_count).toBe(draft.booking_count);
    // Kz 81 aus dem Inlandsumsatz, Kz 84/85/67 aus dem RC-Entwurf.
    expect(draft.kz81_basis_19).toBe(1900000);
    expect(draft.kz81_tax_19).toBe(361000);
    expect(draft.kz84_rc_basis).toBe(34400);
    expect(draft.kz85_rc_tax).toBe(6536);
    expect(draft.kz67_input_rc).toBe(6536);
    // Getrennte Anteile: alles Entwurf, nichts festgeschrieben — und umgekehrt.
    expect(draft.draft_booking_count).toBe(2);
    expect(draft.locked_booking_count).toBe(0);
    expect(draft.draft_ids).toEqual([
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ]);
    for (const field of USTVA_MONEY_FIELDS) {
      expect(draft.draft_totals[field]).toBe(draft[field]);
      expect(draft.locked_totals[field]).toBe(0);
      expect(posted.locked_totals[field]).toBe(posted[field]);
      expect(posted.draft_totals[field]).toBe(0);
    }
    expect(posted.blocking_issues).toEqual([]);
    expect(draft.blocking_issues).toEqual([]);
    // Der Status ist Datum: Der Fingerabdruck unterscheidet beide Stände.
    expect(posted.snapshot_hash).not.toBe(draft.snapshot_hash);
  });

  it('addiert Mischung aus festgeschrieben und Entwurf exakt auf', () => {
    const mixed = aggregateUstva(
      [sale('posted'), rcService('draft'), purchase('posted')],
      PERIOD,
      'soll',
      TENANT,
    );
    expect(mixed.booking_count).toBe(3);
    expect(mixed.locked_booking_count).toBe(2);
    expect(mixed.draft_booking_count).toBe(1);
    expect(mixed.draft_ids).toEqual(['22222222-2222-4222-8222-222222222222']);
    for (const field of USTVA_MONEY_FIELDS)
      expect(mixed.locked_totals[field] + mixed.draft_totals[field]).toBe(
        mixed[field],
      );
    expect(mixed.kz66_input_tax).toBe(190000);
    expect(mixed.locked_totals.kz66_input_tax).toBe(190000);
    expect(mixed.draft_totals.kz84_rc_basis).toBe(34400);
    expect(mixed.blocking_issues).toEqual([]);
  });

  it('lässt unvollständige Entwürfe als Blocker außen vor', () => {
    const refundId = '44444444-4444-4444-8444-444444444444';
    const technicalId = '55555555-5555-4555-8555-555555555555';
    const result = aggregateUstva(
      [
        // Korrektur ohne Nachweis: Blocker, keine Werte.
        row({
          id: refundId,
          posting_kind: 'invoice-refund',
          tax_category: 'domestic-sale',
          tax_subcase: 'ordinary',
          tax_rate_status: 'known',
          tax_rate: 19,
          amount: -1900000,
          tax_amount: -361000,
          booking_date: '2026-09-12',
          tax_date: '2026-09-12',
          invoice_id: '66666666-6666-4666-8666-666666666666',
          invoice_refund_id: '77777777-7777-4777-8777-777777777777',
          coa_framework: '04',
          coa_number: '1200',
          counter_coa_framework: '04',
          counter_coa_number: '4400',
          tax_components_valid: true,
        }),
        // Reine Zahlung als Entwurf: weder gezählt noch Blocker.
        row({
          id: technicalId,
          posting_kind: 'payment',
          amount: -50000,
          tax_amount: 0,
          coa_framework: '04',
          coa_number: '1800',
          counter_coa_framework: '04',
          counter_coa_number: '1460',
        }),
        sale('draft'),
      ],
      PERIOD,
      'soll',
      TENANT,
    );
    expect(result.booking_count).toBe(2);
    expect(result.draft_booking_count).toBe(2);
    // Beide Entwürfe sind im Prüfumfang (der geblockte zählt mit),
    // aber nur der vollständige wirkt auf die Kennziffern.
    expect(result.draft_ids).toEqual([
      '11111111-1111-4111-8111-111111111111',
      refundId,
    ]);
    expect(result.draft_ids.length).toBe(result.draft_booking_count);
    expect(
      result.blocking_issues.some(
        (issue) =>
          issue.id === refundId &&
          issue.reason === 'invoice_correction_refund_evidence_invalid',
      ),
    ).toBe(true);
    expect(
      result.blocking_issues.some((issue) => issue.id === technicalId),
    ).toBe(false);
    // Nur der vollständige Entwurf wirkt auf die Kennziffern.
    expect(result.kz81_basis_19).toBe(1900000);
    expect(result.kz81_tax_19).toBe(361000);
  });
});
