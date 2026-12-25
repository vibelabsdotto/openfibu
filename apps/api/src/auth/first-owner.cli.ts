import 'reflect-metadata';
import { createInterface } from 'node:readline/promises';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { issueFirstOwnerInvitation } from './provision-owner';

interface Person {
  email: string;
  name: string;
}

/** Self-hosted first access: resolves the seeded company and issues the same
 * invitation as provision-owner.cli.ts. Returns null, without asking or
 * writing anything, when the installation already has a user. */
export async function firstOwnerLink(
  database: DatabaseService,
  webUrl: string,
  askPerson: () => Promise<Person>,
): Promise<string | null> {
  const users = await database.db.execute(sql`select 1 from "user" limit 1`);
  if (users.rows[0]) return null;
  const tenants = await database.db.execute(
    sql`select id from tenants order by created_at asc limit 1`,
  );
  const { token } = await issueFirstOwnerInvitation(database, {
    tenantId: (tenants.rows[0] as { id?: string } | undefined)?.id ?? '',
    ...(await askPerson()),
    reason: 'Erster Zugang der eigenen Installation',
  });
  const link = new URL('/accept-invitation', webUrl);
  link.searchParams.set('code', token);
  return link.href;
}

async function readPerson(): Promise<Person> {
  const [email, ...name] = process.argv.slice(2);
  if (email || !process.stdin.isTTY)
    return { email: email ?? '', name: name.join(' ') || (email ?? '') };
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const answer = (await prompt.question('Deine E-Mail-Adresse: ')).trim();
    const called = (await prompt.question('Dein Name: ')).trim();
    return { email: answer, name: called || answer };
  } finally {
    prompt.close();
  }
}

/** docker compose run --rm invite [email name]. Never asks for a password. */
async function main(): Promise<void> {
  let database: DatabaseService | undefined;
  try {
    database = new DatabaseService();
    const link = await firstOwnerLink(
      database,
      process.env.BETTER_AUTH_URL ?? 'http://localhost:3080',
      readPerson,
    );
    process.stdout.write(
      link
        ? `\nÖffne diesen Link und lege dein Passwort fest. Er gilt 15 Minuten und nur einmal:\n\n${link}\n\n`
        : 'OpenFibu ist schon eingerichtet. Es wurde nichts geändert.\nWeitere Personen lädst du in OpenFibu unter Einstellungen, Benutzer und Zugriff ein.\n',
    );
  } catch (error) {
    // Driver errors can include SQL parameters and credentials.
    const invalid =
      (error as { response?: { error?: unknown } }).response?.error ===
      'invalid_owner_provisioning';
    process.stderr.write(
      invalid
        ? 'Bitte gib eine gültige E-Mail-Adresse und einen Namen an, zum Beispiel:\ndocker compose run --rm invite name@beispiel.de "Vorname Nachname"\n'
        : 'Der Link konnte nicht erstellt werden. Läuft OpenFibu schon? Prüfe es mit: docker compose ps\n',
    );
    process.exitCode = 1;
  } finally {
    await database?.onModuleDestroy();
  }
}
if (require.main === module) void main();
