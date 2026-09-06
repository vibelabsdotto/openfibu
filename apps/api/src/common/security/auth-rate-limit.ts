import {
  HttpException,
  HttpStatus,
  Injectable,
  Optional,
} from '@nestjs/common';
import { createHash } from 'node:crypto';

interface Entry {
  failures: number[];
  lastSeen: number;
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
    this.maxIpFailures = Math.max(1, options?.maxIpFailures ?? 12);
    this.windowMs = Math.max(1, options?.windowMs ?? 60_000);
    this.maxEntries = Math.max(2, options?.maxEntries ?? 5_000);
  }
  check(key: string, now = Date.now(), ipKey?: string): boolean {
    return (
      (!ipKey || this.checkIdentity(ipKey, now, this.maxIpFailures)) &&
      this.checkIdentity(key, now, this.maxFailures)
    );
  }
  reserve(key: string, ipKey?: string): (success: boolean) => void {
    const now = Date.now();
    if (!this.check(key, now, ipKey)) throw new AuthRateLimitError();
    this.cleanup(now);
    const missing = new Set(
      [key, ...(ipKey ? [ipKey] : [])].filter((k) => !this.entries.has(k)),
    ).size;
    if (this.entries.size + missing > this.maxEntries)
      throw new AuthRateLimitError();
    this.recordFailure(key, now, ipKey);
    let completed = false;
    return (success) => {
      if (completed) return;
      completed = true;
      if (!success) return;
      this.recordSuccess(key);
      if (ipKey) {
        const entry = this.entries.get(ipKey);
        const index = entry?.failures.indexOf(now) ?? -1;
        if (entry && index >= 0) entry.failures.splice(index, 1);
        if (entry?.failures.length === 0) this.entries.delete(ipKey);
      }
    };
  }
  recordFailure(key: string, now = Date.now(), ipKey?: string): void {
    if (ipKey) this.pushFailure(ipKey, now);
    this.pushFailure(key, now);
  }
  recordSuccess(key: string): void {
    this.entries.delete(key);
  }
  private checkIdentity(key: string, now: number, limit: number): boolean {
    const entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= this.maxEntries) this.cleanup(now);
      return this.entries.size < this.maxEntries;
    }
    this.prune(entry, now);
    return entry.failures.length < limit;
  }
  private pushFailure(key: string, now: number): void {
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= this.maxEntries) this.cleanup(now);
      if (this.entries.size >= this.maxEntries) return;
      entry = { failures: [], lastSeen: now };
      this.entries.set(key, entry);
    }
    entry.lastSeen = now;
    this.prune(entry, now);
    // Calls normally come through reserve; cap even the direct API.
    if (entry.failures.length < Math.max(this.maxFailures, this.maxIpFailures))
      entry.failures.push(now);
  }
  cleanup(now = Date.now()): number {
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
  private prune(entry: Entry, now: number): void {
    while (entry.failures.length && entry.failures[0] < now - this.windowMs)
      entry.failures.shift();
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
