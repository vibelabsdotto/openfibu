import type { DatabaseService } from '../database/database.service';
import { openTestSchema } from '../database/pg-schema.testing';
import { UsersService } from '../users/users.service';
import { firstOwnerLink } from './first-owner.cli';

describe('first access of a self-hosted installation', () => {
  let db: DatabaseService;
  let close: (() => Promise<void>) | undefined;
  const web = 'https://buch.example.test';
  const state = async () =>
    (
      await db.pool.query<Record<string, string>>(
        `SELECT (SELECT count(*) FROM "user") users, (SELECT count(*) FROM tenants) tenants,
           (SELECT count(*) FROM verification) invitations, (SELECT count(*) FROM audit_events) audits`,
      )
    ).rows[0];

  beforeAll(async () => {
    ({ db, close } = await openTestSchema('first_owner'));
    await db.pool.query(
      `INSERT INTO tenants(id, name) VALUES (gen_random_uuid(), 'OpenFibu')`,
    );
  }, 120000);
  afterAll(() => close?.());

  it('prints a link that sets the password once, then never changes anything', async () => {
    const person = { email: 'Erste@example.test', name: 'Erste Person' };
    const link = new URL(
      (await firstOwnerLink(db, web, () => Promise.resolve(person)))!,
    );
    expect(link.origin + link.pathname).toBe(`${web}/accept-invitation`);
    const owner = await new UsersService(db).acceptInvitation(
      link.searchParams.get('code')!,
      'synthetic-password',
    );
    expect(owner.email).toBe('erste@example.test');

    const before = await state();
    expect(
      await firstOwnerLink(db, web, () =>
        Promise.reject(new Error('must not ask')),
      ),
    ).toBeNull();
    expect(await state()).toEqual(before);
  });
});
