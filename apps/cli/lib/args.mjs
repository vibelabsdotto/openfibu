import { UsageError } from './client.mjs';

export const BOOLEAN_FLAGS = new Set(['json', 'help', 'h', 'cash', 'no-cash', 'commit', 'preview', 'skip-categories', 'skip-bank', 'skip-range', 'unlink', 'debug', 'version', 'full', 'token-stdin', 'no-expiry', 'force', 'pending-tax', 'confirm-application', 'confirm-incomplete', 'confirm-completed-single-period', 'confirm-send', 'allow-drafts', 'corrected', 'include-kz83', 'include-drafts', 'resend', 'dry-run', 'all-positions', 'flat']);

/** Parse flags independently of command position; booleans never eat operands. */
export function parseArgs(argv) {
  const flags = Object.create(null);
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    if (arg === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (arg === '-j') arg = '--json';
    if (arg === '-h') arg = '--help';
    if (!arg.startsWith('--')) {
      if (arg.startsWith('-')) throw new UsageError(`Unbekannte Option ${arg}`);
      positional.push(arg);
      continue;
    }
    const [name, ...rest] = arg.slice(2).split('=');
    let value;
    if (BOOLEAN_FLAGS.has(name)) {
      if (rest.length && !['true', 'false'].includes(rest.join('='))) throw new UsageError(`--${name} erwartet true oder false`);
      value = !rest.length || rest.join('=') === 'true';
    } else if (rest.length) value = rest.join('=');
    else {
      value = argv[++i];
      if (value === undefined || value.startsWith('--') || /^-[a-z]/i.test(value)) throw new UsageError(`--${name} benötigt einen Wert`);
    }
    if (Object.hasOwn(flags, name)) {
      if (BOOLEAN_FLAGS.has(name)) throw new UsageError(`--${name} darf nur einmal vorkommen`);
      flags[name] = [].concat(flags[name], value);
    } else flags[name] = value;
  }
  return { flags, positional };
}

export function validateFlags(command, flags, allowed) {
  const repeatable = command.startsWith('contact ') ? ['type', 'role'] : command === 'company profile set' ? ['manager'] : ['item', 'cc', 'bcc'];
  for (const [name, value] of Object.entries(flags)) {
    if (name === '_positional') continue;
    if (!allowed.includes(name)) throw new UsageError(`Unbekannte Option --${name} für "${command}". Erlaubt: ${allowed.map((v) => `--${v}`).join(' ')}`);
    if (Array.isArray(value) && !repeatable.includes(name)) throw new UsageError(`--${name} darf nur einmal vorkommen`);
  }
  for (const name of ['page', 'limit', 'timeout-ms']) {
    if (flags[name] !== undefined && (!/^[1-9]\d*$/.test(flags[name]) || !Number.isSafeInteger(Number(flags[name])) || (name === 'limit' && Number(flags[name]) > 100))) throw new UsageError(`--${name} erwartet eine positive Ganzzahl${name === 'limit' ? ' bis 100' : ''}`);
  }
}
