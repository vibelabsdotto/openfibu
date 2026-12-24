import { createContext, useContext } from "react"
import { authClient } from "@/lib/auth-client"
import type { CheckedSession } from "@/lib/server-auth"

/** Sign-in the server already confirmed for this page. */
export const CheckedSessionContext = createContext<CheckedSession | null>(null)

type LiveSession = {
  data: {
    user: { id: string; email: string; name: string; tenantId?: string; role?: string; disabled?: boolean }
    session: { id: string }
  } | null
  isPending: boolean
}

/**
 * The live session of this browser. Until its first answer arrives, the one the
 * server confirmed for this page counts, so pages do not wait for a second check.
 * A 401 empties the session. Any other failed check keeps the last answer.
 */
export function useSession(): LiveSession {
  const { data, isPending } = authClient.useSession()
  const checked = useContext(CheckedSessionContext)
  if (data || !isPending || !checked) return { data, isPending }
  const { user, owner } = checked
  return { data: { user: { ...user, tenantId: owner.tenantId }, session: { id: owner.sessionId } }, isPending: false }
}
