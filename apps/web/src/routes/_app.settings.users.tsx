import { UsersSettings } from "@/components/settings/users-settings"
import { TokenSettings } from "@/components/token-settings"

import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/settings/users")({
  head: () => ({ meta: [{ title: "Benutzer und Zugriff | OpenFibu" }] }),
  component: Page,
})

function Page() {
  return (
    <>
      <UsersSettings />
      <TokenSettings />
    </>
  )
}
