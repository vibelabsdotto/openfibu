import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PATH_METADATA } from '@nestjs/common/constants';
import { assertTenantContext } from '../common/tenant';
import { IS_PUBLIC_KEY } from './auth.decorator';
import { AuthService } from './auth.service';
import { internalCaller } from './internal-call';
import type { AuthenticatedRequest } from './auth.types';
import {
  AuthRateLimiter,
  PARALLEL_LOOKUPS,
  authRateLimitIpKey,
  authRateLimitKey,
} from '../common/security/auth-rate-limit';

/**
 * Global guard (registered via APP_GUARD): authenticates every route unless
 * it is marked `@Public()`. Verification order per CONTRACT §3:
 * 1. Better-Auth session cookie,
 * 2. `Authorization: Bearer *** API token.
 *
 * P2-01: Vor dem DB-Lookup prüft ein In-Memory-Limiter (IP + Token-Hash),
 * ob Fehlversuchslimit überschritten ist — dann 429 ohne DB-Zugriff.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
    private readonly limiter: AuthRateLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    const auth = internalCaller(request) ?? (await this.authenticate(request));
    if (!auth) throw new UnauthorizedException('unauthorized');
    assertTenantContext(auth);
    const route = Reflect.getMetadata(PATH_METADATA, context.getClass()) as
      string | undefined;
    const ownerOnly = [
      'v1/users',
      'v1/periods',
      'v1/export',
      'v1/updates',
    ].includes(route ?? '');
    if (ownerOnly && auth.role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
    if (auth.via === 'token') {
      const scope = ['GET', 'HEAD', 'OPTIONS'].includes(request.method ?? 'GET')
        ? 'read'
        : 'write';
      if (
        !auth.scopes?.includes(scope) ||
        (ownerOnly && !auth.scopes.includes('admin'))
      ) {
        throw new ForbiddenException({ error: 'insufficient_scope' });
      }
      // POST v1/tokens: the service lets an owner token with admin mint a
      // token within its own scopes and lifetime (AuthService.createToken).
    }
    request.auth = auth;
    return true;
  }

  private async authenticate(request: AuthenticatedRequest) {
    // P2-01: Limiter VOR dem DB-Lookup — Identitäts-Key (SHA-256 des
    // präsentierten Tokens) plus IP-Flutzähler (fängt Random-Token-Flut).
    const bearer = String(request.headers?.['authorization'] ?? '').replace(
      /^Bearer\s+/i,
      '',
    );
    const key = authRateLimitKey(request, {
      bearer,
      cookieHeader: String(request.headers?.['cookie'] ?? ''),
    });
    const complete = this.limiter.reserve(key, {
      ipKey: authRateLimitIpKey(request),
      parallel: PARALLEL_LOOKUPS,
    });
    const auth = await this.auth.authenticate(request);
    complete(Boolean(auth));
    return auth;
  }
}
