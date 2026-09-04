import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from './auth.decorator';
import { AuthService } from './auth.service';
import type { AuthenticatedRequest } from './auth.types';
import {
  AuthRateLimitError,
  AuthRateLimiter,
  authRateLimitKey,
  type AuthAttempt,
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

    // P2-01: Limiter VOR dem DB-Lookup — Key = IP + SHA-256 des Tokens.
    const key = authRateLimitKey(request, {
      bearer: String(request.headers?.['authorization'] ?? '').replace(/^Bearer\s+/i, ''),
      cookieHeader: String(request.headers?.['cookie'] ?? ''),
    });
    if (!this.limiter.check(key)) {
      throw new AuthRateLimitError();
    }

    const auth = await this.auth.authenticate(request);
    if (!auth) {
      this.limiter.recordFailure(key);
      throw new UnauthorizedException('unauthorized');
    }
    this.limiter.recordSuccess(key);
    request.auth = auth;
    return true;
  }
}