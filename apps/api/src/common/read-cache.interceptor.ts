import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Response } from 'express';
import { finalize, firstValueFrom, from, type Observable, tap } from 'rxjs';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { DatabaseService } from '../database/database.service';
import { CACHED_READS, clockPart, ReadCache } from './read-cache';
import { currentTenant, runWithTenant, type TenantContext } from './tenant';

/** From here on a read is worth computing before it is asked for again. */
const HEAVY_MS = 40;
const RECENT_MS = 15 * 60_000;
const RECENT_READS = 8;
const RECENT_USERS = 50;
/** Writes of one action arrive together; only the last one starts the reads. */
const QUIET_MS = 300;

interface HeavyRead {
  key: (snapshot: string) => string;
  read: () => Promise<unknown>;
  usedAt: number;
}
interface RecentReads {
  tenant: TenantContext;
  reads: Map<string, HeavyRead>;
  timer?: NodeJS.Timeout;
}

/**
 * Answers a repeated read from memory as long as nothing was written.
 *
 * `pg_current_snapshot()` changes with every committed write. It is read before
 * the computation: a result that already contains a later write is then filed
 * under a snapshot nobody will ask for again. A user who saved something always
 * sees it with the next read. Sign-in, role and token scope are checked by the
 * guard on every request, before this interceptor runs.
 */
@Injectable()
export class ReadCacheInterceptor implements NestInterceptor {
  private readonly cache = new ReadCache();
  private readonly recent = new Map<string, RecentReads>();
  private active = 0;

  constructor(private readonly database: DatabaseService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<AuthenticatedRequest>();
    this.active++;
    const done = finalize<unknown>(() => this.active--);
    if (!request.auth) return next.handle().pipe(done);
    const user = JSON.stringify([
      request.auth.tenantId,
      request.auth.email,
      request.auth.role,
      request.auth.tokenId ?? null,
    ]);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method))
      return next.handle().pipe(done, tap({ complete: () => this.warm(user) }));
    const route = (request.route as { path?: string } | undefined)?.path ?? '';
    if (request.method !== 'GET' || !CACHED_READS.has(route))
      return next.handle().pipe(done);
    return from(
      this.answer(user, route, request.originalUrl, http.getResponse(), () =>
        firstValueFrom(next.handle()),
      ),
    ).pipe(done);
  }

  private async answer(
    user: string,
    route: string,
    url: string,
    response: Response,
    read: () => Promise<unknown>,
  ): Promise<string> {
    const key = (snapshot: string) =>
      `${snapshot} ${clockPart(route)} ${user} ${url}`;
    const wanted = key(await this.snapshot());
    let body = this.cache.get(wanted);
    if (body) this.used(user, url);
    else {
      const started = performance.now();
      body = await this.cache.compute(wanted, read);
      if (performance.now() - started >= HEAVY_MS)
        this.remember(user, url, { key, read, usedAt: Date.now() });
    }
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'private, no-cache');
    response.setHeader('ETag', body.etag);
    (response.locals as { cachedBody?: unknown }).cachedBody = body;
    return body.json;
  }

  private async snapshot(): Promise<string> {
    const result = await this.database.db.execute<{ snapshot: string }>(
      sql`select pg_current_snapshot()::text as snapshot`,
    );
    return result.rows[0].snapshot;
  }

  private used(user: string, url: string): void {
    const read = this.recent.get(user)?.reads.get(url);
    if (read) read.usedAt = Date.now();
  }

  private remember(user: string, url: string, read: HeavyRead): void {
    const entry = this.recent.get(user) ?? {
      tenant: currentTenant(),
      reads: new Map<string, HeavyRead>(),
    };
    this.recent.delete(user);
    this.recent.set(user, entry);
    entry.reads.delete(url);
    entry.reads.set(url, read);
    dropOldest(entry.reads, RECENT_READS);
    dropOldest(this.recent, RECENT_USERS);
  }

  /** After a write, the heavy views this user had open are computed again. */
  private warm(user: string): void {
    const entry = this.recent.get(user);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      void runWithTenant(entry.tenant, () => this.recompute(entry)).catch(
        () => undefined, // The next request computes it and reports the error.
      );
    }, QUIET_MS);
    entry.timer.unref();
  }

  private async recompute(entry: RecentReads): Promise<void> {
    const timer = entry.timer;
    const reads = [...entry.reads].sort(([, a], [, b]) => b.usedAt - a.usedAt);
    for (const [url, read] of reads) {
      if (Date.now() - read.usedAt > RECENT_MS) {
        entry.reads.delete(url);
        continue;
      }
      // Requests of users go first.
      while (this.active > 0)
        await new Promise((resolve) => setTimeout(resolve, 50));
      // A newer write starts its own round.
      if (entry.timer !== timer) return;
      const key = read.key(await this.snapshot());
      if (!this.cache.get(key)) await this.cache.compute(key, read.read);
    }
  }
}

function dropOldest(map: Map<string, unknown>, limit: number): void {
  for (const key of map.keys()) {
    if (map.size <= limit) return;
    map.delete(key);
  }
}
