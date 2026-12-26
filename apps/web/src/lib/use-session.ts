import { createContext, useContext, useMemo } from "react"
import type { CheckedSession } from "@/lib/server-auth"

/** Sign-in the server confirmed. `_app` checks it again on every page change and starts over when it changed. */
export const CheckedSessionContext = createContext<CheckedSession | null>(null)

type LiveSession = {
  data: {
    user: { id: string; email: string; name: string; tenantId?: string; role?: string; disabled?: boolean }
    session: { id: string }
  } | null
  isPending: boolean
}

/** The sign-in of this page. Every request carries it, and the gateway refuses it for any other session. */
export function useSession(): LiveSession {
  const checked = useContext(CheckedSessionContext)
  return useMemo(() => ({
    data: checked && { user: { ...checked.user, tenantId: checked.owner.tenantId }, session: { id: checked.owner.sessionId } },
    isPending: false,
  }), [checked])
}

export type SessionOwner = { userId: string; tenantId: string; sessionId: string }
/** The confirmed sign-in of this page. Only inside `_app`, where there always is one. */
export function useSignedIn(): SessionOwner {
  const { userId, tenantId, sessionId } = useContext(CheckedSessionContext)?.owner ?? { userId: "", tenantId: "", sessionId: "" }
  return useMemo(() => ({ userId, tenantId, sessionId }), [userId, tenantId, sessionId])
}
/** The confirmed owner of all data on this page; the same object as long as the sign-in stays the same. */
export function useOwner(expectedUserId: string): SessionOwner | null {
  const { userId, tenantId, sessionId } = useContext(CheckedSessionContext)?.owner ?? {}
  return useMemo(
    () => (userId && tenantId && sessionId && userId === expectedUserId ? { userId, tenantId, sessionId } : null),
    [userId, tenantId, sessionId, expectedUserId],
  )
}
