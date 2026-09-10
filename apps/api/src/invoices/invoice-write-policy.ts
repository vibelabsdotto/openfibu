import { ForbiddenException } from '@nestjs/common';
import type { AuthContext } from '../auth/auth.types';

/** Shared by invoice services and controllers without loading HTTP decorators. */
export function assertTaxSupplementWrite(auth: AuthContext): void {
  if (auth.role !== 'owner')
    throw new ForbiddenException({ error: 'owner_only' });
  if (
    auth.via === 'token' &&
    (!auth.scopes?.includes('write') || !auth.scopes.includes('admin'))
  )
    throw new ForbiddenException({ error: 'insufficient_scope' });
}
