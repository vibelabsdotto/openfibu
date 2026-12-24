import { ProfileSettings } from "@/components/settings/profile-settings"

import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/settings/profile")({
  head: () => ({ meta: [{ title: "Profil | OpenFibu" }] }),
  component: Page,
})

function Page() {
  return <ProfileSettings />
}
