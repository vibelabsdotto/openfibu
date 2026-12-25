import { XMLValidator } from 'fast-xml-parser';
import { ebilanzStatus } from '../../legal-forms/ebilanz-status';
import { LEGAL_FORMS } from '../../legal-forms/catalogue';
import { toMinor } from '../../money';
import { validEconomicId, validPersonalTaxId, validTaxNumber } from './check';
import { senderLine, wrapForElster } from './envelope';
import { buildEBilanz, ebilanzXml, previewEBilanz } from './index';
import { taxonomy, taxonomyFor } from './official';
import type { EBilanzReport, TaxonomyVersion } from './report';
import { SAMPLES } from './samples.testing';

const VERSIONS: TaxonomyVersion[] = ['6.9', '6.10'];
const codes = (report: EBilanzReport) =>
  buildEBilanz(report).issues.map((i) => i.code);
/** Whole cents. */
const cents = (euro: number) => Math.round(euro * 100);

describe('E-Bilanz of invented companies', () => {
  it.each(VERSIONS.flatMap((v) => Object.keys(SAMPLES).map((n) => [v, n])))(
    'taxonomy %s: %s passes every own check',
    (version, name) => {
      const result = buildEBilanz(SAMPLES[name](version as TaxonomyVersion));
      expect(result.issues).toEqual([]);
      expect(XMLValidator.validate(ebilanzXml(result))).toBe(true);
    },
  );

  it('adds up along the official rules', () => {
    const { values } = buildEBilanz(SAMPLES.gmbh('6.10')).computed;
    expect(values.get('bs.ass')).toBe(cents(78_000));
    expect(values.get('bs.eqLiab')).toBe(cents(78_000));
    expect(values.get('is.netIncome')).toBe(cents(28_000));
    expect(values.get('bs.eqLiab.equity')).toBe(cents(56_000));
    expect(values.get('BVV.profitLoss')).toBe(cents(28_000));
  });

  it('develops the capital of every partner', () => {
    const { computed } = buildEBilanz(SAMPLES.kg('6.10'));
    // The second partner stays positive, the third one is in the red.
    expect(
      computed.values.get('bs.eqLiab.equity.subscribed.limitedLiablePartners'),
    ).toBe(cents(75_400));
    expect(computed.values.get('bs.ass.deficitNotCoveredByCapital')).toBe(
      cents(9_400),
    );
    expect(computed.values.get('fplgm.net')).toBe(cents(40_000));
    expect(
      previewEBilanz(buildEBilanz(SAMPLES.kg('6.10'))).capital.map((c) => [
        c.owner,
        c.end,
      ]),
    ).toEqual([
      ['Beispiel Verwaltungs GmbH', 0],
      ['Alex Muster', toMinor(75_400)],
      ['Sascha Probe', toMinor(-9_400)],
    ]);
  });

  it('carries a deviation through result and equity', () => {
    const { computed } = buildEBilanz(SAMPLES['gmbh-handelsbilanz']('6.10'));
    const at = (id: string) => computed.transfers.find((t) => t.id === id);
    // 1,000 less provision and 1,000 more car this year, 1,000 from before.
    expect(at('is.netIncome')).toEqual({
      id: 'is.netIncome',
      current: cents(2_000),
      earlier: 0,
    });
    expect(at('bs.eqLiab.equity')).toEqual({
      id: 'bs.eqLiab.equity',
      current: cents(2_000),
      earlier: cents(1_000),
    });
    expect(computed.values.get('BVV.profitLoss')).toBe(cents(30_000));
  });
});

describe('checks before sending', () => {
  const change = (
    name: string,
    fn: (r: EBilanzReport) => void,
    version: TaxonomyVersion = '6.10',
  ) => {
    const report = SAMPLES[name](version);
    fn(report);
    return codes(report);
  };

  it('finds what does not add up', () => {
    expect(
      change('gmbh', (r) => (r.positions[0].amount += toMinor(1))),
    ).toEqual(expect.arrayContaining(['balance', 'asset_schedule']));
    expect(change('gmbh', (r) => (r.equity!.opening = toMinor(1)))).toEqual([
      'equity_comparison',
    ]);
    expect(
      change('kg', (r) => (r.capital.at(-1)!.amount = toMinor(1))),
    ).toContain('result_shares');
    expect(change('gmbh', (r) => (r.positions[0].amount += 50))).toContain(
      'fraction_of_cent',
    );
  });

  it('refuses positions of other forms, totals and closed positions', () => {
    const add = (id: string) => (r: EBilanzReport) =>
      r.positions.push({ id, amount: toMinor(5), accounts: [] });
    expect(
      change(
        'gmbh',
        add('bs.eqLiab.equity.subscribed.privateAccountSP.beginYear'),
      ),
    ).toContain('position_not_allowed');
    expect(change('gmbh', add('bs.ass.gibtEsNicht'))).toContain(
      'position_unknown',
    );
    // A total with an amount of its own and no part below it.
    expect(change('gmbh', add('bs.ass.currAss.inventory'))).toContain(
      'total_without_parts',
    );
  });

  it('checks partners, tax numbers and the fiscal year', () => {
    expect(
      change('kg', (r) => (r.owners[1].group = 'genPartnerPersLiableOHG')),
    ).toContain('partner_group');
    expect(
      change('kg', (r) => (r.owners[2].personal_tax_id = ''), '6.9'),
    ).toContain('partner_tax_id');
    // 6.10 can say that no number was given yet.
    expect(change('kg', (r) => (r.owners[2].personal_tax_id = ''))).toEqual([]);
    expect(change('gmbh', (r) => (r.company.tax_number = ''))).toContain(
      'tax_number_13',
    );
    const year = (y: number) => (r: EBilanzReport) => {
      r.period = { from: `${y}-01-01`, to: `${y}-12-31`, previous: null };
    };
    expect(change('gmbh', year(2025), '6.10')).toContain('taxonomy_year');
    expect(change('gmbh', year(2026), '6.10')).toEqual([]);
    expect(change('gmbh', year(2025), '6.9')).toEqual([]);
    expect(change('gmbh', year(2027), '6.9')).toContain('taxonomy_year');
    expect(change('gmbh', year(2028), '6.10')).toContain('taxonomy_year');
  });

  it('knows the check digits', () => {
    expect(validPersonalTaxId('86095742719')).toBe(true);
    expect(validPersonalTaxId('86095742718')).toBe(false);
    expect(validTaxNumber('5215012345678')).toBe(true);
    expect(validTaxNumber('5215112345678')).toBe(false);
    expect(validEconomicId('DE123456789-00001')).toBe(true);
  });

  it('takes the version of the fiscal year', () => {
    expect(
      ['2024-07-01', '2025-01-01', '2026-07-01', '2027-01-01'].map((d) =>
        taxonomyFor(d),
      ),
    ).toEqual([null, '6.9', '6.9', '6.10']);
    expect(taxonomyFor('2028-01-01', '2028-12-31')).toBeNull();
  });

  it('knows every legal form in both versions', () => {
    for (const form of LEGAL_FORMS) {
      const status = ebilanzStatus(form.key);
      const balance = form.profit_methods.some((m) =>
        m.allowed.includes('balance'),
      );
      expect([form.key, status !== null]).toEqual([form.key, balance]);
      if (!status) continue;
      for (const version of VERSIONS)
        expect(
          taxonomy(version)
            .company.get(
              `genInfo.company.id.legalStatus.legalStatus.${status.legal_status}`,
            )
            ?.forms.has(status.form_group),
        ).toBe(true);
    }
  });
});

describe('text from people', () => {
  const evil = '</de-gcd:x><!ENTITY a "b"> & "Söhne"\u0007\u0000 ]]>';

  it('never becomes markup', () => {
    const report = SAMPLES.kg('6.10');
    report.company.name = evil;
    report.company.business = evil;
    report.owners[1].name = evil;
    report.positions[0].accounts[0].name = evil;
    const xml = wrapForElster({
      report,
      instance: ebilanzXml(buildEBilanz(report)).replace(/^<\?xml.*\?>\n/, ''),
      sender: {
        name: evil,
        street: 'Weg; 1',
        house_no: '1',
        zip_code: '50667',
        city: 'Köln',
        country: 'Deutschland',
        phone: '',
        email: '',
      },
      manufacturer_id: '12345',
      test: true,
    });
    expect(XMLValidator.validate(xml)).toBe(true);
    expect(xml).not.toContain('<!ENTITY');
    expect(xml).not.toContain('\u0007');
    expect(xml).toContain('<Testmerker>700000004</Testmerker>');
    expect(xml).toContain('Weg, 1');
  });

  it('keeps ten parts of the sender within 256 characters', () => {
    const line = senderLine({
      name: 'Ä'.repeat(300),
      street: 'Weg',
      house_no: '1',
      zip_code: '50667',
      city: 'Köln',
      country: 'Deutschland',
      phone: '0221 1',
      email: 'post@example.org',
    });
    expect(line).toHaveLength(256);
    expect(line.split('; ')).toHaveLength(10);
  });
});
