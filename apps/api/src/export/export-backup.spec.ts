import {
  buildInsertStatement,
  topoSortTables,
} from './export-backup';

describe('topoSortTables (P0-09)', () => {
  it('orders parents before children over the FK graph', () => {
    const deps = new Map<string, string[]>([
      ['booking_documents', ['bookings', 'documents']],
      ['bookings', ['chart_of_accounts', 'categories']],
      ['invoice_items', ['invoices']],
      ['invoice_payments', ['invoices']],
      ['invoices', ['contacts']],
      ['contact_addresses', ['contacts']],
      ['chart_of_accounts', []],
      ['categories', []],
      ['contacts', []],
      ['documents', []],
    ]);
    const order = topoSortTables(
      [
        'invoice_payments',
        'booking_documents',
        'bookings',
        'chart_of_accounts',
        'documents',
        'categories',
        'contacts',
        'invoice_items',
        'invoices',
        'contact_addresses',
      ],
      deps,
    );
    const pos = new Map<string, number>(
      order.map((t, i) => [t, i] as [string, number]),
    );
    const at = (t: string): number => pos.get(t) ?? -1;
    expect(at('chart_of_accounts')).toBeLessThan(at('bookings'));
    expect(at('categories')).toBeLessThan(at('bookings'));
    expect(at('bookings')).toBeLessThan(at('booking_documents'));
    expect(at('documents')).toBeLessThan(at('booking_documents'));
    expect(at('contacts')).toBeLessThan(at('invoices'));
    expect(at('invoices')).toBeLessThan(at('invoice_items'));
    expect(at('invoices')).toBeLessThan(at('invoice_payments'));
    expect(at('contacts')).toBeLessThan(at('contact_addresses'));
    // Alle Tabellen bleiben enthalten, keine Duplikate.
    expect(new Set(order).size).toBe(10);
  });

  it('breaks FK cycles deterministically (alphabetical fallback)', () => {
    const deps = new Map<string, string[]>([
      ['a', ['b']],
      ['b', ['a']],
      ['c', []],
    ]);
    const order = topoSortTables(['b', 'a', 'c'], deps);
    expect(order).toHaveLength(3);
    expect(new Set(order)).toEqual(new Set(['a', 'b', 'c']));
  });
});

describe('buildInsertStatement (P0-09)', () => {
  it('renders a single-row INSERT with literal SQL values', () => {
    const out = buildInsertStatement('documents', [
      { id: 'd1', number: '26R001', path: '/data/uploads/x.pdf' },
    ]);
    expect(out).toBe(
      "INSERT INTO documents (id, number, path) VALUES ('d1', '26R001', '/data/uploads/x.pdf');",
    );
  });

  it('escapes single quotes and renders NULL for undefined', () => {
    const out = buildInsertStatement('bookings', [
      { notes: "O'Brien's", tax_date: undefined, amount: 4711 },
    ]);
    expect(out).toBe(
      "INSERT INTO bookings (notes, tax_date, amount) VALUES ('O''Brien''s', NULL, 4711);",
    );
  });

  it('renders multi-row inserts in row order', () => {
    const out = buildInsertStatement('t', [
      { a: 1 },
      { a: 2 },
      { a: 3 },
    ]);
    expect(out).toBe(
      "INSERT INTO t (a) VALUES (1);\nINSERT INTO t (a) VALUES (2);\nINSERT INTO t (a) VALUES (3);",
    );
  });

  it('returns empty string for zero rows', () => {
    expect(buildInsertStatement('x', [])).toBe('');
  });
});