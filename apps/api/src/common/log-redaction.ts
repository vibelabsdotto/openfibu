/**
 * P2-06: Log-Redaction für 5xx-Logs.
 *
 * Der FlatErrorFilter loggt bei 5xx `METHOD originalUrl` + Stacktrace.
 * `originalUrl` enthält die volle Query — und Queries können PII tragen
 * (z.B. `/v1/contacts?email=max@example.com`, Tokens in Pfaden). Headers
 * (Authorization, Cookie) dürfen nie in Logs landen.
 *
 * API (pure functions, unit-testbar):
 * - redactMessage(method, originalUrl) → "METHOD /path" (Query entfernt)
 * - redactText(text) → scrubbt Authorization/Cookie/token/email-Muster in
 *   freien Texten (z.B. Error-Messages in Stacks von Drittbibliotheken)
 * - REDACTED Konstante für einheitliche Platzhalter
 */

export const REDACTED = '[REDACTED]';

const BANK_SECRET_KEY =
  /^(?:.*(?:pin|tan|userid)|username|bankinginfo(?:rmation)?|.*challenge.*|.*config.*|.*client.*|.*login.*|selectedtan.*|tanmedia.*|tanmethod.*)$/i;
const SECRET_KEY =
  /token|secret|password|passwd|pwd|apikey|cookie|authorization|credential|sealed/i;

/** Deep structured logging boundary. Never stringify clients, errors or binary bank responses. */
export function redactValue(
  value: unknown,
  seen = new WeakSet<object>(),
): unknown {
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'bigint') return String(value);
  if (value === null || typeof value !== 'object') return value;
  if (
    value instanceof Error ||
    Buffer.isBuffer(value) ||
    ArrayBuffer.isView(value)
  )
    return REDACTED;
  if (seen.has(value)) return REDACTED;
  seen.add(value);
  try {
    if (Array.isArray(value))
      return value.map((child) => redactValue(child, seen));
    if (value instanceof Date) return value.toISOString();
    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    )
      return REDACTED;
    return Object.fromEntries(
      Object.entries(Object.getOwnPropertyDescriptors(value)).map(
        ([key, descriptor]) => {
          const normalized = key.replace(/[^a-z0-9]/gi, '');
          return [
            key,
            BANK_SECRET_KEY.test(normalized) ||
            SECRET_KEY.test(normalized) ||
            !('value' in descriptor)
              ? REDACTED
              : redactValue(descriptor.value, seen),
          ];
        },
      ),
    );
  } finally {
    seen.delete(value);
  }
}

/** Query-String inkl. `?` aus einer URL entfernen. */
export function stripQuery(url: string): string {
  const q = url.indexOf('?');
  const h = url.indexOf('#');
  const cut = h === -1 ? q : q === -1 ? h : Math.min(q, h);
  return cut === -1 ? url : url.slice(0, cut);
}

/**
 * Redigierte Log-Zeile für einen Request: Pfad ohne Query (PII in der
 * Query — z.B. `?email=…` — landet nicht im Log).
 */
export function redactMessage(method: string, originalUrl: string): string {
  let path = stripQuery(originalUrl);
  try {
    path = decodeURIComponent(path);
  } catch {
    path = '[invalid-path]';
  }
  return `${method.replace(/[^A-Z]/g, '')} ${Array.from(redactText(path))
    .filter((character) => character.charCodeAt(0) >= 32)
    .join('')}`;
}

const BEARER_RE = /Bearer\s+[A-Za-z0-9\-._~+/=]{4,}/gi;
const TOKENISH_KEY_RE =
  /([A-Za-z0-9_.-]*(?:token|secret|password|passwd|pwd|api[-_]?key)[A-Za-z0-9_.-]*)\s*[:=]\s*(\S+)/gi;
const COOKIE_LINE_RE = /(\bcookie\s*:\s*)(\S.*)/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * Scrubbt sensible Muster in freiem Text (Error-Messages, Fremd-Stacks):
 * - Bearer-Tokens,
 * - email-Adressen (PII),
 * - `token=…`/`secret=…`/`password=…`/`api_key=…` Zuweisungen,
 * - Cookie-Header-Zeilen (`cookie: a=b; c=d` → Werte redigiert).
 */
export function redactText(text: string): string {
  // Bank errors/config dumps may contain unlabeled secrets across lines or
  // nested serialized objects. Omit the entire payload rather than guessing
  // where a PIN, TAN, challenge or raw FinTS response ends.
  if (
    /(?:^|[^a-z0-9])(?:pin|tan|user[_-]?id|banking[_-]?info(?:rmation)?|[a-z_-]*challenge[a-z_-]*|[a-z_-]*config[a-z_-]*|client|login|selected[_-]?tan[a-z_-]*|tan[_-]?(?:media|method)[a-z_-]*)["']?\s*[:=]/i.test(
      text,
    ) ||
    /\b(?:HNHBK|HNHBS|HIRMG|HIRMS|HNSHK|HNSHA):/i.test(text)
  )
    return REDACTED;
  let out = text;
  out = out.replace(
    /([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi,
    '$1[REDACTED]@',
  );
  out = out.replace(/\b(?:va_[0-9a-f]{48}|vai_[0-9a-f]{64})\b/gi, REDACTED);
  out = out.replace(
    /("[^"]*(?:token|secret|password|passwd|pwd|api[-_]?key|cookie|authorization)[^"]*"\s*:\s*)"(?:\\.|[^"\\])*"/gi,
    '$1"[REDACTED]"',
  );
  out = out.replace(BEARER_RE, 'Bearer [REDACTED]');
  out = out.replace(TOKENISH_KEY_RE, (_m, key: string) => `${key}=[REDACTED]`);
  out = out.replace(
    COOKIE_LINE_RE,
    (_m, prefix: string) => `${prefix}${REDACTED}`,
  );
  out = out.replace(EMAIL_RE, REDACTED);
  return out;
}

/**
 * Keep redacted stack frames, never the Error.message prefix. Database adapter
 * messages include arbitrary SQL parameter text, including newlines that can
 * impersonate perfectly valid stack frames. The caller must supply the complete
 * message so those lines are removed before recognizing frames.
 */
export function redactStackTrace(stack: string, message: string): string {
  const messageLines = message.split('\n').length;
  return stack
    .split('\n')
    .map((line, index) =>
      index >= messageLines && /^\s+at [^\r\n]+$/.test(line)
        ? redactText(line)
        : '[error details omitted]',
    )
    .join('\n');
}

export { TOKENISH_KEY_RE, COOKIE_LINE_RE, EMAIL_RE, BEARER_RE };
