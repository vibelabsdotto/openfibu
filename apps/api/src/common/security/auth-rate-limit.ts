import {
  CallHandler,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { createHash } from 'node:crypto';

/**
 * P2-01, Variante (a): In-Memory-Fail-Auth-Limit im AuthGuard-Pfad VOR dem
 * DB-Lookup.
 *
 * Problem: Der globale AuthGuard läuft vor dem ThrottlerGuard (APP_GUARD-
 * Reihenfolge in app.module.ts) und macht pro Request einen DB-Lookup —
 * auch für random/flutende Tokens. Ein Angreifer kann die DB mit ungültigen
 * Bearer-Tokens fluten.
 *
 * Lösung: Der AuthGuard prüft VOR jedem DB-Zugriff:
 * `sha256(ip + präsentiertes Token/Cookie)` → Fehlversuche pro Minute.
 * Über Limit → 429 ohne jeden DB-Zugriff. Nur Versuche unter dem Limit
 * erreichen die DB; erfolgreiche Auth löscht den Zähler.
 *
 * Design (bewusst leichtgewichtig, keine neuen Deps):
 * - Bounded Map (maxEntries) mit LFU-Eviction (kleinste remaining-Quota,
 *   Gleichstand → ältester lastSeen). Kein Memory-Leak trotz Spoofing.
 * - Gleitendes Fenster pro Eintrag (Timestamps-Array, prune beim Zugriff).
 * - IP: `x-forwarded-for` (erster Wert) → `x-real-ip` → `socket.remoteAddress`.
 * - Key enthält den SHA-256 des präsentierten Tokens, nie den Klartext.
 */

const DEFAULT_MAX_FAILURES = 10;
const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_ENTRIES = 5_000;

interface Entry {
  /** Timestamps der Fehlversuche im Fenster (ms epoch). */
  failures: number[];
  /** Letzter Zeitpunkt, an dem ein Versuch registriert wurde. */
  lastSeen: number;
}

export interface AuthRateLimitOptions {
  maxFailures?: number;
  windowMs?: number;
  maxEntries?: number;
}

export interface AuthAttempt {
  /** Roher Bearer-Wert aus dem Authorization-Header oder leer. */
  bearer?: string;
  /** Roher Cookie-Header — Identität via Hash des kompletten Strings. */
  cookieHeader?: string;
}

/** 429-Signal für den AuthGuard, wenn das Fehlversuchs-Limit erreicht ist. */
export class AuthRateLimitError extends HttpException {
  constructor() {
    super('rate_limited', HttpStatus.TOO_MANY_REQUESTS);
  }
}

@Injectable()
export class AuthRateLimiter {
  private readonly entries = new Map<string, Entry>();
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;

  constructor(options: AuthRateLimitOptions = {}) {
    this.maxFailures = Math.max(1, options.maxFailures ?? DEFAULT_MAX_FAILURES);
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  }

  /**
   * Prüft einen Authentifizierungsversuch.
   * Liefert true, wenn der Versuch die DB erreichen darf; false, wenn das
   * Fehlversuchs-Limit dieser Key-Identität im Fenster erreicht ist
   * (→ AuthGuard wirft 429 ohne DB-Zugriff).
   */
  check(key: string, now: number = Date.now()): boolean {
    const entry = this.entries.get(key);
    if (!entry) return true;
    this.pruneFailures(entry, now);
    entry.lastSeen = now;
    return entry.failures.length < this.maxFailures;
  }

  /** Fehlversuch registrieren (nach fehlgeschlagener Authentifizierung). */
  recordFailure(key: string, now: number = Date.now()): void {
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= this.maxEntries) this.evictWeakest(now);
      entry = { failures: [], lastSeen: now };
      this.entries.set(key, entry);
    }
    entry.lastSeen = now;
    this.pruneFailures(entry, now);
    entry.failures.push(now);
  }

  /** Erfolgreiche Authentifizierung: Zähler dieser Identität löschen. */
  recordSuccess(key: string): void {
    this.entries.delete(key);
  }

  /**
   * Räumt Einträge ab, deren Fenster komplett vergangen ist. Optional vom
   * Aufrufer (AuthGuard) periodisch; O(n) über die Map.
   */
  cleanup(now: number = Date.now()): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (now - entry.lastSeen > this.windowMs) {
        this.entries.delete(key);
        removed++;
      }
    }
    return removed;
  }

  get size(): number {
    return this.entries.size;
  }

  /**
   * LFU-Eviction: verwirft den Eintrag mit der kleinsten remaining-Quota
   * (maxFailures − Fehlversuche im Fenster); bei Gleichstand den ältesten.
   * Bounded Memory ohne Doppelstruktur.
   */
  private evictWeakest(now: number): void {
    let weakestKey: string | null = null;
    let weakestRemaining = Number.POSITIVE_INFINITY;
    let weakestLastSeen = Number.POSITIVE_INFINITY;
    for (const [key, entry] of this.entries) {
      this.pruneFailures(entry, now);
      const remaining = this.maxFailures - entry.failures.length;
      if (
        remaining < weakestRemaining ||
        (remaining === weakestRemaining && entry.lastSeen < weakestLastSeen)
      ) {
        weakestKey = key;
        weakestRemaining = remaining;
        weakestLastSeen = entry.lastSeen;
      }
    }
    if (weakestKey !== null) this.entries.delete(weakestKey);
  }

  private pruneFailures(entry: Entry, now: number): void {
    const cutoff = now - this.windowMs;
    while (entry.failures.length > 0 && entry.failures[0] < cutoff) {
      entry.failures.shift();
    }
  }
}

/**
 * Baut den Limit-Key aus Request-Merkmalen: IP + SHA-256 des präsentierten
 * Tokens (oder Cookie-Strings). Kein Klartext-Token im Speicher.
 */
export function authRateLimitKey(
  req: MinimalRequestLike,
  attempt: AuthAttempt,
): string {
  const ip = requestIp(req);
  const presented = attempt.bearer ?? attempt.cookieHeader ?? '';
  const digest = createHash('sha256').update(presented).digest('hex');
  return `${ip}:${digest}`;
}

/** Strukturelles Minimum aus Express-Request (leicht testbar). */
export interface MinimalRequestLike {
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}

/**
 * Client-IP: `x-forwarded-for` (erster Eintrag), sonst `x-real-ip`, sonst
 * `socket.remoteAddress`. Reverse-Proxy muss XFF setzen (Deployment-Hinweis
 * im Report).
 */
export function requestIp(req: MinimalRequestLike): string {
  const xff = req.headers['x-forwarded-for'];
  const first = Array.isArray(xff) ? xff[0] : xff;
  if (first !== undefined && first.trim() !== '') {
    return first.split(',')[0].trim();
  }
  const real = req.headers['x-real-ip'];
  const realFirst = Array.isArray(real) ? real[0] : real;
  if (realFirst !== undefined && realFirst.trim() !== '') {
    return realFirst.trim();
  }
  return req.socket?.remoteAddress ?? 'unknown';
}
