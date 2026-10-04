/**
 * OpenFibu CLI configuration.
 *
 * Instance resolution precedence (first set wins):
 *   1. --instance <url>                      (flag, per invocation)
 *   2. ACCOUNTING_INSTANCE=<url>              (environment)
 *   3. ./.accounting/accounting.json          (repo-local, gitignored)
 *   4. ~/.config/openfibu/config.json  (user-global; existing vibe-accounting dir remains compatible)
 *
 * Per-instance API keys (va_… tokens from the web /settings/tokens page) live in:
 *   ./.accounting/instances.json (repo-local, gitignored) or ~/.config/openfibu/instances.json
 * Never in env, never printed unredacted, never committed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writePrivate } from "./files.mjs";
import { UsageError, validateInstance } from './client.mjs';

function configDir(dir) {
  try {
    const info = fs.lstatSync(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Konfigurationsordner muss ein reguläres Verzeichnis sein, kein Symlink");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return dir;
}

function homeDir() {
  const current = path.join(os.homedir(), ".config", "openfibu");
  const legacy = path.join(os.homedir(), ".config", "vibe-accounting");
  // Keep existing instance selection and credentials in one store. Never copy tokens.
  return configDir(fs.existsSync(current) || !fs.existsSync(legacy) ? current : legacy);
}

function localDir() {
  return configDir(path.join(process.cwd(), ".accounting"));
}

/** Prefer the repo-local dir (when it exists), fall back to ~/.config. */
function configFile() {
  const local = path.join(localDir(), "accounting.json");
  if (fs.existsSync(localDir()) || fs.existsSync(local)) return local;
  return path.join(homeDir(), "config.json");
}

function instancesFile() {
  const local = path.join(localDir(), "instances.json");
  if (fs.existsSync(localDir()) || fs.existsSync(local)) return local;
  return path.join(homeDir(), "instances.json");
}

function readJson(file) {
  let text;
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Konfiguration muss eine reguläre Datei sein, kein Symlink");
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  let data;
  try { data = JSON.parse(text); } catch { throw new Error("Konfiguration enthält ungültiges JSON. Datei wird nicht überschrieben."); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Konfiguration muss ein JSON-Objekt sein");
  return data;
}

function writeJsonAtomic(file, data) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  writePrivate(file, JSON.stringify(data, null, 2) + "\n");
}

export function loadConfig() {
  return readJson(configFile()) ?? {};
}

export function saveConfig(config) {
  writeJsonAtomic(configFile(), config);
}

export function listInstances() {
  return {
    ...(readJson(path.join(homeDir(), "instances.json")) ?? {}),
    ...(readJson(path.join(localDir(), "instances.json")) ?? {})
  };
}

export function instanceKey(url) {
  try {
    return new URL(url).host;
  } catch {
    return String(url).replace(/[^a-z0-9.-]/gi, "_");
  }
}

function readStore(file) {
  return readJson(file);
}

export function getApiKey(url) {
  const key = instanceKey(url);
  for (const file of [path.join(localDir(), "instances.json"), path.join(homeDir(), "instances.json")]) {
    const store = readStore(file);
    if (store?.[key]?.apiKey) return store[key].apiKey;
  }
  return null;
}

export function getInstanceEntry(url) {
  const key = instanceKey(url);
  for (const file of [path.join(localDir(), "instances.json"), path.join(homeDir(), "instances.json")]) {
    const store = readStore(file);
    if (store?.[key]) return store[key];
  }
  return null;
}

export function saveApiKey(url, apiKey, meta) {
  const file = instancesFile();
  const store = readJson(file) ?? {};
  const key = instanceKey(url);
  store[key] = {
    apiKey,
    email: meta?.email,
    savedAt: new Date().toISOString()
  };
  writeJsonAtomic(file, store);
}

export function deleteApiKey(url) {
  let removed = false;
  // Remove both matches so a shadowed home token cannot reappear after logout.
  for (const file of [path.join(localDir(), "instances.json"), path.join(homeDir(), "instances.json")]) {
    const store = readJson(file);
    if (!store?.[instanceKey(url)]) continue;
    delete store[instanceKey(url)];
    writeJsonAtomic(file, store);
    removed = true;
  }
  return removed;
}

function scopedFile(scope, contexts = false) {
  if (!['local', 'global'].includes(scope)) throw new UsageError('--scope local oder global ist für Änderungen erforderlich');
  return path.join(scope === 'local' ? localDir() : homeDir(), contexts ? 'contexts.json' : scope === 'local' ? 'accounting.json' : 'config.json');
}

function contextName(name) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name)) throw new UsageError('Kontextname erwartet 1 bis 64 Buchstaben, Ziffern, _ oder -');
  return name;
}

function contextStore(scope) {
  const store = readJson(scopedFile(scope, true)) ?? {};
  for (const [name, entry] of Object.entries(store)) {
    contextName(name);
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).some((key) => key !== 'instance')) throw new UsageError('Kontexte dürfen ausschließlich eine Instanz-URL enthalten, keine Tokens');
    validateInstance(entry.instance);
  }
  return store;
}

export function listContexts(scope) {
  const scopes = scope === undefined ? ['local', 'global'] : [scope];
  return scopes.flatMap((s) => Object.entries(contextStore(s)).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([name, entry]) => ({ name, instance: entry.instance, scope: s, file: scopedFile(s, true) })));
}

export function getContext(name, scope) {
  contextName(name);
  const entry = listContexts(scope).find((entry) => entry.name === name);
  if (!entry) throw new UsageError(`Kontext nicht gefunden: ${name}`);
  return entry;
}

export function changeContext(action, name, scope, url) {
  contextName(name);
  const file = scopedFile(scope, true);
  const store = contextStore(scope);
  if (action === 'add') {
    if (Object.hasOwn(store, name)) throw new UsageError('Kontext existiert bereits. Erst ausdrücklich entfernen oder anderen Namen wählen.');
    Object.defineProperty(store, name, { value: { instance: validateInstance(url) }, enumerable: true, configurable: true, writable: true });
    writeJsonAtomic(file, store);
  } else {
    if (!Object.hasOwn(store, name)) throw new UsageError(`Kontext nicht gefunden in ${scope}: ${name}`);
    const configPath = scopedFile(scope);
    const config = readJson(configPath) ?? {};
    if (action === 'use') {
      delete config.instance;
      config.context = name;
      writeJsonAtomic(configPath, config);
    } else if (action === 'remove') {
      delete store[name];
      writeJsonAtomic(file, store);
      if (config.context === name) { delete config.context; writeJsonAtomic(configPath, config); }
    }
  }
  return { ok: true, action, name, scope };
}

export function resolveSelection(flag, context) {
  if (flag !== undefined && context !== undefined) throw new UsageError('--instance und --context dürfen nicht gemeinsam verwendet werden');
  if (context !== undefined) {
    const selected = getContext(context);
    return { instance: selected.instance, source: 'context-flag', context, scope: selected.scope, file: selected.file };
  }
  if (flag) return { instance: flag, source: 'flag' };
  if (process.env.ACCOUNTING_INSTANCE) return { instance: process.env.ACCOUNTING_INSTANCE, source: 'environment' };
  for (const scope of ['local', 'global']) {
    const file = scopedFile(scope);
    const config = readJson(file);
    if (config?.instance && config?.context) throw new UsageError(`Konfiguration in ${scope} enthält instance und context. Konflikt ausdrücklich mit config set oder context use auflösen.`);
    if (config?.instance) return { instance: config.instance, source: scope, file };
    if (config?.context) {
      const selected = getContext(config.context, scope);
      return { instance: selected.instance, source: `${scope}-context`, context: config.context, scope, file, contextFile: selected.file };
    }
  }
  return { instance: null, source: 'none' };
}

export function resolveInstance(flag) {
  return resolveSelection(flag).instance;
}

export function tokenProvenance(url) {
  if (!url) return { state: 'missing', source: 'none' };
  for (const scope of ['local', 'global']) {
    const file = path.join(scope === 'local' ? localDir() : homeDir(), 'instances.json');
    if (readJson(file)?.[instanceKey(url)]?.apiKey) return { state: 'stored', source: scope, file };
  }
  return { state: 'missing', source: 'none' };
}

export function redact(token) {
  if (!token || token.length <= 10) return "****";
  return `${token.slice(0, 6)}…${token.slice(-4)} (${token.length} chars)`;
}
