import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { redactMessage, redactStackTrace } from './log-redaction';

/** Defined 5xx contract codes that reach the client unchanged. */
const PASSTHROUGH_5XX = new Set([
  'email_send_failed',
  'email_delivery_state_unknown',
  'email_not_configured',
]);
const SAFE_CODE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * Maps every error to the flat contract shape `{ error: string }`
 * (CONTRACT §4): unauthorized 401, not_found 404, bad_request 400,
 * conflict 409, unprocessable 422 (+ unknown_fields/valid_fields),
 * payload_too_large 413, rate_limited 429, internal_error 500.
 * Versandfehler mit eigenem Vertragstext (`email_send_failed` 500,
 * `email_delivery_state_unknown` 503, `email_not_configured` 501) und jeder
 * andere ausdrücklich definierte 501-Code passieren unverändert, damit die
 * Dialoge sie gezielt auflösen.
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
      status = 413;
    } else if (isBodyParserError(exception, 'entity.parse.failed')) {
      status = 400;
    }

    if (status === 413) {
      response.status(status).json({ error: 'payload_too_large' });
      return;
    }
    if (status === 429) {
      response.status(status).json({ error: 'rate_limited' });
      return;
    }
    const conflict = !(exception instanceof HttpException)
      ? monthlyGuardConflict(exception)
      : undefined;
    if (conflict) {
      response.status(409).json({ error: conflict });
      return;
    }
    if (status >= 500) {
      // Versandfehler mit Vertragstext (der Send-Dialog löst sie gezielt
      // auf) passieren unverändert — kein internal_error-Schleier.
      if (exception instanceof HttpException) {
        const raw = exception.getResponse();
        const code =
          typeof raw === 'object' && raw !== null && 'error' in raw
            ? (raw as { error?: unknown }).error
            : undefined;
        if (
          typeof code === 'string' &&
          (PASSTHROUGH_5XX.has(code) ||
            (status === 501 && SAFE_CODE.test(code)))
        ) {
          response.status(status).json({ error: code });
          return;
        }
      }
      // P2-06: 5xx-Log enthält nur METHOD + Pfad (KEINE Query — PII), und
      // der Stacktrace wird auf Secret-/PII-Muster redigiert. Stack bleibt
      // serverseitig vollständig erhalten.
      this.logger.error(
        redactMessage(request.method, routeTemplate(request)),
        exception instanceof Error
          ? redactStackTrace(exception.stack ?? '', exception.message)
          : 'non_error_exception',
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
      if (status === 401) {
        response.status(status).json({ error: 'unauthorized' });
        return;
      }
      if (status === 404) {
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
        status === 400 &&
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
      redactMessage(request.method, routeTemplate(request)),
      exception instanceof Error
        ? redactStackTrace(exception.stack ?? '', exception.message)
        : 'non_error_exception',
    );
    response.status(status).json({ error: 'internal_error' });
    return;
  }
}

/** Drizzle wraps trigger errors in `cause`. Translate only exact, public
 * domain codes; unknown constraints and SQL messages must remain opaque. */
function monthlyGuardConflict(error: unknown): string | undefined {
  const seen = new Set<object>();
  while (typeof error === 'object' && error !== null && !seen.has(error)) {
    seen.add(error);
    const pg = error as { code?: unknown; message?: unknown; cause?: unknown };
    if (
      pg.code === '23514' &&
      typeof pg.message === 'string' &&
      [
        'monthly_bank_already_allocated',
        'monthly_booking_immutable',
        'monthly_bank_evidence_immutable',
        'monthly_evidence_immutable',
      ].includes(pg.message)
    )
      return pg.message;
    error = pg.cause;
  }
  return undefined;
}

function routeTemplate(request: Request): string {
  const route: unknown = request.route;
  return typeof route === 'object' &&
    route !== null &&
    'path' in route &&
    typeof route.path === 'string'
    ? route.path
    : '[unmatched-route]';
}

function statusOf(exception: unknown): number {
  if (!(exception instanceof HttpException)) {
    return 500;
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
