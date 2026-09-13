import { Request } from 'express';
import type { TenantRole } from '../common/tenant';

/**
 * Identität eines Requests (CONTRACT §1): Session oder API-Token,
 * immer an genau einen Mandanten gebunden (P0-01). `role` steuert
 * Verwaltungsrechte (Benutzer, fremde Token, Periodensperren);
 * Fachdaten-CRUD steht jedem aktiven Mitglied zu.
 */
export type TokenScope = 'read' | 'write' | 'admin';

export interface AuthContext {
  userId?: string;
  /** Actual verified Better Auth session ID, never a client header. */
  sessionId?: string;
  tokenId?: string;
  scopes?: TokenScope[];
  email: string;
  via: 'session' | 'token';
  tenantId: string;
  role: TenantRole;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthContext;
}
