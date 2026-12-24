import { createServerFn } from "@tanstack/react-start"
import type { useRouter } from "@tanstack/react-router"
import { getSession } from "./server-auth"
import { loadRegistrationStatus } from "@/components/settings/registration-status"

/** Loads the signed-in user again, for example after a changed name. */
export function reloadSession(router: ReturnType<typeof useRouter>) {
  router.options.context.verified.current = null
  return router.invalidate()
}

export const sessionCheck = createServerFn({ method: "GET" }).handler(async () => {
  try {
    return { session: await getSession(), unavailable: false }
  } catch {
    return { session: null, unavailable: true }
  }
})
export const registrationStatus = createServerFn({ method: "GET" }).handler(async () => loadRegistrationStatus())
