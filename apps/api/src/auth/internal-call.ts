import { AsyncLocalStorage } from 'node:async_hooks';
import type { AuthContext } from './auth.types';

/**
 * Identity of a call the API makes to its own routes on behalf of a caller it
 * has already authenticated (/mcp). It exists only in this process: no header
 * can set it. Role and scopes are still checked by the guard on every call.
 */
const calls = new AsyncLocalStorage<AuthContext>();

export function runInternalCall<T>(auth: AuthContext, fn: () => T): T {
  return calls.run(auth, fn);
}
export function internalCaller(): AuthContext | undefined {
  return calls.getStore();
}
