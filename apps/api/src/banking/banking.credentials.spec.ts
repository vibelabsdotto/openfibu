import { randomBytes, randomUUID } from 'node:crypto';
import {
  CredentialsUnavailable,
  credentialKey,
  openCredentials,
  sealCredentials,
} from './banking.credentials';

const secrets = { user_id: 'Sentinel-Login-4711', pin: 'Sentinel-PIN-0815' };
function key() {
  const value = credentialKey(randomBytes(32).toString('base64'));
  if (!value.ok) throw new Error('fixture key rejected');
  return value;
}
function code(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(CredentialsUnavailable);
    // No secret, ciphertext or key material in the error itself.
    expect(JSON.stringify(error) + String(error)).not.toMatch(/Sentinel/);
    return (error as CredentialsUnavailable).code;
  }
  throw new Error('expected CredentialsUnavailable');
}

describe('FinTS credential encryption', () => {
  const tenant = randomUUID();
  const connection = randomUUID();

  it('round-trips and never stores the plaintext', () => {
    const k = key();
    const sealed = sealCredentials(k, tenant, connection, secrets);
    const serialized = JSON.stringify(sealed);
    expect(serialized).not.toContain(secrets.pin);
    expect(serialized).not.toContain(secrets.user_id);
    expect(serialized).not.toContain(
      Buffer.from(secrets.pin).toString('base64'),
    );
    expect(sealed.sealed).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(sealed.key_id).toBe(k.id);
    expect(openCredentials(k, tenant, connection, sealed)).toEqual(secrets);
  });

  it('uses a fresh nonce for every write', () => {
    const k = key();
    const a = sealCredentials(k, tenant, connection, secrets);
    const b = sealCredentials(k, tenant, connection, secrets);
    expect(a.sealed).not.toBe(b.sealed);
  });

  it('binds the ciphertext to tenant and connection', () => {
    const k = key();
    const sealed = sealCredentials(k, tenant, connection, secrets);
    expect(code(() => openCredentials(k, tenant, randomUUID(), sealed))).toBe(
      'fints_credentials_unreadable',
    );
    expect(
      code(() => openCredentials(k, randomUUID(), connection, sealed)),
    ).toBe('fints_credentials_unreadable');
  });

  it('rejects tampering, a changed key and a missing key', () => {
    const k = key();
    const sealed = sealCredentials(k, tenant, connection, secrets);
    const parts = sealed.sealed.split('.');
    const body = Buffer.from(parts[3], 'base64url');
    body[0] ^= 1;
    parts[3] = body.toString('base64url');
    expect(
      code(() =>
        openCredentials(k, tenant, connection, {
          ...sealed,
          sealed: parts.join('.'),
        }),
      ),
    ).toBe('fints_credentials_unreadable');
    const other = key();
    expect(code(() => openCredentials(other, tenant, connection, sealed))).toBe(
      'fints_credentials_key_changed',
    );
    expect(
      code(() =>
        openCredentials({ ...other, id: k.id }, tenant, connection, sealed),
      ),
    ).toBe('fints_credentials_unreadable');
    expect(
      code(() =>
        openCredentials(credentialKey(undefined), tenant, connection, sealed),
      ),
    ).toBe('fints_credentials_key_missing');
  });

  it('accepts only exactly 32 base64 bytes as key', () => {
    expect(credentialKey('').ok).toBe(false);
    expect(credentialKey('short').ok).toBe(false);
    expect(credentialKey(randomBytes(16).toString('base64')).ok).toBe(false);
    expect(credentialKey(randomBytes(48).toString('base64')).ok).toBe(false);
    expect(credentialKey(randomBytes(32).toString('hex')).ok).toBe(false);
    expect(credentialKey(randomBytes(32).toString('base64')).ok).toBe(true);
  });
});
