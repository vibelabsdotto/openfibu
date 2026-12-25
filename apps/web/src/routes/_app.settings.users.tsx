import { invitationsQuery } from "@/components/settings/invitations-list"
import { UsersSettings, usersQuery } from "@/components/settings/users-settings"
import { TokenSettings, tokensQuery } from "@/components/token-settings"

import { preload } from "@/lib/resources"
import { createFileRoute } from "@tanstack/react-router"
export const Route = createFileRoute("/_app/settings/users")({
  head: () => ({ meta: [{ title: "Benutzer und Zugriff | OpenFibu" }] }),
  loader: ({ context: { queryClient, session: { owner, user } } }) => {
    if (user.role === "owner") preload(queryClient, usersQuery(owner), invitationsQuery(owner))
    if (user.role === "owner" || user.role === "member") preload(queryClient, tokensQuery({ ...owner, role: user.role }))
  },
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
