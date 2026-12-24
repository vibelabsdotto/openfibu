import { createFileRoute, Outlet, redirect, useRouter } from "@tanstack/react-router"
import { useEffect } from "react"
import { AppSidebar } from "@/components/app-sidebar"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { reloadSession, sessionCheck } from "@/lib/session"
import ErrorPage from "@/components/error-page"

const berlinToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location, cause }) => {
    // Filters, tabs and dialogs only change the query string of a page that is
    // already open. They must neither wait for nor fail on another check.
    const known = context.verified.current
    if (known && known.pathname === location.pathname) return { session: known.session, today: berlinToday() }
    const { session, unavailable } = await sessionCheck()
    if (!session) {
      context.queryClient.clear()
      if (unavailable) throw new Error("Anmeldung konnte nicht geprüft werden.")
      throw redirect({ to: "/sign-in" })
    }
    if (!import.meta.env.SSR && cause !== "preload")
      context.verified.current = { session, pathname: location.pathname }
    return { session, today: berlinToday() }
  },
  errorComponent: ErrorPage,
  component: App,
})

function App() {
  const { session, queryClient, verified } = Route.useRouteContext()
  const router = useRouter()
  useEffect(() => {
    // The first page arrives checked by the server.
    verified.current ??= { session, pathname: window.location.pathname }
  }, [verified, session])
  useEffect(() => {
    let active = true
    const clear = () => queryClient.clear()
    const recheck = () => {
      clear()
      void reloadSession(router)
    }
    const change = (event: Event) => {
      const groups: string[] = (event as CustomEvent).detail
      void queryClient.invalidateQueries({ predicate: (q) => groups.includes(String(q.queryKey[0])) })
    }
    window.addEventListener("openfibu:change", change)
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("va-banking-session") : null
    if (channel) channel.onmessage = recheck
    // Returning to the tab must not unmount open forms: an unreachable API is
    // not a sign-out. Only a different sign-in starts over.
    const verify = async () => {
      if (document.visibilityState !== "visible") return
      const result = await sessionCheck().catch(() => null)
      if (!active || !result || result.unavailable) return
      if (result.session?.scope !== session.scope) return recheck()
      verified.current = { session: result.session, pathname: window.location.pathname }
      void router.invalidate()
    }
    window.addEventListener("va-banking-invalidated", clear)
    document.addEventListener("visibilitychange", verify)
    return () => {
      active = false
      verified.current = null
      channel?.close()
      window.removeEventListener("openfibu:change", change)
      window.removeEventListener("va-banking-invalidated", clear)
      document.removeEventListener("visibilitychange", verify)
      clear()
    }
  }, [queryClient, router, session.scope, verified])
  return (
    <SidebarProvider key={session.scope}>
      <AppSidebar user={session.user} />
      <SidebarInset className="min-w-0 bg-muted/25">
        <Outlet />
      </SidebarInset>
    </SidebarProvider>
  )
}
