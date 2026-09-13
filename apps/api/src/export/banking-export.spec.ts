import {
  BANK_EXPORT_COLUMNS,
  BANK_RESTORE_DEPENDENCIES,
  bankRestoreRow,
  isExportColumn,
  projectBankAudit,
} from './banking-export';
import {
  BACKUP_TABLE_ORDER,
  buildInsertStatement,
  topoSortTables,
} from './export-backup';

describe('banking export projections', () => {
  it('allowlists all five tables and preserves financial/dedupe keys', () => {
    expect(Object.keys(BANK_EXPORT_COLUMNS)).toHaveLength(5);
    for (const table of Object.keys(BANK_EXPORT_COLUMNS))
      expect(BACKUP_TABLE_ORDER).toContain(table);
    expect(BANK_EXPORT_COLUMNS.bank_transactions).toEqual(
      expect.arrayContaining([
        'source_id',
        'source_entry_key',
        'identity_key',
        'fingerprint',
        'amount_decimal',
        'booking_id',
        'account_identity',
      ]),
    );
    for (const table of Object.keys(BANK_EXPORT_COLUMNS))
      for (const key of [
        'user_id',
        'banking_info',
        'selected_tan_media_name',
        'selected_tan_method_id',
        'pin',
        'tan',
        'config',
        'client',
        'future_secret',
      ])
        expect(isExportColumn(table, key)).toBe(false);
  });
  it('disconnects only restored access without mutating source history', () => {
    const input = {
      id: 'original-id',
      status: 'connected',
      user_id: 'login-secret',
      banking_info: { secret: 'parameter-secret' },
      selected_tan_media_name: 'device-secret',
      config: 'future-secret',
      last_sync_at: '2026-09-01T01:02:03.123456Z',
    };
    const restored = bankRestoreRow('bank_connections', input);
    expect(restored).toMatchObject({
      id: input.id,
      status: 'disconnected',
      user_id: null,
      banking_info: null,
      selected_tan_method_id: null,
      selected_tan_media_name: null,
      last_sync_at: input.last_sync_at,
    });
    expect(buildInsertStatement('bank_connections', [restored])).not.toMatch(
      /login-secret|parameter-secret|device-secret|future-secret/,
    );
    expect(input.status).toBe('connected');
    expect(
      bankRestoreRow('bank_account_links', { id: 'link', active: true }),
    ).toMatchObject({ id: 'link', active: false });
  });
  it('orders bank originals/relations and bookings before their dependents', () => {
    const order = topoSortTables(
      BACKUP_TABLE_ORDER,
      new Map(Object.entries(BANK_RESTORE_DEPENDENCIES)),
    );
    for (const [child, parents] of Object.entries(BANK_RESTORE_DEPENDENCIES))
      for (const parent of parents)
        expect(order.indexOf(parent)).toBeLessThan(order.indexOf(child));
  });
  it('retains audit identity and amounts but omits nested access snapshots', () => {
    const row = {
      id: 'audit-id',
      entity: 'bank_connection',
      action: 'banking.connection.update',
      before: null,
      after: JSON.stringify({
        id: 'connection',
        amount_decimal: '1.0000001',
        config: { pin: 'secret-config' },
        nested: [
          {
            banking_info: { anything: 'bank-parameters' },
            user_id: 'secret-login',
            challenge: 'secret-challenge',
            selected_tan_method_id: 999,
            fingerprint: 'stable',
          },
        ],
      }),
    };
    const projected = projectBankAudit(row);
    expect(projected.id).toBe(row.id);
    expect(JSON.parse(projected.after as string)).toEqual({
      id: 'connection',
      amount_decimal: '1.0000001',
      nested: [{ fingerprint: 'stable' }],
    });
    expect(row.after).toContain('secret-login');
    const other = { entity: 'invoice', after: '{"number":"original"}' };
    expect(projectBankAudit(other)).toBe(other);
  });
});
