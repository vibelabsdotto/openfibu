import { apiFetch } from "@/lib/changes"
import { fixedCatalogue, useResourceQuery, type ResourceQuery } from "@/lib/resources"
import { useSession, useSignedIn, type SessionOwner } from "@/lib/use-session"

export const updateSteps = ["download", "backup", "install", "restore"] as const
export type UpdateStep = (typeof updateSteps)[number]
export type Update = {
  from: string
  to: string
  state: "running" | "done" | "rolled_back" | "failed"
  step?: UpdateStep
  reason?: string
  backup?: string
  started_at: string
  finished_at?: string
}
export type UpdateGuide = "coolify" | "terminal"
export type Updates =
  | { available: false; current: string | null; guide: UpdateGuide | null }
  | {
      available: true
      guide: UpdateGuide
      current: string
      latest: { version: string; url: string; published_at: string } | null
      update_available: boolean
      checked_at: string | null
      update: Update | null
    }

/** Reads, searches or starts. A refusal throws its code. */
export async function askUpdates(method: "GET" | "POST", path = "", body?: object, signal = AbortSignal.timeout(30000)): Promise<Updates> {
  const response = await apiFetch(`/v1/updates${path}`, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  })
  const answer = await response.json().catch(() => null)
  if (!response.ok) throw new Error(typeof answer?.error === "string" ? answer.error : "not_loaded")
  if (typeof answer?.available !== "boolean") throw new Error("not_loaded")
  return answer
}

export const updatesQuery = (owner: SessionOwner): ResourceQuery<Updates> => ({
  queryKey: ["settings", owner, "/v1/updates"],
  load: (signal) => askUpdates("GET", "", undefined, signal),
  staleTime: fixedCatalogue,
})

/** An image built without a release has no number. */
export const versionLabel = (current: string | null) => (current ? `Version ${current}` : "Selbst gebaute Version")

/** Only owners may ask; for everyone else this stays empty. */
export function useUpdates() {
  const isOwner = useSession().data?.user.role === "owner"
  const { data } = useResourceQuery(updatesQuery(useSignedIn()), String, { enabled: isOwner })
  return { isOwner, updates: data }
}

/** Whether the signed-in owner can install a new release right now. */
export function useUpdateAvailable(): boolean {
  const { updates } = useUpdates()
  return updates?.available === true && updates.update_available
}
