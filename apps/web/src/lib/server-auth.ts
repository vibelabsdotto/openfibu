import { getRequestHeader } from "@tanstack/react-start/server"
import { signInStamp } from "../../sign-in-stamp.mjs"

export type SessionUser = { id: string; email: string; name: string; role?: string }
export type CheckedSession = {
  user: SessionUser
  scope: string
  /** Names the session cookie; the browser sends it along, see `lib/sign-in.ts`. */
  stamp: string
  owner: { userId: string; tenantId: string; sessionId: string }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

export async function getSession(): Promise<CheckedSession | null> {
  const cookie = getRequestHeader("cookie") ?? ""
  if (!cookie) return null

  try {
    const origin = new URL(process.env.API_URL || "http://localhost:3120").origin
    const response = await fetch(`${origin}/api/auth/get-session`, {
      headers: { cookie },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    })
    if (response.status === 401) return null
    if (!response.ok) throw new Error("Session service unavailable")
    const data: unknown = await response.json()
    if (!isRecord(data) || !isRecord(data.session) || !isRecord(data.user)) return null
    const user = data.user
    if (
      typeof user.id !== "string" ||
      !user.id ||
      typeof user.email !== "string" ||
      !user.email ||
      user.disabled === true
    )
      return null
    if (typeof user.tenantId !== "string" || !user.tenantId || typeof data.session.id !== "string" || !data.session.id)
      return null
    return {
      owner: { userId: user.id, tenantId: user.tenantId, sessionId: data.session.id },
      stamp: signInStamp(cookie),
      scope: JSON.stringify([user.id, user.tenantId, data.session.id]),
      user: {
        id: user.id,
        email: user.email,
        name: typeof user.name === "string" && user.name ? user.name : user.email,
        role: typeof user.role === "string" ? user.role : undefined,
      },
    }
  } catch {
    // A backend outage is not a logout. Never expose cookie/transport details.
    throw new Error("Anmeldung konnte nicht geprüft werden.")
  }
}

export async function getOnboardingState(): Promise<{ due: boolean; configured: boolean }> {
  const none = { due: false, configured: false }
  const cookie = getRequestHeader("cookie") ?? ""
  if (!cookie) return none
  try {
    const origin = new URL(process.env.API_URL || "http://localhost:3120").origin
    const response = await fetch(`${origin}/v1/company-profile`, {
      headers: { cookie },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) return none
    const data: unknown = await response.json()
    if (!isRecord(data)) return none
    return { due: data.onboarding_due === true, configured: Array.isArray(data.profiles) && data.profiles.length > 0 }
  } catch {
    // The setup is an offer: an unreachable answer must never block the app.
    return none
  }
}
