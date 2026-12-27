import { UpdateSettings } from "@/components/settings/update-settings"

import { preload } from "@/lib/resources"
import { updatesQuery } from "@/lib/updates"
import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/settings/updates")({
  head: () => ({ meta: [{ title: "Updates | OpenFibu" }] }),
  loader: ({ context: { queryClient, session: { owner, user } } }) => {
    if (user.role === "owner") preload(queryClient, updatesQuery(owner))
  },
  component: UpdateSettings,
})
