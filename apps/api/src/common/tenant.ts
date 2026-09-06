import { ForbiddenException } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';

export type TenantRole = 'owner' | 'member';

/** Wer handelt in welchem Mandanten — gesetzt pro Request (Interceptor). */
export interface TenantContext {
  tenantId: string;
  email: string;
  role: TenantRole;
}

const storage = new AsyncLocalStorage<TenantContext>();

/** Führt `fn` im Mandantenkontext aus (Request-Interceptor, Tests). */
export function runWithTenant<T>(ctx: TenantContext, fn: () => T): T {
  assertTenantContext(ctx);
  return storage.run(Object.freeze({ ...ctx }), fn);
}

export function assertTenantContext(ctx: TenantContext): void {
  if (
    !ctx?.tenantId?.trim() ||
    !ctx.email?.trim() ||
    !['owner', 'member'].includes(ctx.role)
  ) {
    throw new ForbiddenException({ error: 'invalid_tenant_context' });
  }
}

/**
 * Aktueller Kontext — wirft ohne Context (deny by default, P0-01).
 * Services rufen das pro Query auf, nicht pro Request.
 */
export function currentTenant(): TenantContext {
  const ctx = storage.getStore();
  if (!ctx) {
    throw new ForbiddenException({ error: 'no_tenant_context' });
  }
  return ctx;
}

/** Kurzform für Query-Filter. */
export function tenantId(): string {
  return currentTenant().tenantId;
}
