import { createServerFn } from "@tanstack/react-start"
import { getSession } from "./server-auth"
import { loadRegistrationStatus } from "@/components/settings/registration-status"

export const sessionCheck = createServerFn({ method: "GET" }).handler(async () => {
  try {
    return { session: await getSession(), unavailable: false }
  } catch {
    return { session: null, unavailable: true }
  }
})
export const registrationStatus = createServerFn({ method: "GET" }).handler(async () => loadRegistrationStatus())
