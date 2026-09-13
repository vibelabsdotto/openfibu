import {
  ArgumentsHost,
  CallHandler,
  Catch,
  ExceptionFilter,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import type { Response } from 'express';
import type { Observable } from 'rxjs';
import { bankingErrorCode } from './banking.diagnostics';

/** Do not send operations/challenges to HTTP caches or raw SQL/adapter errors to logs. */
@Injectable()
export class BankingNoStore implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    context
      .switchToHttp()
      .getResponse<Response>()
      .setHeader('Cache-Control', 'no-store');
    return next.handle();
  }
}
@Catch()
export class BankingErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(BankingErrorFilter.name);

  private diagnostic(exception: unknown, status: number) {
    this.logger.warn({
      event: 'banking.http_failed',
      stage: 'http_request',
      http_status: status,
      error_code: bankingErrorCode(exception),
    });
  }
  catch(exception: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    response.setHeader('Cache-Control', 'no-store');
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      this.diagnostic(exception, status);
      const body = exception.getResponse();
      if (
        typeof body === 'object' &&
        body !== null &&
        'error' in body &&
        typeof body.error === 'string'
      ) {
        response.status(status).json({
          error: body.error,
          ...('message' in body && typeof body.message === 'string'
            ? { message: body.message }
            : {}),
        });
      } else
        response.status(status).json({
          error:
            status === 401
              ? 'unauthorized'
              : status === 403
                ? 'forbidden'
                : 'bank_action_failed',
        });
      return;
    }
    const seen = new Set<object>();
    let current = exception;
    while (
      typeof current === 'object' &&
      current !== null &&
      !seen.has(current)
    ) {
      seen.add(current);
      const error = current as { code?: unknown; cause?: unknown };
      if (
        ['23505', '23503', '23514', '40001', '40P01'].includes(
          String(error.code),
        )
      ) {
        this.diagnostic(exception, 409);
        response.status(409).json({
          error: 'banking_conflict',
          message:
            'Die Daten wurden inzwischen geändert oder die Übernahme ist nicht zulässig.',
        });
        return;
      }
      current = error.cause;
    }
    this.diagnostic(exception, 500);
    response.status(500).json({
      error: 'banking_internal_error',
      message: 'Die Bankaktion konnte nicht abgeschlossen werden.',
    });
  }
}
