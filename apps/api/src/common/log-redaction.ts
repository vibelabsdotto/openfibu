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
  return `${method} ${stripQuery(originalUrl)}`;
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
  let out = text;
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
 * Redigierte Stacktrace-Variante: Zeilen mit offensichtlichen
 * Secret-Trägern (Bearer/Cookie-Header) werden abgeschwächt, der Stack
 * bleibt serverseitig vollständig erhalten (P2-06: Stack nicht kürzen).
 */
export function redactStackTrace(stack: string): string {
  return stack
    .split('\n')
    .map((line) => redactText(line))
    .join('\n');
}

export { TOKENISH_KEY_RE, COOKIE_LINE_RE, EMAIL_RE, BEARER_RE };
