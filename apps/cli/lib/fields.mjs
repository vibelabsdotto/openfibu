import { UsageError } from './client.mjs';

export function jsonFlag(value, name, kind = 'array') {
  let parsed;
  try { parsed = JSON.parse(value); } catch { throw new UsageError(`--${name} erwartet gültiges JSON`); }
  if (kind === 'array' ? !Array.isArray(parsed) : !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new UsageError(`--${name} erwartet ein JSON-${kind === 'array' ? 'Array' : 'Objekt'}`);
  return parsed;
}

export function booleanFlag(value, name) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new UsageError(`--${name} erwartet true oder false`);
}

export function integerFlag(value, name) {
  if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new UsageError(`--${name} erwartet eine sichere Ganzzahl`);
  return Number(value);
}

export function decimalFlag(value, name) {
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(value)) throw new UsageError(`--${name} erwartet einen Betrag in EUR mit Punkt, höchstens zwei Nachkommastellen`);
  return Number(value);
}

export const LIST_FLAGS = ['page', 'limit', 'sort', 'order', 'search', 'filters'];
export function listQuery(args) {
  return {
    ...Object.fromEntries(LIST_FLAGS.filter((key) => args[key] !== undefined).map((key) => [key, args[key]])),
    ...(args.archived === undefined ? {} : { archived: booleanFlag(args.archived === true ? "true" : args.archived, "archived") }),
  };
}
