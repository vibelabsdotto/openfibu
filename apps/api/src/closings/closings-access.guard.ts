import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/auth.types';
@Injectable()
export class ClosingsAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const auth = request.auth;
    if (!auth) throw new UnauthorizedException();
    const writing = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
    if (writing && auth.role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
    if (
      auth.via === 'token' &&
      (writing ? ['write', 'admin'] : ['read']).some(
        (s) => !auth.scopes?.includes(s as 'read' | 'write' | 'admin'),
      )
    )
      throw new ForbiddenException({ error: 'insufficient_scope' });
    return true;
  }
}
