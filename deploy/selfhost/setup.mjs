import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, chownSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HEAD = `# OpenFibu, eigene Installation. Diese Datei enthält Geheimnisse.
# Nicht weitergeben, aber zusammen mit Datenbank und Belegen sichern.
# Anleitung: docs/SELF-HOSTING.md
`;

const OPTIONS = `
# Alles ab hier ist freiwillig. Zeile einschalten, Wert eintragen, dann:
# docker compose up -d --wait

# Eigene Domain mit HTTPS: dazu oben OPENFIBU_URL auf https://... ändern.
# COMPOSE_PROFILES=https

# E-Mails verschicken (Amazon SES), alle vier Werte nötig.
# SES_ACCESS_KEY_ID=
# SES_SECRET_ACCESS_KEY=
# SES_REGION=
# SES_FROM=

# Umsätze von Banken mit FinTS abrufen, Nummer von fints.org.
# FINTS_PRODUCT_ID=

# Mit Google anmelden.
# GOOGLE_CLIENT_ID=
# GOOGLE_CLIENT_SECRET=

# E-Bilanz prüfen und senden: Ordner der entpackten ERiC-Bibliothek, Hersteller-ID.
# ERIC_DIR=
# ELSTER_MANUFACTURER_ID=

# Belege in einem eigenen Ordner statt im Docker-Volume, voller Pfad.
# DOCUMENTS_DIR=

# Belege in einem S3-Bucket, zum Beispiel bei Hetzner, AWS oder Cloudflare R2.
# DOCUMENT_STORAGE=s3
# S3_ENDPOINT=
# S3_REGION=
# S3_BUCKET=
# S3_ACCESS_KEY_ID=
# S3_SECRET_ACCESS_KEY=

# Links auf Impressum und Datenschutz in der App.
# IMPRINT_URL=
# PRIVACY_URL=

# Ohne Updates in der App. Dann hat kein Dienst Zugriff auf Docker.
# OPENFIBU_UPDATER=0
`;

const hex = () => randomBytes(32).toString('hex');
const VALUES = {
  COMPOSE_FILE: () => 'compose.selfhost.yaml',
  OPENFIBU_URL: () => 'http://localhost:3080',
  OPENFIBU_PORT: () => '3080',
  POSTGRES_PASSWORD: hex,
  DB_OWNER_PASSWORD: hex,
  DB_RUNTIME_PASSWORD: hex,
  BETTER_AUTH_SECRET: hex,
  // AES-256 key of stored bank access, exactly 32 bytes as base64.
  FINTS_CREDENTIALS_KEY: () => randomBytes(32).toString('base64'),
};

/** Writes the missing settings of an installation into <root>/.env. A line that
 * exists is never changed: a new password would lock out an existing database. */
export function setup(root) {
  const path = join(root, '.env');
  const created = !existsSync(path);
  const before = created ? '' : readFileSync(path, 'utf8');
  const known = new Set([...before.matchAll(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/gm)].map((m) => m[1]));
  const added = Object.keys(VALUES).filter((key) => !known.has(key));
  const lines = added.map((key) => `${key}=${VALUES[key]()}\n`).join('');
  if (created) writeFileSync(path, HEAD + lines + OPTIONS, { flag: 'wx', mode: 0o600 });
  else if (added.length) appendFileSync(path, (before === '' || before.endsWith('\n') ? '' : '\n') + lines);
  chmodSync(path, 0o600);
  // Inside the container this runs as root; the file belongs to whoever owns the folder.
  const owner = statSync(root);
  if (process.getuid?.() === 0) chownSync(path, owner.uid, owner.gid);
  return { created, added };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { created, added } = setup(resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
  console.log(
    created
      ? 'Fertig. Die Zugangsdaten deiner Installation stehen in der Datei .env.'
      : added.length
        ? `Die Datei .env gab es schon. Ergänzt: ${added.join(', ')}. Alles andere ist unverändert.`
        : 'Schon eingerichtet. Die Datei .env ist unverändert.',
  );
  console.log('Weiter mit: docker compose -f compose.selfhost.yaml -f compose.build.yaml up -d --build --wait');
}
