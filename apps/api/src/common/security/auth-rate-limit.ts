import {
  HttpException,
  HttpStatus,
  Injectable,
  Optional,
} from '@nestjs/common';
import { createHash } from 'node:crypto';

interface Entry {
  failures: number[];
  /** Attempts without a result yet. They expire like failures do. */
  running: number[];
}
export interface AuthRateLimitOptions {
  maxFailures?: number;
  maxIpFailures?: number;
  windowMs?: number;
  maxEntries?: number;
}
export interface AuthAttempt {
  bearer?: string;
  cookieHeader?: string;
}
export class AuthRateLimitError extends HttpException {
  constructor() {
    super('rate_limited', HttpStatus.TOO_MANY_REQUESTS);
  }
}

/** How many requests with a session or API token may be checked at once, on
 * top of the failure limit. One page of the app loads many things in parallel. */
export const PARALLEL_LOOKUPS = 100;

/** Process-local admission and failed-auth budget. Reserve before any async work.
 * At capacity fail closed, never evict active blocked clients. Multi-replica
 * deployments still require a shared edge/auth limiter.
 */
@Injectable()
export class AuthRateLimiter {
  private readonly entries = new Map<string, Entry>();
  private readonly maxFailures: number;
  private readonly maxIpFailures: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;
  constructor(@Optional() options?: AuthRateLimitOptions) {
    this.maxFailures = Math.max(1, options?.maxFailures ?? 10);
    this.maxIpFailures = Math.max(1, options?.maxIpFailures ?? 60);
    this.windowMs = Math.max(1, options?.windowMs ?? 60_000);
    this.maxEntries = Math.max(2, options?.maxEntries ?? 5_000);
  }
  /**
   * Without `parallel` a running attempt counts like a failed one, so guessing
   * passwords at the same time gains nothing. Sessions and API tokens are too
   * long to guess: there only failures count, and `parallel` bounds the load.
   * A success gives back its own place and never clears earlier failures.
   */
  reserve(
    key: string,
    { ipKey, parallel = 0 }: { ipKey?: string; parallel?: number } = {},
  ): (success: boolean) => void {
    const now = Date.now();
    const limits = new Map([[key, this.maxFailures]]);
    if (ipKey) limits.set(ipKey, this.maxIpFailures);
    this.cleanup(now);
    let missing = 0;
    for (const [name, limit] of limits) {
      const entry = this.entries.get(name);
      if (!entry) missing++;
      else if (
        entry.failures.length >= limit ||
        entry.failures.length + entry.running.length >= limit + parallel
      )
        throw new AuthRateLimitError();
    }
    if (this.entries.size + missing > this.maxEntries)
      throw new AuthRateLimitError();
    for (const name of limits.keys()) this.entry(name).running.push(now);
    let completed = false;
    return (success) => {
      if (completed) return;
      completed = true;
      for (const name of limits.keys()) {
        const { failures, running } = this.entry(name);
        const index = running.indexOf(now);
        if (index >= 0) running.splice(index, 1);
        if (!success) failures.push(Date.now());
        if (!failures.length && !running.length) this.entries.delete(name);
      }
    };
  }
  get size(): number {
    return this.entries.size;
  }
  private entry(name: string): Entry {
    let entry = this.entries.get(name);
    if (!entry) {
      entry = { failures: [], running: [] };
      this.entries.set(name, entry);
    }
    return entry;
  }
  private cleanup(now: number): void {
    for (const [name, { failures, running }] of this.entries) {
      for (const times of [failures, running])
        while (times.length && times[0] < now - this.windowMs) times.shift();
      if (!failures.length && !running.length) this.entries.delete(name);
    }
  }
}
export function authRateLimitKey(
  _req: MinimalRequestLike,
  attempt: AuthAttempt,
): string {
  return createHash('sha256')
    .update(attempt.cookieHeader || attempt.bearer || '')
    .digest('hex');
}
export function authRateLimitIpKey(req: MinimalRequestLike): string {
  return `ip:${requestIp(req)}`;
}
export interface MinimalRequestLike {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}
/** Express resolves req.ip using the configured trusted proxy CIDRs. Never
 * interpret X-Forwarded-For / X-Real-IP ourselves. Default trusts no proxies. */
export function requestIp(req: MinimalRequestLike): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}
