/**
 * VibeAccounting CLI configuration.
 *
 * Instance resolution precedence (first set wins):
 *   1. --instance <url>                      (flag, per invocation)
 *   2. ACCOUNTING_INSTANCE=<url>              (environment)
 *   3. ./.accounting/accounting.json          (repo-local, gitignored)
 *   4. ~/.config/vibe-accounting/config.json  (user-global)
 *
 * Per-instance API keys (va_… tokens from the web /settings/tokens page) live in:
 *   ./.accounting/instances.json (repo-local, gitignored) or ~/.config/vibe-accounting/instances.json
 * Never in env, never printed unredacted, never committed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writePrivate } from "./files.mjs";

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
  return configDir(path.join(os.homedir(), ".config", "vibe-accounting"));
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

export function configFilePath() {
  return configFile();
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

export function instancesFilePath() {
  return instancesFile();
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

export function resolveInstance(flag) {
  if (flag) return flag;
  if (process.env.ACCOUNTING_INSTANCE) return process.env.ACCOUNTING_INSTANCE;
  const local = readJson(path.join(localDir(), "accounting.json"));
  if (local?.instance) return local.instance;
  const home = readJson(path.join(homeDir(), "config.json"));
  if (home?.instance) return home.instance;
  return null;
}

export function redact(token) {
  if (!token || token.length <= 10) return "****";
  return `${token.slice(0, 6)}…${token.slice(-4)} (${token.length} chars)`;
}
