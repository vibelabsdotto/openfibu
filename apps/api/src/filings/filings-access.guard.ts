import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/auth.types';

/** Runs after the application's real authentication guard, not instead of it. */
@Injectable()
export class FilingsAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const auth = request.auth;
    if (!auth) throw new UnauthorizedException();
    const writing = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
    if (writing && auth.role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
    if (auth.via === 'token') {
      const required = writing
        ? (['write', 'admin'] as const)
        : (['read'] as const);
      if (required.some((scope) => !auth.scopes?.includes(scope))) {
        throw new ForbiddenException({ error: 'insufficient_scope' });
      }
    }
    return true;
  }
}
