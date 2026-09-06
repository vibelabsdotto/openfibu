import {
  Injectable,
  NestMiddleware,
  UnauthorizedException,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

export const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Origin/Referer-Prüfung für session-authentifizierte Schreibzugriffe (P2-03).
 *
 * Hintergrund: Browser senden bei Cross-Site-Form-POSTs das Session-Cookie
 * mit (SameSite=Lax erlaubt Top-Level-Form-POSTs), ohne dass CORS greift.
 * Der Nest-Router sieht nur "gültige Session", nicht "gültige Session von
 * unserer Origin". Diese Middleware schließt die Lücke: Bei POST/PUT/PATCH/
 * DELETE ohne Bearer muss Origin oder Referer in der CORS_ORIGIN-Allowlist
 * liegen.
 *
 * Kontrakt:
 * - Nur POST/PUT/PATCH/DELETE betroffen (Safe Methods: GET/HEAD/OPTIONS).
 * - Bearer-Requests sind CSRF-unanfällig (Angreifer kann den Header nicht
 *   fremdsetzten) → ausgenommen. CLI und E2E-Tests bleiben funktionsfähig.
 * - Origin vorhanden: muss exakt in der Allowlist stehen, sonst 401.
 * - Nur Referer vorhanden: dessen Origin muss in der Allowlist stehen,
 *   sonst 401.
 * - Weder Origin noch Referer (Non-Browser-Client ohne Bearer): 401 —
 *   CSRF-sicherer Default; Same-Origin-Browser senden Origin immer mit.
 * - /api/auth/* und /health sind ausgenommen (Better Auth hat eigene
 *   CSRF-Verteidigung; Health ist read-only public).
 *
 * Registrierung: main.ts, NACH Better-Auth-Middleware, VOR dem Nest-Router.
 * Wirft 401 (nicht 403): der FlatErrorFilter normalisiert 401 ohnehin zu
 * `{ error: 'unauthorized' }` — konsistent mit fehlender Authentisierung.
 */
@Injectable()
export class OriginGuardMiddleware implements NestMiddleware {
  constructor(private readonly allowedOrigins: readonly string[]) {}

  use(req: Request, _res: Response, next: NextFunction): void {
    if (!UNSAFE_METHODS.has(req.method)) {
      next();
      return;
    }
    if (
      !req.headers.cookie &&
      /^Bearer va_[0-9a-f]{48}$/.test(req.headers.authorization ?? '')
    ) {
      next();
      return;
    }

    const origin = firstHeader(req, 'origin');
    const referer = firstHeader(req, 'referer');
    const allowed = this.allowedOrigins;
    if (origin) {
      if (allowed.includes(origin)) {
        next();
        return;
      }
      throw new UnauthorizedException('unauthorized');
    }
    if (referer) {
      const refOrigin = extractOrigin(referer);
      if (refOrigin !== null && allowed.includes(refOrigin)) {
        next();
        return;
      }
      throw new UnauthorizedException('unauthorized');
    }
    // Kein Origin, kein Referer → Non-Browser-Client ohne Bearer.
    // CSRF-sicherer Default: Session-Cookie-Schreibzugriffe ohne
    // Origin-Nachweis werden abgewiesen.
    throw new UnauthorizedException('unauthorized');
  }
}

/** Erster Wert eines (ggf. wiederholten) Headers. */
function firstHeader(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  if (Array.isArray(value)) {
    if (value.length !== 1) throw new UnauthorizedException('unauthorized');
    return value[0];
  }
  return value;
}

/**
 * Extrahiert `scheme://host[:port]` aus einer Referer-URL; null bei
 * unparsbaren/relativen Werten (→ Abweisung, nie still durchlassen).
 */
export function extractOrigin(referer: string): string | null {
  try {
    const url = new URL(referer);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}
