import { parseCamt, parseCamtBatch, parseMt940, decimal } from './statements';
import type { FintsAccount, FintsSource } from './types';
import { loadLibraryTesting } from './fixtures.testing';

export const account: FintsAccount = {
  account_key: 'account-one',
  account_number: '12345678',
  sub_account: '',
  iban: 'DE89370400440532013000',
  bic: 'TESTDEFFXXX',
  name: 'Giro',
  holder: 'Fixture',
  currency: 'EUR',
  can_sync: true,
  can_balance: true,
};
export function camt(entries = '', iban = account.iban): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.052.001.08"><BkToCstmrAcctRpt><Rpt><Id>fixture</Id><Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>EUR</Ccy></Acct>${entries}</Rpt></BkToCstmrAcctRpt></Document>`;
}
export function entry(
  amount = '0.1000500001',
  detail = '',
  sign = 'DBIT',
  status = 'BOOK',
): string {
  return `<Ntry><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>${sign}</CdtDbtInd><Sts><Cd>${status}</Cd></Sts><BookgDt><Dt>2026-09-01</Dt></BookgDt><ValDt><Dt>2026-09-02</Dt></ValDt><AcctSvcrRef>REF-1</AcctSvcrRef>${detail}</Ntry>`;
}
function source(bytes: string, format: 'camt' | 'mt940'): FintsSource {
  return {
    account_key: account.account_key,
    source_key: 'source',
    bytes: Buffer.from(bytes, format === 'camt' ? 'utf8' : 'latin1'),
    format,
  };
}
export function mt940(
  tx = ':61:2609010902D0,10005NTRFNONREF//REF\r\n:86:105?20SVWZ+Miete?32Firma Müller\r\n',
): string {
  return `:20:FIXTURE\r\n:25:${account.iban}\r\n:28C:1/1\r\n:60F:C260901EUR10,00\r\n${tx}:62F:C260902EUR9,89995\r\n`;
}
// Offline MT940 pages only. These fixtures do not contact a bank.
function mt940Page(
  sequence: string,
  opening: string,
  closing: string,
  tx = '',
): string {
  return `:20:OFFLINE-FIXTURE\r\n:25:${account.iban}\r\n:28C:${sequence}\r\n:${opening}\r\n${tx}:${closing}\r\n`;
}
function mt940Pages(): string[] {
  return [
    mt940Page(
      '1/1',
      '60F:C251231EUR10,00',
      '62M:C260101EUR11,00',
      ':61:2601011231C1,00NTRFNONREF//PAGE1\r\n',
    ),
    mt940Page(
      '1/2',
      '60M:C260101EUR11,0',
      '62M:C260101EUR10,25',
      ':61:2512310101D0,75NTRFNONREF//PAGE2\r\n',
    ),
    mt940Page(
      '1/3',
      '60M:C260101EUR10,250',
      '62F:C260101EUR12,25',
      ':61:260101C2,00NTRFNONREF//PAGE3\r\n',
    ),
  ];
}
describe('exact financial payloads', () => {
  it('requires every CAMT document page exactly once through LastPgInd', () => {
    const page = (number: number, last: boolean) =>
      source(
        camt(entry()).replace(
          '<Id>fixture</Id>',
          `<Id>fixture</Id><RptPgntn><PgNb>${number}</PgNb><LastPgInd>${last}</LastPgInd></RptPgntn>`,
        ),
        'camt',
      );
    expect(
      parseCamtBatch([page(1, false), page(2, true)], account),
    ).toHaveLength(2);
    for (const pages of [
      [page(1, false)],
      [page(2, true)],
      [page(1, false), page(3, true)],
      [page(1, false), page(1, true)],
    ]) {
      expect(() => parseCamtBatch(pages, account)).toThrow();
    }
  });
  it('loads the installed public package through the test-only CJS bridge', () => {
    expect(loadLibraryTesting().FinTSClient).toBeDefined();
  });
  it('preserves CAMT decimals, debit sign, dates and UTF-8 text', () => {
    const rows = parseCamt(
      source(
        camt(
          entry(
            '9007199254740991.1000500001',
            '<NtryDtls><TxDtls><RmtInf><Ustrd>M&#252;ller &amp; S&#xF6;hne</Ustrd></RmtInf></TxDtls></NtryDtls>',
          ),
        ),
        'camt',
      ),
      account,
    );
    expect(rows[0]).toMatchObject({
      amount_eur: '-9007199254740991.1000500001',
      booking_date: '2026-09-01',
      value_date: '2026-09-02',
      purpose: 'Müller & Söhne',
      booked: true,
    });
  });
  it('accepts an explicitly empty CAMT report', () => {
    expect(parseCamt(source(camt(), 'camt'), account)).toEqual([]);
  });
  it.each([
    '<Document><broken>',
    '<Document/>',
    '<Document><BkToCstmrAcctRpt/></Document>',
    '<not-camt/>',
    '<!DOCTYPE x [<!ENTITY e "secret">]><Document/>',
  ])('rejects malformed/unrecognized/DTD payload %s', (xml) => {
    expect(() => parseCamt(source(xml, 'camt'), account)).toThrow(
      expect.objectContaining({ code: 'fints_parse_error' }),
    );
  });
  it('rejects a different account', () => {
    expect(() =>
      parseCamt(source(camt('', 'DE11111111111111111111'), 'camt'), account),
    ).toThrow();
  });
  it('retains pending state without treating it as booked', () => {
    expect(
      parseCamt(
        source(camt(entry('1.20', '', 'CRDT', 'PDNG')), 'camt'),
        account,
      )[0].booked,
    ).toBe(false);
    // Without a booking date the booked movement beside it still counts.
    const announced = entry('1.20', '', 'CRDT', 'PDNG').replace(
      /<BookgDt>.*?<\/BookgDt>/,
      '',
    );
    expect(
      parseCamt(source(camt(entry() + announced), 'camt'), account).map(
        (row) => [row.booked, row.booking_date],
      ),
    ).toEqual([
      [true, '2026-09-01'],
      [false, '2026-09-02'],
    ]);
  });
  it('keeps aggregate movement once, also with a fee on top of the details', () => {
    const details =
      '<NtryDtls>' +
      ['0.1', '0.2']
        .map(
          (a, i) =>
            `<TxDtls><AmtDtls><TxAmt><Amt Ccy="EUR">${a}</Amt></TxAmt></AmtDtls><RmtInf><Ustrd>Item ${i}</Ustrd></RmtInf></TxDtls>`,
        )
        .join('') +
      '</NtryDtls>';
    const rows = parseCamt(
      source(camt(entry('0.3', details)), 'camt'),
      account,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].amount_eur).toBe('-0.3');
    expect(rows[0].purpose).toBe('Item 0\nItem 1');
    expect(
      parseCamt(source(camt(entry('0.4', details)), 'camt'), account).map(
        (row) => row.amount_eur,
      ),
    ).toEqual(['-0.4']);
  });
  it('preserves identical multiple entries, rather than deduplicating', () => {
    expect(
      parseCamt(source(camt(entry() + entry()), 'camt'), account),
    ).toHaveLength(2);
  });
  it.each(['1e3', '-1.2', 'NaN', '1.00000000001'])(
    'rejects ambiguous decimal %s',
    (value) => {
      expect(() => decimal(value)).toThrow();
    },
  );
  it('reads exact MT940 values and structured counterparties', () => {
    const rows = parseMt940(source(mt940(), 'mt940'), account);
    expect(rows[0]).toMatchObject({
      amount_eur: '-0.10005',
      counterparty_name: 'Firma Müller',
      booking_date: '2026-09-02',
      value_date: '2026-09-01',
      bank_reference: 'REF',
    });
  });
  it.each([
    ['C', '1.20'],
    ['D', '-1.20'],
    ['RC', '-1.20'],
    ['RD', '1.20'],
  ])('handles MT940 %s sign', (sign, amount) => {
    expect(
      parseMt940(
        source(mt940(`:61:260901${sign}1,20NTRFNONREF\r\n`), 'mt940'),
        account,
      )[0].amount_eur,
    ).toBe(amount);
  });
  it('handles complete MT940 page chains and both year crossovers', () => {
    const rows = parseMt940(source(mt940Pages().join(''), 'mt940'), account);
    expect(rows).toMatchObject([
      {
        source_index: 0,
        amount_eur: '1.00',
        booking_date: '2025-12-31',
        value_date: '2026-01-01',
        bank_reference: 'PAGE1',
      },
      {
        source_index: 1,
        amount_eur: '-0.75',
        booking_date: '2026-01-01',
        value_date: '2025-12-31',
        bank_reference: 'PAGE2',
      },
      { source_index: 2, amount_eur: '2.00', bank_reference: 'PAGE3' },
    ]);
  });
  it('supports multiple complete MT940 statements with independent page chains', () => {
    const raw =
      mt940Pages().join('') +
      mt940Page(
        '2/1',
        '60F:C260101EUR12,25',
        '62F:C260102EUR13,25',
        ':61:260102C1,00NTRFNONREF//NEXT\r\n',
      ) +
      mt940Page('3', '60F:C260102EUR13,25', '62F:C260103EUR13,25');
    const rows = parseMt940(source(raw, 'mt940'), account);
    expect(rows).toHaveLength(4);
    expect(rows.map((row) => row.source_index)).toEqual([0, 1, 2, 3]);
    expect(rows[3]).toMatchObject({
      amount_eur: '1.00',
      bank_reference: 'NEXT',
    });
  });
  it('allows MT940 statement numbers to restart after a completed year', () => {
    const raw =
      mt940Page('365/1', '60F:C251230EUR10,00', '62F:C251231EUR10,00') +
      mt940Page('1/1', '60F:C251231EUR10,00', '62F:C260101EUR10,00');
    expect(parseMt940(source(raw, 'mt940'), account)).toEqual([]);
  });
  it('accepts empty complete MT940 chains with exact signed balance continuity', () => {
    for (const [closing, opening] of [
      [
        'D260101EUR9007199254740991,1000000001',
        'D260101EUR9007199254740991,1000000001',
      ],
      ['C260101EUR0,00', 'D260101EUR0,0'],
    ]) {
      const raw =
        mt940Page('00001/00001', `60F:${closing}`, `62M:${closing}`) +
        mt940Page('1/2', `60M:${opening}`, `62F:${opening}`);
      expect(parseMt940(source(raw, 'mt940'), account)).toEqual([]);
    }
  });
  it.each(['60F', '60M'])(
    'rejects standalone MT940 %s ending in 62M',
    (opening) => {
      const raw = mt940()
        .replace(':60F:', `:${opening}:`)
        .replace(':62F:', ':62M:');
      expect(() => parseMt940(source(raw, 'mt940'), account)).toThrow(
        expect.objectContaining({ code: 'fints_parse_error' }),
      );
    },
  );
  it('rejects MT940 page 1/1 followed by 1/3 even with matching balances', () => {
    const [first, second] = mt940Pages();
    const raw =
      first + second.replace(':28C:1/2', ':28C:1/3').replace(':62M:', ':62F:');
    expect(() => parseMt940(source(raw, 'mt940'), account)).toThrow(
      expect.objectContaining({ code: 'fints_parse_error' }),
    );
  });
  it('rejects missing, repeated, reordered or changed MT940 statement pages', () => {
    const [first, second, third] = mt940Pages();
    for (const raw of [
      first + second,
      second + third,
      first + first + second + third,
      first + third + second,
      first + second.replace(':28C:1/2', ':28C:2/2') + third,
      first + second + third.replace(':28C:1/3', ':28C:1/2'),
      first + second + third + third,
    ]) {
      expect(() => parseMt940(source(raw, 'mt940'), account)).toThrow(
        expect.objectContaining({ code: 'fints_parse_error' }),
      );
    }
  });
  it('requires 60F to start, 60M to continue and 62F to finish each statement', () => {
    const [first, second, third] = mt940Pages();
    for (const raw of [
      mt940().replace(':60F:', ':60M:'),
      first.replace(':60F:', ':60M:') + second + third,
      first + second.replace(':60M:', ':60F:') + third,
      first + second + third.replace(':60M:', ':60F:'),
      first.replace(':62M:', ':62F:') + second + third,
      first + mt940().replace(':28C:1/1', ':28C:2/1'),
      mt940() + first,
      mt940Page('1/1', '60F:C260101EUR0,00', '62M:C260101EUR0,00'),
    ]) {
      expect(() => parseMt940(source(raw, 'mt940'), account)).toThrow(
        expect.objectContaining({ code: 'fints_parse_error' }),
      );
    }
  });
  it('requires exact intermediate balance amount, sign, date and currency continuity', () => {
    const [first, second, third] = mt940Pages();
    for (const raw of [
      first +
        second.replace('60M:C260101EUR11,0', '60M:C260101EUR11,1') +
        third,
      first + second.replace('60M:C', '60M:D') + third,
      first + second.replace('60M:C260101', '60M:C260102') + third,
      first + (second + third).replaceAll('EUR', 'USD'),
      first.replace(
        '62M:C260101EUR11,00',
        '62M:C260101EUR9007199254740991,1000000001',
      ) +
        second.replace(
          '60M:C260101EUR11,0',
          '60M:C260101EUR9007199254740991,1000000002',
        ) +
        third,
      first +
        second +
        third.replace('60M:C260101EUR10,250', '60M:C260101EUR10,251'),
    ]) {
      expect(() => parseMt940(source(raw, 'mt940'), account)).toThrow(
        expect.objectContaining({ code: 'fints_parse_error' }),
      );
    }
  });
  it('requires valid, unique MT940 statement/page metadata before opening', () => {
    const raw = mt940();
    for (const malformed of [
      ...[
        '',
        'x',
        '1/0',
        '1/2',
        '1/-1',
        '1/',
        '1/1/1',
        '1/100000',
        '100000/1',
      ].map((sequence) => raw.replace(':28C:1/1', `:28C:${sequence}`)),
      raw.replace(':28C:1/1\r\n', ''),
      raw.replace(':28C:1/1\r\n', ':28C:1/1\r\n:28C:1/1\r\n'),
      raw.replace(':28C:1/1\r\n', ':28C:1/1\r\n:28:1/1\r\n'),
      raw.replace(
        ':28C:1/1\r\n:60F:C260901EUR10,00',
        ':60F:C260901EUR10,00\r\n:28C:1/1',
      ),
      raw.replace(
        `:25:${account.iban}\r\n`,
        `:25:${account.iban}\r\n:25:${account.iban}\r\n`,
      ),
      mt940Pages().join('').replace(':28C:1/1', ':28C:1'),
    ]) {
      expect(() => parseMt940(source(malformed, 'mt940'), account)).toThrow(
        expect.objectContaining({ code: 'fints_parse_error' }),
      );
    }
  });
  it('retains validated legacy MT940 tag 28 for complete single-page statements', () => {
    const raw = mt940().replace(':28C:1/1', ':28:1');
    expect(parseMt940(source(raw, 'mt940'), account)).toHaveLength(1);
  });
  it.each([
    'garbage',
    ':20:X\r\n',
    mt940().replace(':62F:', ':99:'),
    mt940().replace('2609010902', '2602300902'),
  ])('fails closed on malformed or incomplete MT940', (raw) => {
    expect(() => parseMt940(source(raw, 'mt940'), account)).toThrow();
  });
});
