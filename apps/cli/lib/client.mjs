/**
 * Minimal HTTP client for the VibeAccounting API (NestJS, prefix /v1).
 * Zero dependencies — global fetch + AbortSignal.timeout (Node >= 22).
 */
import fs from "node:fs";
import { createHash } from "node:crypto";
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

/** URL passed to the most recent connect() — used for honest connection errors. */
let lastInstanceUrl = "";
export function lastConnectedInstance() {
  return lastInstanceUrl;
}

export function assertInstance(flag) {
  const url = resolveInstance(flag);
  if (!url) {
    throw new UsageError(
      "No instance configured. Set one with:\n" +
        "  vibe-accounting config set instance <url>   (persistent)\n" +
        "  ACCOUNTING_INSTANCE=<url> vibe-accounting <cmd>      (per invocation)\n" +
        "  vibe-accounting <cmd> --instance <url>       (per invocation)"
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
  lastInstanceUrl = url;
  const key = getApiKey(url);
  if (!key) {
    throw new UsageError(
      `No API key stored for ${url}. Authenticate first:\n` +
        `  vibe-accounting auth login --instance ${url} --token <va_…>   (key from web /settings/tokens)`
    );
  }
  return { url, key };
}

/**
 * Raw request against the API.
 * @returns parsed JSON (or { ok:true } for empty bodies)
 * @throws ApiError with .status (0 when unreachable)
 */
export async function request(instance, { method = "GET", path = "/", query, body, token, timeoutMs = 15_000 } = {}) {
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
  let res;
  try {
    res = await fetch(target, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    throw new ApiError(`Cannot reach ${base}: ${err instanceof Error ? err.message : String(err)}`, 0, null);
  }
  const text = await res.text();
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
export async function upload(instance, { path = "/", query, token, fields = {}, fileField = "file", filePath, timeoutMs = 60_000 } = {}) {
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
    bytes = fs.readFileSync(filePath);
  } catch {
    throw new UsageError(`File not found: ${filePath}`);
  }
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null || v === "") continue;
    form.set(k, String(v));
  }
  const name = filePath.split("/").pop() || "upload";
  form.set(fileField, new Blob([bytes], { type: "application/octet-stream" }), name);
  let res;
  try {
    res = await fetch(target, {
      method: "POST",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: form,
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    throw new ApiError(`Cannot reach ${base}: ${err instanceof Error ? err.message : String(err)}`, 0, null);
  }
  const text = await res.text();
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
export async function download(instance, { path = "/", query, token, out, timeoutMs = 60_000, verifySha256 = false } = {}) {
  if (!out) throw new UsageError("Download needs --out <file>");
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
  let res;
  try {
    res = await fetch(target, {
      method: "GET",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    throw new ApiError(`Cannot reach ${base}: ${err instanceof Error ? err.message : String(err)}`, 0, null);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        if (res.ok) throw new ApiError("API lieferte keine gültige JSON-Antwort", res.status, { error: "invalid_response" });
      data = text.slice(0, 500);
      }
    }
    const detail = data && typeof data === "object" && data.error ? data.error : typeof data === "string" ? data : `HTTP ${res.status}`;
    throw new ApiError(`${detail}`, res.status, data);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (verifySha256) {
    const expected = res.headers.get('x-content-sha256');
    if (!expected || !/^[a-f0-9]{64}$/.test(expected) || createHash('sha256').update(buf).digest('hex') !== expected) throw new ApiError('Original-Prüfsumme fehlt oder stimmt nicht mit den empfangenen Bytes überein', res.status, { error: 'original_integrity_error' });
  }
  writePrivate(out, buf);
  return { ok: true, out, bytes: buf.length };
}

/** Instance health without any auth (public endpoint). */
export async function health(url) {
  try {
    const data = await request(url, { path: "/health", timeoutMs: 10_000 });
    if (data?.ok !== true || data?.db !== true) return { ok: false, status: 200, body: { error: "unhealthy" } };
    return { ok: true, status: 200, body: data };
  } catch (err) {
    if (err instanceof ApiError) return { ok: false, status: err.status, body: err.body ?? err.message };
    return { ok: false, status: 0, body: err instanceof Error ? err.message : String(err) };
  }
}
