import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { redactMessage, redactStackTrace, redactText } from './log-redaction';

/**
 * Maps every error to the flat contract shape `{ error: string }`
 * (CONTRACT §4): unauthorized 401, not_found 404, bad_request 400,
 * conflict 409, unprocessable 422 (+ unknown_fields/valid_fields),
 * payload_too_large 413, rate_limited 429, internal_error 500.
 * Body-parser failures are mapped to client errors — never raw V8
 * messages, never 500 for client mistakes.
 *
 * 400/409 carry the service's descriptive message; 401/404 normalize
 * to their codes so no framework body leaks through.
 */
@Catch()
export class FlatErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(FlatErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const request = host.switchToHttp().getRequest<Request>();
    let status = statusOf(exception);
    // Raw body-parser errors carry their own HTTP status but are NOT
    // HttpExceptions — statusOf() would report 500 for them.
    if (isBodyParserError(exception, 'entity.too.large')) {
      status = HttpStatus.PAYLOAD_TOO_LARGE;
    } else if (isBodyParserError(exception, 'entity.parse.failed')) {
      status = HttpStatus.BAD_REQUEST;
    }

    if (status === HttpStatus.PAYLOAD_TOO_LARGE) {
      response.status(status).json({ error: 'payload_too_large' });
      return;
    }
    if (status === HttpStatus.TOO_MANY_REQUESTS) {
      response.status(status).json({ error: 'rate_limited' });
      return;
    }
    if (status >= 500) {
      // P2-06: 5xx-Log enthält nur METHOD + Pfad (KEINE Query — PII), und
      // der Stacktrace wird auf Secret-/PII-Muster redigiert. Stack bleibt
      // serverseitig vollständig erhalten.
      this.logger.error(
        redactMessage(request.method, request.originalUrl ?? ''),
        exception instanceof Error
          ? redactStackTrace(exception.stack ?? '')
          : redactText(String(exception)),
      );
      response.status(status).json({ error: 'internal_error' });
      return;
    }
    if (exception instanceof HttpException) {
      const raw = exception.getResponse();
      // ValidationPipe failures (array message) → generic client code.
      if (
        typeof raw === 'object' &&
        raw !== null &&
        Array.isArray((raw as { message?: unknown }).message)
      ) {
        response.status(status).json({ error: 'bad_request' });
        return;
      }
      // 401/404 normalize to contract codes BEFORE the passthrough below —
      // Nest's default bodies already contain an `error` key and would
      // otherwise leak through.
      if (status === HttpStatus.UNAUTHORIZED) {
        response.status(status).json({ error: 'unauthorized' });
        return;
      }
      if (status === HttpStatus.NOT_FOUND) {
        response.status(status).json({ error: 'not_found' });
        return;
      }
      // Structured contract bodies (422 unknown-fields) pass through as-is.
      if (typeof raw === 'object' && raw !== null && 'error' in raw) {
        response.status(status).json(raw);
        return;
      }
      const message = typeof raw === 'string' ? raw : undefined;
      if (
        status === HttpStatus.BAD_REQUEST &&
        exception instanceof BadRequestException &&
        message !== undefined &&
        isJsonParseMessage(message)
      ) {
        response.status(status).json({ error: 'invalid_json' });
        return;
      }
      response.status(status).json({ error: message ?? 'request_failed' });
      return;
    }
    // P2-06: Redaktion wie im 5xx-Zweig oben.
    this.logger.error(
      redactMessage(request.method, request.originalUrl ?? ''),
      exception instanceof Error
        ? redactStackTrace(exception.stack ?? '')
        : redactText(String(exception)),
    );
    response.status(status).json({ error: 'internal_error' });
    return;
  }
}

/** Backwards-compatible alias (vibe-crm name). */
export const JsonExceptionFilter = FlatErrorFilter;

function statusOf(exception: unknown): number {
  if (!(exception instanceof HttpException)) {
    return HttpStatus.INTERNAL_SERVER_ERROR;
  }
  return exception.getStatus();
}

function isBodyParserError(exception: unknown, type: string): boolean {
  if (typeof exception !== 'object' || exception === null) return false;
  const candidate = exception as {
    type?: unknown;
    expose?: boolean;
    statusCode?: number;
  };
  return candidate.type === type && candidate.expose === true;
}

function isJsonParseMessage(message: string): boolean {
  return (
    message.includes('Unexpected token') ||
    message.includes('Expected property name') ||
    message.includes('Bad control character in string literal')
  );
}
