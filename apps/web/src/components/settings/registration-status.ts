
export type RegistrationStatus = {
  firstUserAvailable: boolean
  registrationOpen: boolean
  /** Hosted operation: a sign-up creates its own company. */
  companySignUp: boolean
  /** Mail is configured, so "Passwort vergessen?" can send a link. */
  passwordReset: boolean
}

/** Reads the public account status. Returns null when the API is unreachable. */
export async function loadRegistrationStatus(): Promise<RegistrationStatus | null> {
  try {
    const origin = new URL(process.env.API_URL || "http://localhost:3120").origin
    const response = await fetch(`${origin}/v1/users/status`, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) return null
    const data: unknown = await response.json()
    if (typeof data !== "object" || data === null) return null
    const value = data as Record<string, unknown>
    if (typeof value.firstUserAvailable !== "boolean" || typeof value.registrationOpen !== "boolean") return null
    return {
      firstUserAvailable: value.firstUserAvailable,
      registrationOpen: value.registrationOpen,
      companySignUp: value.companySignUp === true,
      // Older APIs omit the field: no reset link then.
      passwordReset: value.passwordReset === true,
    }
  } catch {
    // A missing or failing status endpoint must not block the auth pages.
    return null
  }
}
