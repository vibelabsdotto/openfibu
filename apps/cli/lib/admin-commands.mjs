import { ApiError, UsageError, connect, request } from './client.mjs';
import { booleanFlag } from './fields.mjs';
import { table } from './commands.mjs';

// Benutzer und Einladungen: dieselben Routen wie /settings/users im Web.
// Per API-Token nur für Inhaber mit Scope admin (dazu read bzw. write).
// Passwörter und Sessions bleiben im Web.
export const ADMIN_HELP = `openfibu users | user invite|update | invitations | invitation revoke

Benutzer und Einladungen verwalten, wie unter /settings/users im Web. Per CLI braucht der Token einen Inhaber und den Scope admin, zum Lesen dazu read, für Änderungen write. Passwörter setzt jede Person selbst, Sessions gibt es nur im Web.

Usage:
  openfibu users
  openfibu user invite --email <adresse> [--role member|owner]
  openfibu user update --id <id> [--role member|owner] [--disabled true|false]
  openfibu invitations
  openfibu invitation revoke --id <id>
  openfibu user accept-invitation --token <vai_…> --password-file <datei>   (öffentlich, ohne Token)

Per Token nur --role member: Inhaber einladen oder befördern geht nur in der Web-App (owner_grant_session_required).
user invite gibt das Einladungstoken (vai_ plus 64 Hexzeichen) genau einmal auf stdout aus, im Klartext als Einladungslink, mit --json im Feld invite_token. Später ist es nicht mehr abrufbar. Geht der Link verloren, die Einladung mit invitation revoke widerrufen und neu einladen.
user update kann die eigene Inhaberrolle nicht ändern (400 cannot_change_self) und den letzten aktiven Inhaber weder herabstufen noch sperren (400 last_owner).`;

const ownerRead = { role: 'owner', tokenScopes: ['read', 'admin'] };
const ownerWrite = { role: 'owner', tokenScopes: ['write', 'admin'] };

export const ADMIN_ROUTES = {
  users: { path: '/v1/users', permissions: ownerRead },
  'user invite': { method: 'POST', path: '/v1/users/invite', fields: ['email', 'role'], required: ['email'], permissions: ownerWrite },
  'user update': { method: 'PATCH', path: '/v1/users/:id', fields: ['role', 'disabled'], booleans: ['disabled'], permissions: ownerWrite },
  invitations: { path: '/v1/users/invitations', permissions: ownerRead },
  'invitation revoke': { method: 'DELETE', path: '/v1/users/invitations/:id', permissions: ownerWrite },
};

const ROLES = ['owner', 'member'];

function need(args, name, command) {
  const value = args[name];
  if (typeof value !== 'string' || !value) throw new UsageError(`${command} benötigt --${name}`);
  return value;
}

function role(args) {
  if (args.role === undefined) return undefined;
  if (!ROLES.includes(args.role)) throw new UsageError('--role erwartet owner oder member');
  return args.role;
}

function idOf(args, command) {
  const id = args.id ?? args._positional?.[0];
  if (typeof id !== 'string' || !id) throw new UsageError(`${command} benötigt --id`);
  return id;
}

function print(ctx, data, text) {
  process.stdout.write(ctx.json ? `${JSON.stringify(data, null, 2)}\n` : `${text}\n`);
}

const unclear = (error) => error instanceof ApiError && (error.status === 0 || error.status >= 500 || error.body?.error === 'invalid_response');

export async function runAdmin(command, args, ctx) {
  const spec = ADMIN_ROUTES[command];
  if (command === 'user invite') {
    const email = need(args, 'email', command);
    const chosen = role(args);
    const { url, key } = connect(args.instance);
    let data;
    try {
      data = await request(url, { method: 'POST', path: spec.path, body: { email, ...(chosen ? { role: chosen } : {}) }, token: key });
    } catch (error) {
      if (unclear(error)) error.message += '\nAusgang unklar. Mit openfibu invitations prüfen, ob die Einladung angelegt wurde. Das Einladungstoken lässt sich nicht erneut abrufen: eine angelegte Einladung mit invitation revoke --id <id> widerrufen und neu einladen.';
      throw error;
    }
    if (ctx.json) return print(ctx, data);
    const secret = typeof data?.invite_token === 'string' ? data.invite_token : '';
    const lines = [`✓ Einladung für ${data?.email ?? email} angelegt (ID ${data?.id ?? '?'}, gültig bis ${data?.expires_at ?? '?'}).`];
    if (secret) {
      lines.push('', 'Einladungslink, wird nur dieses eine Mal angezeigt:', '', `  ${url.replace(/\/+$/, '')}/accept-invitation?code=${encodeURIComponent(secret)}`, '',
        'Den Link nur direkt an die eingeladene Person geben, nicht in Tickets oder Logs kopieren. Der Wert hinter code= ist das Einladungstoken für user accept-invitation.');
    } else lines.push('Die API hat kein Einladungstoken geliefert. Einladung mit invitations prüfen.');
    return print(ctx, data, lines.join('\n'));
  }
  if (command === 'user update') {
    const id = idOf(args, command);
    const body = {};
    const chosen = role(args);
    if (chosen) body.role = chosen;
    if (args.disabled !== undefined) body.disabled = booleanFlag(args.disabled, 'disabled');
    if (!Object.keys(body).length) throw new UsageError('user update benötigt --role oder --disabled');
    const { url, key } = connect(args.instance);
    const data = await request(url, { method: 'PATCH', path: `/v1/users/${encodeURIComponent(id)}`, body, token: key });
    return print(ctx, data, `✓ Benutzer ${data?.email ?? id} aktualisiert: Rolle ${data?.role ?? '?'}${data?.disabled ? ', gesperrt' : ''}`);
  }
  if (command === 'invitation revoke') {
    const id = idOf(args, command);
    const { url, key } = connect(args.instance);
    const data = await request(url, { method: 'DELETE', path: `/v1/users/invitations/${encodeURIComponent(id)}`, token: key });
    if (data?.revoked !== true) throw new ApiError('Die API hat den Widerruf nicht bestätigt. Mit invitations prüfen.', 0, { error: 'invalid_response' });
    return print(ctx, data, `✓ Einladung widerrufen ${data.id ?? id}`);
  }
  const { url, key } = connect(args.instance);
  const data = await request(url, { path: spec.path, token: key });
  if (command === 'users') {
    const rows = Array.isArray(data?.users) ? data.users : [];
    return print(ctx, data, rows.length ? `${table(rows.map((u) => ({ id: u.id, email: u.email ?? '', name: u.name ?? '', role: u.role ?? '', status: u.disabled ? 'gesperrt' : 'aktiv' })), ['id', 'email', 'name', 'role', 'status'])}\n\n${rows.length} Benutzer auf ${url}` : 'Keine Benutzer.');
  }
  const rows = Array.isArray(data?.invitations) ? data.invitations : [];
  return print(ctx, data, rows.length ? `${table(rows.map((i) => ({ id: i.id, email: i.email ?? '', role: i.role ?? '', expires: i.expires_at ?? '' })), ['id', 'email', 'role', 'expires'])}\n\n${rows.length} offene Einladung(en) auf ${url}` : 'Keine offenen Einladungen.');
}
