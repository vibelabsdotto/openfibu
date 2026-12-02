import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

/** Server-held FinTS access values. Never part of a DTO, log, audit or export. */
export interface FintsCredentials {
  user_id: string;
  pin: string;
}
export interface SealedCredentials {
  key_id: string;
  sealed: string;
}
export type CredentialKey =
  | { ok: true; key: Buffer; id: string }
  | { ok: false; reason: 'fints_credentials_key_missing' };

const FORMAT = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * `FINTS_CREDENTIALS_KEY` holds exactly 32 random bytes as base64 (for
 * example `openssl rand -base64 32`). The key id is a one-way fingerprint
 * that detects a changed key; it does not reveal the key.
 */
export function credentialKey(value: string | undefined): CredentialKey {
  const text = value?.trim() ?? '';
  if (!/^[A-Za-z0-9+/]{43}=$/.test(text))
    return { ok: false, reason: 'fints_credentials_key_missing' };
  const key = Buffer.from(text, 'base64');
  if (key.length !== 32)
    return { ok: false, reason: 'fints_credentials_key_missing' };
  const id = createHash('sha256')
    .update('openfibu-fints-credentials-key-id\0')
    .update(key)
    .digest('hex')
    .slice(0, 16);
  return { ok: true, key, id };
}

/** Binds a ciphertext to its row, so a copied value cannot unlock another connection. */
function context(tenantId: string, connectionId: string) {
  return Buffer.from(
    `openfibu-fints-credentials-${FORMAT}\0${tenantId}\0${connectionId}`,
  );
}

export function sealCredentials(
  key: Extract<CredentialKey, { ok: true }>,
  tenantId: string,
  connectionId: string,
  credentials: FintsCredentials,
): SealedCredentials {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key.key, iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(context(tenantId, connectionId));
  const plain = Buffer.from(
    JSON.stringify({ user_id: credentials.user_id, pin: credentials.pin }),
  );
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  plain.fill(0);
  const tag = cipher.getAuthTag();
  return {
    key_id: key.id,
    sealed: [FORMAT, iv, tag, body]
      .map((part) =>
        typeof part === 'string' ? part : part.toString('base64url'),
      )
      .join('.'),
  };
}

export class CredentialsUnavailable extends Error {
  constructor(
    readonly code:
      | 'fints_credentials_key_missing'
      | 'fints_credentials_key_changed'
      | 'fints_credentials_unreadable',
  ) {
    // Fixed text only: never include ciphertext, key or decrypted values.
    super(code);
    this.name = 'CredentialsUnavailable';
  }
}

export function openCredentials(
  key: CredentialKey,
  tenantId: string,
  connectionId: string,
  stored: SealedCredentials,
): FintsCredentials {
  if (!key.ok) throw new CredentialsUnavailable(key.reason);
  if (stored.key_id !== key.id)
    throw new CredentialsUnavailable('fints_credentials_key_changed');
  const parts = stored.sealed.split('.');
  if (parts.length !== 4 || parts[0] !== FORMAT)
    throw new CredentialsUnavailable('fints_credentials_unreadable');
  const [, iv, tag, body] = parts.map((part) => Buffer.from(part, 'base64url'));
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES)
    throw new CredentialsUnavailable('fints_credentials_unreadable');
  let plain: Buffer;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key.key, iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(context(tenantId, connectionId));
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new CredentialsUnavailable('fints_credentials_unreadable');
  }
  try {
    const value = JSON.parse(plain.toString('utf8')) as Record<string, unknown>;
    if (
      typeof value.user_id !== 'string' ||
      typeof value.pin !== 'string' ||
      !value.user_id ||
      !value.pin
    )
      throw new CredentialsUnavailable('fints_credentials_unreadable');
    return { user_id: value.user_id, pin: value.pin };
  } catch (error) {
    if (error instanceof CredentialsUnavailable) throw error;
    throw new CredentialsUnavailable('fints_credentials_unreadable');
  } finally {
    plain.fill(0);
  }
}
