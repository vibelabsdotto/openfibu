import type { DatabaseService } from '../database/database.service';
import { openTestSchema } from '../database/pg-schema.testing';
import { runWithTenant } from '../common/tenant';
import * as ses from '../common/ses';
import { ContactsService } from '../contacts/contacts.service';
import { readDashboardWorklist } from '../dashboard/worklist';
import { replyToAddress } from '../emails/audited-email';
import { CompanySetupService } from '../legal-forms/company-setup.service';
import { LegalFormsService } from '../legal-forms/legal-forms.service';
import { SignUpService } from './sign-up.service';
import { UsersService } from './users.service';

/** Every sign-up is its own company: complete, alone and all or nothing. */
describe('hosted sign-up on PostgreSQL', () => {
  const env = { ...process.env };
  let db: DatabaseService;
  let close: (() => Promise<void>) | undefined;
  let signUps: SignUpService;
  let setup: CompanySetupService;
  let contacts: ContactsService;
  let forms: LegalFormsService;

  const account = (name: string) => ({
    email: `${name.toLowerCase()}@example.test`,
    name,
    password: 'synthetic-password',
  });
  const code = (promise: Promise<unknown>) =>
    promise.then(
      () => 'ok',
      (e: { getResponse?: () => { error?: string } }) =>
        e.getResponse?.().error ?? 'unexpected',
    );
  const count = async (table: string, tenant?: string) =>
    Number(
      (
        await db.pool.query<{ n: string }>(
          `SELECT count(*) n FROM ${table} WHERE $1::text IS NULL OR tenant_id::text=$1`,
          [tenant ?? null],
        )
      ).rows[0].n,
    );
  const tenants = async () =>
    Number(
      (await db.pool.query<{ n: string }>('SELECT count(*) n FROM tenants'))
        .rows[0].n,
    );
  const tenantOf = async (email: string) =>
    (
      await db.pool.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM "user" WHERE email=$1 AND role=\'owner\'',
        [email],
      )
    ).rows[0].tenant_id;
  const as = <T>(tenantId: string, email: string, fn: () => Promise<T>) =>
    runWithTenant({ tenantId, email, role: 'owner' }, fn);

  beforeAll(async () => {
    ({ db, close } = await openTestSchema('sign_up'));
    contacts = new ContactsService(db);
    forms = new LegalFormsService(db);
    signUps = new SignUpService(db, new UsersService(db));
    setup = new CompanySetupService(db, forms, contacts);
  }, 120000);

  beforeEach(() => {
    process.env = {
      ...env,
      HOSTED_SIGN_UP: 'true',
      BETTER_AUTH_URL: 'http://localhost:3020',
      SES_ACCESS_KEY_ID: '',
    };
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    process.env = env;
    await close?.();
  });

  it('is off unless the operator turns it on', async () => {
    delete process.env.HOSTED_SIGN_UP;
    expect(await code(signUps.signUp(account('Aus')))).toBe('sign_up_disabled');
    expect(await tenants()).toBe(0);
  });

  it('creates separate companies that do not see each other', async () => {
    await signUps.signUp(account('Anna'));
    await signUps.signUp(account('Ben'));
    const a = await tenantOf('anna@example.test');
    const b = await tenantOf('ben@example.test');
    expect(a).not.toBe(b);
    const seeded = await count('chart_of_accounts', a);
    expect(seeded).toBeGreaterThan(50);
    expect(await count('chart_of_accounts', b)).toBe(seeded);
    expect(await count('bank_accounts', a)).toBe(1);

    expect(await code(signUps.signUp(account('Anna')))).toBe('user_exists');
    expect(await tenants()).toBe(2);

    const done = await as(a, 'anna@example.test', () =>
      setup.complete({
        profile: { valid_from: '2026-01-01', legal_form: 'gbr' },
        company: {
          name: 'Anna & Co GbR',
          city: 'Leipzig',
          tax_number: '231/123/45678',
        },
        partners: [
          { role: 'general_partner', name: 'Anna' },
          { role: 'general_partner', name: 'Cem' },
        ],
      }),
    );
    await as(a, 'anna@example.test', async () => {
      expect((await forms.listPartners()).data.map((p) => p.name)).toEqual([
        'Anna',
        'Cem',
      ]);
      expect((await forms.get()).onboarding_due).toBe(false);
      // The setup asks for one name; the task list must not wait for a second.
      expect((await readDashboardWorklist(db)).setup.company_profile).toBe(
        true,
      );
      expect(await replyToAddress(db.db)).toBe('anna@example.test');
      expect(
        await code(
          setup.complete({
            profile: { valid_from: '2026-01-01', legal_form: 'gbr' },
            company: { name: 'Noch einmal' },
          }),
        ),
      ).toBe('already_set_up');
    });
    await as(b, 'ben@example.test', async () => {
      expect((await forms.get()).onboarding_due).toBe(true);
      expect((await forms.listPartners()).total).toBe(0);
      expect(await contacts.ownCompany(db.db)).toBeNull();
      expect(await code(contacts.get(done.company.id))).toBe('not_found');
      // A rejected partner leaves nothing behind.
      expect(
        await code(
          setup.complete({
            profile: { valid_from: '2026-01-01', legal_form: 'gbr' },
            company: { name: 'Halb fertig' },
            partners: [{ role: 'shareholder', name: 'Falsche Rolle' }],
          }),
        ),
      ).not.toBe('ok');
      expect((await forms.get()).profiles).toHaveLength(0);
      expect((await forms.get()).onboarding_due).toBe(true);
      await setup.dismiss();
      expect((await forms.get()).onboarding_due).toBe(false);
    });
    expect(await count('chart_of_accounts', b)).toBe(seeded);
  });

  it('creates nothing before the address is confirmed', async () => {
    Object.assign(process.env, {
      SES_ACCESS_KEY_ID: 'synthetic',
      SES_SECRET_ACCESS_KEY: 'synthetic',
      SES_REGION: 'eu-central-1',
      SES_FROM: 'noreply@example.test',
    });
    const send = jest
      .spyOn(ses, 'sendEmail')
      .mockResolvedValue({ status: 'accepted', messageId: 'synthetic' });
    const before = await tenants();
    // A password-reset row holds a plain user id, not JSON.
    await db.pool.query(
      "INSERT INTO verification(id,identifier,value,expires_at,created_at,updated_at) VALUES('x','reset-password:x','plain',now()+interval '1 hour',now(),now())",
    );
    const answer = await signUps.signUp(account('Dora'));
    expect(answer.status).toBe('confirm_email');
    expect(await signUps.signUp(account('Anna'))).toEqual({
      status: 'confirm_email',
      email: 'anna@example.test',
    });
    expect(await tenants()).toBe(before);
    const [toDora, toAnna] = send.mock.calls.map((call) => call[1].text);
    expect(toAnna).not.toContain('token=');
    const token = /token=(vas_[0-9a-f]{64})/.exec(toDora)![1];
    const { password } = account('Dora');
    expect(await code(signUps.confirm(`vas_${'0'.repeat(64)}`, password))).toBe(
      'invalid_confirmation',
    );
    // Someone else entered this address: the click of its owner alone must
    // not open an account with a password the owner does not know.
    expect(await code(signUps.confirm(token, 'password-of-the-owner'))).toBe(
      'wrong_password',
    );
    expect(await tenants()).toBe(before);
    expect(
      (
        await Promise.all([
          code(signUps.confirm(token, password)),
          code(signUps.confirm(token, password)),
        ])
      ).sort(),
    ).toEqual(['invalid_confirmation', 'ok']);
    expect(await tenants()).toBe(before + 1);

    for (let i = 0; i < 4; i++) await signUps.signUp(account('Emil'));
    expect(
      send.mock.calls.filter((call) => call[1].to === 'emil@example.test'),
    ).toHaveLength(3);
  });
});
