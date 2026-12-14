/**
 * Minimal HTTP client for the OpenFibu API (NestJS, prefix /v1).
 * Zero dependencies — global fetch + AbortSignal.timeout (Node >= 22).
 */
import fs from "node:fs";
import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { writePrivate } from "./files.mjs";
import { getApiKey, resolveInstance } from "./config.mjs";

export class UsageError extends Error {}

/** API error with an HTTP status (0 = unreachable). */
export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

const transportOptions = new AsyncLocalStorage();
// Node timers above this limit overflow to 1 ms, despite accepting larger integers.
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

function validateTimeout(timeoutMs) {
  if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS)) {
    throw new UsageError(`Timeout muss eine ganze Zahl zwischen 1 und ${MAX_TIMEOUT_MS} Millisekunden sein`);
  }
}

/** Invocation-local options; an explicit override also applies to health checks. */
export function withTransportOptions({ debug = false, timeoutMs } = {}, callback) {
  validateTimeout(timeoutMs);
  return transportOptions.run({ debug: debug === true, timeoutMs }, callback);
}

function writeDiagnostic(target, method, started, status, result) {
  try {
    // Deliberately omit every path, query, header, payload and exception message.
    const url = URL.canParse(target) ? new URL(target) : null;
    const origin = url && ["http:", "https:"].includes(url.protocol) ? url.origin : "unknown";
    const safeMethod = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(method) ? method : "OTHER";
    const record = { method: safeMethod, origin, elapsedMs: Math.round(performance.now() - started), status, result };
    // A synchronous descriptor write avoids asynchronous stderr stream errors.
    fs.writeSync(process.stderr.fd, `${JSON.stringify(record)}\n`);
  } catch {
    // Diagnostics are best effort and must never change the API result.
  }
}

/** One attempt, with the same abort signal active until the body is consumed. */
async function fetchBody(target, base, options, timeoutMs, binary = false) {
  const context = transportOptions.getStore();
  const effectiveTimeout = context?.timeoutMs ?? timeoutMs;
  validateTimeout(effectiveTimeout);
  const signal = AbortSignal.timeout(effectiveTimeout);
  const started = performance.now();
  let status = 0;
  let result = "connection_error";
  try {
    const res = await fetch(target, { ...options, signal });
    status = res.status;
    const content = binary && res.ok ? Buffer.from(await res.arrayBuffer()) : await res.text();
    result = "http";
    return { res, content };
  } catch (err) {
    result = signal.aborted ? "timeout" : status ? "body_error" : "connection_error";
    throw new ApiError(`Cannot reach ${base}: ${err instanceof Error ? err.message : String(err)}`, 0, null);
  } finally {
    if (context?.debug) writeDiagnostic(target, options.method, started, status, result);
  }
}

export function assertInstance(flag) {
  const url = resolveInstance(flag);
  if (!url) {
    throw new UsageError(
      "No instance configured. Set one with:\n" +
        "  openfibu config set instance <url>   (persistent)\n" +
        "  ACCOUNTING_INSTANCE=<url> openfibu <cmd>      (per invocation)\n" +
        "  openfibu <cmd> --instance <url>       (per invocation)"
    );
  }
  return validateInstance(url);
}

export function validateInstance(value) {
  let url;
  try { url = new URL(value); } catch { throw new UsageError("Instanz muss eine gültige HTTP(S)-URL sein"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new UsageError("Instanz-URL darf keine Zugangsdaten, Query oder Fragmente enthalten und muss HTTP(S) verwenden");
  if (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new UsageError("HTTPS ist erforderlich. HTTP ist nur für lokale Loopback-Instanzen erlaubt");
  return value;
}

/** Resolve the instance + stored key. Throws UsageError when missing. */
export function connect(flag) {
  const url = assertInstance(flag);
  const key = getApiKey(url);
  if (!key) {
    throw new UsageError(
      `No API key stored for ${url}. Authenticate first:\n` +
        `  openfibu auth login --instance ${url} --token <va_…>   (key from web /settings/tokens)`
    );
  }
  return { url, key };
}

/**
 * Raw request against the API.
 * @returns parsed JSON (or { ok:true } for empty bodies)
 * @throws ApiError with .status (0 when unreachable)
 */
export async function request(instance, { method = "GET", path = "/", query, body, token, redirect, timeoutMs = 15_000 } = {}) {
  const base = instance.replace(/\/+$/, "");
  let target = `${base}${path}`;
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      qs.set(k, String(v));
    }
    const s = qs.toString();
    if (s) target += `?${s}`;
  }
  const { res, content: text } = await fetchBody(target, base, {
    method, redirect,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  }, timeoutMs);
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      if (res.ok) throw new ApiError("API lieferte keine gültige JSON-Antwort", res.status, { error: "invalid_response" });
      data = text.slice(0, 500);
    }
  }
  if (!res.ok) {
    const detail = data && typeof data === "object" && data.error ? data.error : typeof data === "string" ? data : `HTTP ${res.status}`;
    const extra =
      data && typeof data === "object" && data.valid_fields ? ` (valid: ${(data.valid_fields ?? []).join(", ")})` : "";
    throw new ApiError(`${detail}${extra}`, res.status, data);
  }
  return text ? data : { ok: true };
}

/**
 * Multipart file upload (document receipt upload, WISO import).
 * @returns parsed JSON response
 * @throws ApiError
 */
export async function upload(instance, { path = "/", query, token, fields = {}, fileField = "file", filePath, fileBytes, mimeType = "application/octet-stream", timeoutMs = 60_000 } = {}) {
  const base = instance.replace(/\/+$/, "");
  let target = `${base}${path}`;
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      qs.set(k, String(v));
    }
    const s = qs.toString();
    if (s) target += `?${s}`;
  }
  let bytes;
  try {
    bytes = fileBytes ?? fs.readFileSync(filePath);
  } catch {
    throw new UsageError(`File not found: ${filePath}`);
  }
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null || v === "") continue;
    form.set(k, String(v));
  }
  const name = filePath.split("/").pop() || "upload";
  form.set(fileField, new Blob([bytes], { type: mimeType }), name);
  const { res, content: text } = await fetchBody(target, base, {
    method: "POST",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: form
  }, timeoutMs);
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      if (res.ok) throw new ApiError("API lieferte keine gültige JSON-Antwort", res.status, { error: "invalid_response" });
      data = text.slice(0, 500);
    }
  }
  if (!res.ok) {
    const detail = data && typeof data === "object" && data.error ? data.error : typeof data === "string" ? data : `HTTP ${res.status}`;
    throw new ApiError(`${detail}`, res.status, data);
  }
  return text ? data : { ok: true };
}

/**
 * Download a binary/text response (invoice PDF, XRechnung XML, DATEV CSV, DB dump)
 * straight to a file.
 * @throws ApiError / UsageError
 */
export async function download(instance, { method = "GET", path = "/", query, body, token, out, timeoutMs = 60_000, verifySha256 = false } = {}) {
  if (!out) throw new UsageError("Download needs --out <file>");
  const buf = await requestBytes(instance, { method, path, query, body, token, timeoutMs, verifySha256 });
  writePrivate(out, buf);
  return { ok: true, out, bytes: buf.length };
}

/** Read binary bytes through the same authenticated, bounded transport. POST only for write-free previews. */
export async function requestBytes(instance, { method = "GET", path = "/", query, body, token, timeoutMs = 60_000, verifySha256 = false } = {}) {
  const base = instance.replace(/\/+$/, "");
  let target = `${base}${path}`;
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      qs.set(k, String(v));
    }
    const s = qs.toString();
    if (s) target += `?${s}`;
  }
  const { res, content } = await fetchBody(target, base, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  }, timeoutMs, true);
  if (!res.ok) {
    const text = content;
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text.slice(0, 500);
      }
    }
    const detail = data && typeof data === "object" && data.error ? data.error : typeof data === "string" ? data : `HTTP ${res.status}`;
    throw new ApiError(`${detail}`, res.status, data);
  }
  const buf = content;
  if (verifySha256) {
    const expected = res.headers.get('x-content-sha256');
    if (!expected || !/^[a-f0-9]{64}$/.test(expected) || createHash('sha256').update(buf).digest('hex') !== expected) throw new ApiError('Original-Prüfsumme fehlt oder stimmt nicht mit den empfangenen Bytes überein', res.status, { error: 'original_integrity_error' });
  }
  return buf;
}

/** Instance health without any auth (public endpoint). */
export async function health(url) {
  try {
    let data = await request(url, { path: "/health", timeoutMs: 10_000 });
    // New web instances expose dependency-free liveness here. Probe actual
    // API/database readiness separately; never accept liveness as API health.
    if (data?.status === 'ok' && data?.ok === undefined && data?.db === undefined)
      data = await request(url, { path: "/v1/health", timeoutMs: 10_000 });
    if (data?.ok !== true || data?.db !== true) return { ok: false, status: 200, body: { error: "unhealthy" } };
    return { ok: true, status: 200, body: data };
  } catch (err) {
    if (err instanceof ApiError) return { ok: false, status: err.status, body: err.body ?? err.message };
    return { ok: false, status: 0, body: err instanceof Error ? err.message : String(err) };
  }
}
