import { toNodeHandler } from '@modelcontextprotocol/node';
import {
  createMcpHandler,
  type McpHttpHandler,
} from '@modelcontextprotocol/server';
import { requireMcpAuth } from '@better-auth/mcp';
import {
  All,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Logger,
  type OnModuleDestroy,
  Param,
  PayloadTooLargeException,
  Put,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request as HttpRequest, Response as HttpResponse } from 'express';
import type { Auth } from '../auth/auth';
import { AuthProviderToken } from '../auth/auth.constants';
import { Public } from '../auth/auth.decorator';
import {
  API_TOKEN_PATTERN,
  AuthService,
  TOKEN_SCOPES,
} from '../auth/auth.service';
import type { AuthContext } from '../auth/auth.types';
import {
  AuthRateLimiter,
  PARALLEL_LOOKUPS,
  authRateLimitIpKey,
  authRateLimitKey,
  requestIp,
} from '../common/security/auth-rate-limit';
import { productVersion } from '../banking/banking.validation';
import { McpApi, type Caller } from './api';
import { readLink } from './links';
import { mcpAddress, oauthResource } from './oauth';
import { McpRequests } from './requests';
import { buildServer, runOnce, type ToolContext } from './tools';

/** The largest upload route takes 10 MB; base64 adds a third. */
const MAX_MESSAGE = 15 * 1024 * 1024;
const MAX_UPLOAD = 11 * 1024 * 1024;

/**
 * MCP over HTTP, one request per call and nothing kept between them. Accepts
 * an API token or the access token of an app connected over OAuth, never the
 * session cookie.
 */
@Public()
@Controller('mcp')
export class McpController implements OnModuleDestroy {
  private readonly logger = new Logger('Mcp');
  private readonly handler: McpHttpHandler;
  private readonly secret: string;
  private readonly resource?: string;
  private readonly address?: string;

  constructor(
    private readonly api: McpApi,
    private readonly requests: McpRequests,
    private readonly users: AuthService,
    private readonly limiter: AuthRateLimiter,
    @Inject(AuthProviderToken) private readonly auth: Auth,
    config: ConfigService,
  ) {
    const baseURL = config.get<string>('BETTER_AUTH_URL');
    this.secret = config.getOrThrow<string>('BETTER_AUTH_SECRET');
    this.resource = oauthResource(baseURL);
    this.address = mcpAddress(baseURL);
    this.handler = createMcpHandler(
      ({ authInfo }) => buildServer(authInfo?.extra?.context as ToolContext),
      {
        maxRequestBodySize: MAX_MESSAGE,
        // Messages may quote the request; the log gets none of it.
        onerror: () => this.logger.warn('mcp_request_rejected'),
      },
    );
  }
  onModuleDestroy() {
    return this.handler.close();
  }

  @All()
  async serve(@Req() req: HttpRequest, @Res() res: HttpResponse) {
    const caller = await this.authenticate(req, res);
    if (!caller) return;
    const context: ToolContext = {
      ...this.shared(caller),
      address: this.publicAddress(req),
      secret: this.secret,
      version: productVersion(),
    };
    const authInfo = {
      token: '',
      clientId: caller.auth.tokenId ?? '',
      scopes: caller.auth.scopes ?? [],
      extra: { context },
    };
    res.setHeader('Cache-Control', 'no-store');
    await toNodeHandler(
      {
        fetch: (request, options) =>
          this.handler.fetch(request, { ...options, authInfo }),
      },
      {
        maxRequestBodySize: MAX_MESSAGE,
        onerror: () => this.logger.error('mcp_request_failed'),
      },
    )(req, res);
  }

  @Get('files/:link')
  async file(
    @Param('link') signed: string,
    @Req() req: HttpRequest,
    @Res() res: HttpResponse,
  ) {
    const { link, caller } = await this.open(signed, 'file', req);
    const fn = this.api.catalogue.functions.get(link.function);
    if (fn?.effect !== 'read') throw new ForbiddenException();
    const answer = await this.api.call(caller, fn, link.arguments);
    res.status(answer.status);
    res.setHeader('Content-Type', answer.type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (answer.status < 400)
      res.attachment(answer.filename ?? fn.name.replace('.', '-'));
    res.setHeader('Content-Type', answer.type);
    res.end(answer.bytes);
  }

  @Put('uploads/:link')
  async upload(
    @Param('link') signed: string,
    @Req() req: HttpRequest,
    @Res() res: HttpResponse,
  ) {
    const { link, caller } = await this.open(signed, 'upload', req);
    const fn = this.api.catalogue.functions.get(link.function);
    if (!fn?.upload || !link.requestId || !link.filename)
      throw new ForbiddenException();
    const bytes = await body(req);
    const answer = await runOnce(
      this.shared(caller),
      fn,
      link.arguments,
      link.requestId,
      { filename: link.filename, bytes },
    );
    res.setHeader('Cache-Control', 'no-store');
    res.status(answer.status).json(answer.body);
  }

  private shared(caller: Caller) {
    return { api: this.api, requests: this.requests, caller };
  }
  private publicAddress(req: HttpRequest): string {
    return this.address ?? `${req.protocol}://${req.get('host')}/mcp`;
  }

  /** The link names a connection; whether it is still valid is asked now. */
  private async open(
    signed: string,
    kind: 'file' | 'upload',
    req: HttpRequest,
  ) {
    const ip = authRateLimitIpKey(req);
    const complete = this.limiter.reserve(`mcp-link:${ip}`, { ipKey: ip });
    const link = readLink(signed, kind, this.secret);
    const auth = link && (await this.users.tokenById(link.tokenId));
    complete(Boolean(auth));
    if (!link || !auth) throw new UnauthorizedException('unauthorized');
    return { link, caller: { auth, ip: requestIp(req) } };
  }

  private async authenticate(
    req: HttpRequest,
    res: HttpResponse,
  ): Promise<Caller | undefined> {
    const bearer = /^Bearer (.+)$/i.exec(req.get('authorization') ?? '')?.[1];
    if (!bearer) {
      await this.refuse(req, res);
      return undefined;
    }
    const auth = API_TOKEN_PATTERN.test(bearer)
      ? await this.apiToken(req, bearer)
      : await this.connection(bearer);
    if (auth) return { auth, ip: requestIp(req) };
    await this.refuse(req, res);
    return undefined;
  }

  private async apiToken(req: HttpRequest, bearer: string) {
    const complete = this.limiter.reserve(authRateLimitKey(req, { bearer }), {
      ipKey: authRateLimitIpKey(req),
      parallel: PARALLEL_LOOKUPS,
    });
    const auth = await this.users.authenticateApiToken(bearer);
    complete(Boolean(auth));
    return auth;
  }

  /** Signed and short-lived: an expired one is routine, not a guess. */
  private async connection(bearer: string): Promise<AuthContext | null> {
    let found: AuthContext | null = null;
    await this.verified(bearer, async ({ sub, azp, scope }) => {
      if (typeof sub === 'string' && typeof azp === 'string')
        found = await this.users.connection(
          sub,
          azp,
          typeof scope === 'string' ? scope.split(' ') : [],
        );
    });
    return found;
  }

  /** Better Auth checks signature, issuer, audience and expiry. */
  private verified(
    bearer: string | undefined,
    accept: (claims: Record<string, unknown>) => Promise<void>,
  ): Promise<Response | undefined> {
    if (!this.resource) return Promise.resolve(undefined);
    return requireMcpAuth(
      // Its type does not know our verification settings, which it never reads.
      this.auth as unknown as Parameters<typeof requireMcpAuth>[0],
      async (_request, claims) => {
        await accept(claims);
        return new Response(null, { status: 204 });
      },
      { resource: this.resource, challengeScopes: TOKEN_SCOPES },
    )(
      new Request(this.resource, {
        method: 'POST',
        headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
      }),
    );
  }

  /** 401 that tells an OAuth client where to log in. */
  private async refuse(req: HttpRequest, res: HttpResponse) {
    req.resume();
    const challenge = await this.verified(undefined, () => Promise.resolve());
    res.setHeader(
      'WWW-Authenticate',
      challenge?.headers.get('www-authenticate') ?? 'Bearer',
    );
    res.status(401).json({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32001,
        message: this.resource
          ? 'Nicht angemeldet. Mit OAuth verbinden oder einen API-Token als Bearer senden.'
          : 'Nicht angemeldet. API-Token als Bearer senden.',
      },
    });
  }
}

async function body(req: HttpRequest): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = Number(req.get('content-length') ?? 0);
  if (size > MAX_UPLOAD) throw new PayloadTooLargeException();
  size = 0;
  // Leaving the loop must not destroy the connection: the answer needs it.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const part = chunk as Buffer;
    size += part.length;
    if (size > MAX_UPLOAD) throw new PayloadTooLargeException();
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}
