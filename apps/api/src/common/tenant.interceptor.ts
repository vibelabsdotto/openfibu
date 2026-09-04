import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { runWithTenant, type TenantRole } from './tenant';

/**
 * Globaler Mandanten-Interceptor (P0-01): bettet jeden authentifizierten
 * Request in seinen Mandantenkontext ein. Services lesen ihn pro Query
 * (`tenantId()`) — keine Signatur-Weitergabe nötig. Öffentliche Routen
 * (health) laufen ohne Kontext; Services ohne Tenant werfen.
 */
@Injectable()
export class TenantInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<{
      auth?: { tenantId: string; email: string; role: TenantRole };
    }>();
    const auth = request.auth;
    if (!auth?.tenantId) return next.handle();
    return new Observable((subscriber) => {
      runWithTenant(
        { tenantId: auth.tenantId, email: auth.email, role: auth.role },
        () => next.handle().subscribe(subscriber),
      );
    });
  }
}
