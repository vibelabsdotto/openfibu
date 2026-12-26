import {
  StreamableHTTPClientTransport,
  type OAuthClientProvider,
  type OAuthClientInformationMixed,
  type OAuthTokens,
} from '@modelcontextprotocol/client';
import { PASSWORD, startApi } from './app.testing';
import { connect } from './client.testing';

const CALLBACK = 'https://client.example/callback';

/** Remembers what an app remembers, and where it sent its user. */
class App implements OAuthClientProvider {
  readonly redirectUrl = CALLBACK;
  client?: OAuthClientInformationMixed;
  kept?: OAuthTokens;
  sent?: URL;
  private verifier = '';
  private discovery?: Awaited<
    ReturnType<NonNullable<OAuthClientProvider['discoveryState']>>
  >;
  get clientMetadata() {
    return {
      client_name: 'Beispiel-App',
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    };
  }
  state = () => 'state-1';
  clientInformation = () => this.client;
  saveClientInformation = (value: OAuthClientInformationMixed) => {
    this.client = value;
  };
  tokens = () => this.kept;
  saveTokens = (value: OAuthTokens) => {
    this.kept = value;
  };
  invalidateCredentials = () => {
    this.kept = undefined;
  };
  redirectToAuthorization = (url: URL) => {
    this.sent = url;
  };
  saveCodeVerifier = (value: string) => {
    this.verifier = value;
  };
  codeVerifier = () => this.verifier;
  discoveryState = () => this.discovery;
  saveDiscoveryState = (value: NonNullable<App['discovery']>) => {
    this.discovery = value;
  };
}

/** The login a real MCP client goes through, with the browser played by hand. */
describe('MCP over OAuth', () => {
  let api: Awaited<ReturnType<typeof startApi>>;
  beforeAll(async () => {
    api = await startApi();
  }, 60_000);
  afterAll(() => api?.close());

  /** What the pages /sign-in and /connect send; answers with the next address. */
  const post = async (path: string, body: object, cookie = '') => {
    const response = await fetch(`${api.baseURL}/api/auth${path}`, {
      method: 'POST',
      headers: {
        Origin: api.baseURL,
        'Content-Type': 'application/json',
        cookie,
      },
      body: JSON.stringify(body),
    });
    const { url, error } = (await response.json()) as {
      url?: string;
      error?: string;
    };
    return {
      status: response.status,
      error,
      url: url ? new URL(url, api.baseURL) : undefined,
      cookie: response.headers
        .getSetCookie()
        .map((entry) => entry.split(';')[0])
        .join('; '),
    };
  };
  const query = (url: URL | undefined) => url!.search.slice(1);

  /** Signs in and grants `scope`; the app holds its tokens afterwards. */
  const grant = async (app: App, email: string, scope: string) => {
    app.kept = undefined;
    await expect(connect(api.baseURL, app)).rejects.toThrow('Unauthorized');
    const asked = (await (await fetch(app.sent!)).json()) as { url: string };
    const page = new URL(asked.url, api.baseURL);
    expect(page.pathname).toBe('/sign-in');
    const signedIn = await post('/sign-in/email', {
      email,
      password: PASSWORD,
      oauth_query: query(page),
    });
    expect(signedIn.url?.pathname).toBe('/connect');
    const consent = await post(
      '/oauth2/consent',
      { accept: true, scope, oauth_query: query(signedIn.url) },
      signedIn.cookie,
    );
    expect(consent.url?.href).toMatch(/^https:\/\/client\.example\/callback\?/);
    const transport = new StreamableHTTPClientTransport(
      new URL(`${api.baseURL}/mcp`),
      { authProvider: app },
    );
    await transport.finishAuth(consent.url!.searchParams);
    return signedIn.cookie;
  };
  const rights = async (app: App) => {
    const mcp = await connect(api.baseURL, app);
    const { json } = await mcp.tool('overview');
    await mcp.close();
    return (json as { connection: { may: object } }).connection.may;
  };
  /** Closed for the app, and its refresh token opens nothing either. */
  const closed = async (app: App) => {
    app.sent = undefined;
    await expect(connect(api.baseURL, app)).rejects.toThrow();
    expect(app.sent).toBeInstanceOf(URL);
  };

  it('names an expired request, so the sign-in page does not blame the password', async () => {
    const { email } = await api.company();
    const answer = await post('/sign-in/email', {
      email,
      password: PASSWORD,
      oauth_query: 'client_id=a&exp=1&sig=a',
    });
    expect(answer).toMatchObject({ status: 400, error: 'invalid_signature' });
  });

  it('connects an app with the rights its user chose', async () => {
    const owner = await api.company();
    const app = new App();
    const cookie = await grant(app, owner.email, 'read write offline_access');
    expect(app.sent!.searchParams.get('scope')).toBe(
      'read write admin offline_access',
    );
    expect(await rights(app)).toEqual({
      read: true,
      write: true,
      admin: false,
    });

    // One row for the connection, listed and audited like a token.
    await rights(app);
    const list = (await (
      await fetch(`${api.baseURL}/v1/tokens`, {
        headers: { cookie, Origin: api.baseURL },
      })
    ).json()) as { tokens: { id: string; app: boolean; name: string }[] };
    expect(list.tokens).toEqual([
      expect.objectContaining({
        name: 'Beispiel-App',
        app: true,
        scopes: ['read', 'write'],
        expiresAt: null,
      }),
    ]);
    const audit = await api.db.pool.query(
      `SELECT count(*)::int AS n FROM audit_events WHERE action = 'token.create' AND entity_id = $1`,
      [list.tokens[0].id],
    );
    expect(audit.rows[0]).toEqual({ n: 1 });

    // Signing out of the browser does not disconnect the app.
    await post('/sign-out', {}, cookie);
    const before = app.kept!;
    app.kept = { ...before, access_token: 'a.b.c' };
    expect(await rights(app)).toEqual({
      read: true,
      write: true,
      admin: false,
    });
    expect(app.kept.access_token).not.toBe('a.b.c');
    expect(app.kept.refresh_token).not.toBe(before.refresh_token);

    // A new consent decides anew, for more and for less.
    await grant(app, owner.email, 'read write admin offline_access');
    expect(await rights(app)).toEqual({ read: true, write: true, admin: true });
    const strong = app.kept;
    await grant(app, owner.email, 'read offline_access');
    expect(await rights(app)).toEqual({
      read: true,
      write: false,
      admin: false,
    });
    app.kept = strong;
    expect(await rights(app)).toMatchObject({ write: false, admin: false });
  });

  it('ends with the disconnect button', async () => {
    const owner = await api.company();
    const app = new App();
    const cookie = await grant(app, owner.email, 'read write offline_access');
    await rights(app);
    const { rows } = await api.db.pool.query<{ id: string }>(
      'SELECT id FROM api_tokens WHERE tenant_id = $1',
      [owner.tenantId],
    );
    const revoked = await fetch(`${api.baseURL}/v1/tokens/${rows[0].id}`, {
      method: 'DELETE',
      headers: { cookie, Origin: api.baseURL },
    });
    expect(revoked.ok).toBe(true);
    await closed(app);
    // Connecting again is a new decision.
    await grant(app, owner.email, 'read');
    expect(await rights(app)).toMatchObject({ read: true, write: false });
  });

  it('never gives a member more than the role allows', async () => {
    const owner = await api.company();
    const app = new App();
    await grant(app, owner.email, 'read write admin offline_access');
    await api.db.pool.query(`UPDATE "user" SET role = 'member' WHERE id = $1`, [
      owner.userId,
    ]);
    expect(await rights(app)).toEqual({
      read: true,
      write: true,
      admin: false,
    });
    await api.db.pool.query(`UPDATE "user" SET disabled = true WHERE id = $1`, [
      owner.userId,
    ]);
    await expect(connect(api.baseURL, app)).rejects.toThrow();
  });

  it('gives nothing without consent', async () => {
    const owner = await api.company();
    const app = new App();
    await expect(connect(api.baseURL, app)).rejects.toThrow('Unauthorized');
    const asked = (await (await fetch(app.sent!)).json()) as { url: string };
    const signedIn = await post('/sign-in/email', {
      email: owner.email,
      password: PASSWORD,
      oauth_query: query(new URL(asked.url, api.baseURL)),
    });
    const changed = new URLSearchParams(query(signedIn.url));
    changed.set('redirect_uri', 'https://other.example/callback');
    const forged = await post(
      '/oauth2/consent',
      { accept: true, oauth_query: changed.toString() },
      signedIn.cookie,
    );
    expect(forged.status).toBeGreaterThanOrEqual(400);
    const denied = await post(
      '/oauth2/consent',
      { accept: false, oauth_query: query(signedIn.url) },
      signedIn.cookie,
    );
    expect(denied.url?.searchParams.get('error')).toBe('access_denied');
    // The session of the browser is no bearer token.
    const session = decodeURIComponent(signedIn.cookie.split('=')[1]);
    for (const bearer of [session, session.split('.')[0]])
      expect(
        (
          await fetch(`${api.baseURL}/mcp`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${bearer}` },
          })
        ).status,
      ).toBe(401);
    expect(
      (
        await fetch(`${api.baseURL}/mcp`, {
          method: 'POST',
          headers: { cookie: signedIn.cookie },
        })
      ).status,
    ).toBe(401);
  });
});
