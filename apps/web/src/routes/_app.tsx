import { createFileRoute, Outlet, redirect, useRouter } from "@tanstack/react-router"
import { useEffect } from "react"
import { AppSidebar } from "@/components/app-sidebar"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { sessionCheck } from "@/lib/session"
import ErrorPage from "@/components/error-page"

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context }) => {
    const { session, unavailable } = await sessionCheck()
    if (!session) {
      context.queryClient.clear()
      if (unavailable) throw new Error("Anmeldung konnte nicht geprüft werden.")
      throw redirect({ to: "/sign-in" })
    }
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Berlin",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date())
    return { session, today }
  },
  errorComponent: ErrorPage,
  component: App,
})

function App() {
  const { session, queryClient } = Route.useRouteContext()
  const router = useRouter()
  useEffect(() => {
    const clear = () => queryClient.clear()
    const change = (event: Event) => {
      const groups: string[] = (event as CustomEvent).detail
      void queryClient.invalidateQueries({ predicate: (q) => groups.includes(String(q.queryKey[0])) })
    }
    window.addEventListener("openfibu:change", change)
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("va-banking-session") : null
    if (channel)
      channel.onmessage = () => {
        clear()
        void router.invalidate()
      }
    const verify = () => {
      if (document.visibilityState === "visible") void router.invalidate()
    }
    window.addEventListener("va-banking-invalidated", clear)
    document.addEventListener("visibilitychange", verify)
    return () => {
      channel?.close()
      window.removeEventListener("openfibu:change", change)
      window.removeEventListener("va-banking-invalidated", clear)
      document.removeEventListener("visibilitychange", verify)
      clear()
    }
  }, [queryClient, router, session.scope])
  return (
    <SidebarProvider key={session.scope}>
      <AppSidebar user={session.user} />
      <SidebarInset className="min-w-0 bg-muted/25">
        <Outlet />
      </SidebarInset>
    </SidebarProvider>
  )
}
