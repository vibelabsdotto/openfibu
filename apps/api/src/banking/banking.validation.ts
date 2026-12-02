import { HttpException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import type { FintsAccount, FintsTransaction } from './fints/types';
import type {
  CommitInput,
  ConnectionInput,
  CredentialsInput,
  MappingInput,
  StartInput,
} from './banking.types';
import { toMinor } from '../money';

export function fail(
  code: string,
  status = 422,
  message = 'Die Bankaktion konnte nicht ausgeführt werden.',
): never {
  throw new HttpException({ error: code, message }, status);
}
export const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const day = (value: Date | string) =>
  value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value).slice(0, 10);
export const iso = (value: Date | string | null) =>
  value === null ? null : new Date(value).toISOString();
export function uuid(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    fail('invalid_id');
}
export function text(value: unknown, max = 200): asserts value is string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    fail('invalid_field');
}
export function fields(
  value: unknown,
  names: string[],
): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !names.includes(k))
  )
    fail('invalid_fields');
}
export function validDate(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value + 'T00:00:00Z')) ||
    new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value ||
    value < '1900-01-01' ||
    value > '9999-12-31'
  )
    fail('invalid_date');
}
export function ids(value: unknown, max = 10000): asserts value is string[] {
  if (
    !Array.isArray(value) ||
    value.length > max ||
    new Set(value).size !== value.length
  )
    fail('invalid_selection');
  for (const id of value) uuid(id);
}
export function connectionInput(
  value: unknown,
): asserts value is ConnectionInput {
  fields(value, ['name', 'bank_id', 'bank_url', 'user_id']);
  text(value.name);
  text(value.user_id, 128);
  text(value.bank_url, 2048);
  if (typeof value.bank_id !== 'string' || !/^\d{8}$/.test(value.bank_id))
    fail('invalid_bank_id');
}
export function startInput(value: unknown): asserts value is StartInput {
  fields(value, ['action', 'pin', 'account_ids', 'from', 'to']);
  if (value.pin !== undefined) text(value.pin, 128);
  if (!['connect', 'sync'].includes(value.action as string))
    fail('invalid_action');
  if (value.action === 'sync') {
    ids(value.account_ids, 50);
    if (!value.account_ids.length) fail('account_selection_required');
    validDate(value.from);
    validDate(value.to);
    if (
      value.from > value.to ||
      Date.parse(value.to) - Date.parse(value.from) > 366 * 86400000
    )
      fail('invalid_date_range');
  } else if (
    value.account_ids !== undefined ||
    value.from !== undefined ||
    value.to !== undefined
  )
    fail('invalid_fields');
}
export function credentialsInput(
  value: unknown,
): asserts value is CredentialsInput {
  fields(value, ['user_id', 'pin']);
  text(value.user_id, 128);
  text(value.pin, 128);
}
export function mappingInput(value: unknown): asserts value is MappingInput {
  fields(value, ['operation_id', 'accounts']);
  uuid(value.operation_id);
  if (
    !Array.isArray(value.accounts) ||
    !value.accounts.length ||
    value.accounts.length > 50
  )
    fail('invalid_selection');
  const keys = new Set<string>();
  for (const a of value.accounts) {
    fields(a, ['account_key', 'bank_account_id', 'name', 'skr_account']);
    text(a.account_key, 512);
    if (keys.has(a.account_key)) fail('invalid_selection');
    keys.add(a.account_key);
    if (a.bank_account_id !== undefined) uuid(a.bank_account_id);
    if (a.name !== undefined) text(a.name);
    if (
      a.skr_account !== undefined &&
      (typeof a.skr_account !== 'string' || !/^\d{4,8}$/.test(a.skr_account))
    )
      fail('invalid_skr_account');
  }
}
export function commitInput(value: unknown): asserts value is CommitInput {
  fields(value, ['version', 'transaction_ids', 'reviewed_ids']);
  if (!Number.isInteger(value.version) || Number(value.version) < 1)
    fail('invalid_version');
  ids(value.transaction_ids);
  if (value.reviewed_ids !== undefined) ids(value.reviewed_ids);
  if (
    value.reviewed_ids?.some(
      (id) => !(value.transaction_ids as string[]).includes(id),
    )
  )
    fail('invalid_review_selection');
}
export function pagination(input: Record<string, unknown>) {
  fields(input, ['page', 'limit', 'archived']);
  if (
    input.archived !== undefined &&
    input.archived !== 'true' &&
    input.archived !== 'false'
  )
    fail('invalid_archive_filter');
  const parse = (v: unknown, fallback: number) =>
    v === undefined
      ? fallback
      : typeof v === 'string' && /^\d+$/.test(v)
        ? Number(v)
        : NaN;
  const page = parse(input.page, 1);
  const limit = parse(input.limit, 50);
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 100000 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    fail('invalid_pagination');
  return { limit, offset: (page - 1) * limit };
}
/** Resolve the API package from src/banking or dist/src/banking, never import the monorepo JSON. */
export function productVersion(start = __dirname): string {
  let directory = start;
  for (let i = 0; i < 6; i++) {
    try {
      const p = JSON.parse(
        readFileSync(join(directory, 'package.json'), 'utf8'),
      ) as { name?: string; version?: string };
      if (
        p.name === '@openfibu/api' &&
        typeof p.version === 'string' &&
        /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(p.version)
      )
        return p.version;
    } catch {
      /* not a package directory */
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return 'unknown';
}
export function accountIdentity(bankId: string, a: FintsAccount): string {
  const iban = a.iban.replace(/\s/g, '').toUpperCase();
  if (!iban && !a.account_number) fail('bank_account_identity_missing', 409);
  return digest([
    'bank-account-v1',
    bankId,
    iban || a.account_number,
    iban ? '' : a.sub_account,
  ]);
}
export function publicAccount(a: FintsAccount): FintsAccount {
  return {
    account_key: a.account_key,
    account_number: a.account_number,
    sub_account: a.sub_account,
    iban: a.iban,
    bic: a.bic,
    name: a.name,
    holder: a.holder,
    currency: a.currency,
    can_sync: a.can_sync && a.currency === 'EUR',
    can_balance: a.can_balance && a.currency === 'EUR',
  };
}
export function transactionFingerprint(t: FintsTransaction): string {
  // Keep exact monetary value, canonically formatted at SCALE=4, never JS floats.
  return digest([
    'transaction-v1',
    t.booking_date,
    t.value_date,
    toMinor(t.amount_eur),
    t.currency,
    t.counterparty_iban.replace(/\s/g, '').toUpperCase(),
    t.counterparty_name.trim(),
    t.purpose.trim(),
    t.booked,
  ]);
}
export function reference(t: FintsTransaction): string | null {
  const ref = t.bank_reference.trim();
  // EndToEndId is payer-controlled and may be reused, not a bank identity.
  return ref && !/^(?:NOT\s?PROVIDED|NONREF|N\/A|0+)$/i.test(ref) ? ref : null;
}
