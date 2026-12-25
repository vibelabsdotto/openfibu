import { createFileRoute, Outlet, redirect, useRouter } from "@tanstack/react-router"
import { useEffect, useRef, useState } from "react"
import { AppSidebar } from "@/components/app-sidebar"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { stopAhead } from "@/lib/ahead"
import { affects, readPath } from "@/lib/changes"
import { berlinToday, onboardingState, reloadSession, sessionCheck } from "@/lib/session"
import { forgetSignIn, learnSignIn, signInChangedEvent } from "@/lib/sign-in"
import { usePathname } from "@/lib/navigation"
import { CheckedSessionContext } from "@/lib/use-session"
import ErrorPage from "@/components/error-page"

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, cause }) => {
    // Once confirmed in this tab, pages open right away. App checks the sign-in
    // again next to every page change, and the API checks every request anyway.
    const known = context.verified.current
    if (known) return { session: known, today: berlinToday() }
    const { session, unavailable } = await sessionCheck()
    if (!session) {
      forgetSignIn()
      context.queryClient.clear()
      if (unavailable) throw new Error("Anmeldung konnte nicht geprüft werden.")
      throw redirect({ to: "/sign-in" })
    }
    // Once per sign-in: the owner of an empty company starts with the setup.
    if (session.user.role === "owner" && (await onboardingState()).due) throw redirect({ to: "/onboarding" })
    if (!import.meta.env.SSR && cause !== "preload") {
      learnSignIn(session)
      context.verified.current = session
    }
    return { session, today: berlinToday() }
  },
  errorComponent: ErrorPage,
  component: App,
})

function App() {
  const { session, today, queryClient, verified } = Route.useRouteContext()
  const router = useRouter()
  // Before the first request of any child: reads then belong to this sign-in without asking again.
  useState(() => learnSignIn(session))
  const pathname = usePathname()
  const checkedPath = useRef(pathname)
  useEffect(() => {
    // The first page arrives checked by the server.
    verified.current ??= session
    learnSignIn(session)
  }, [verified, session])
  useEffect(() => {
    const clear = () => {
      forgetSignIn()
      stopAhead()
      queryClient.clear()
    }
    const recheck = () => {
      clear()
      void reloadSession(router)
    }
    const change = (event: Event) => {
      const written: string = (event as CustomEvent).detail
      void queryClient.invalidateQueries({ predicate: ({ queryKey }) => affects(written, readPath(queryKey) ?? "") })
    }
    window.addEventListener("openfibu:change", change)
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("va-banking-session") : null
    if (channel) channel.onmessage = recheck
    window.addEventListener("va-banking-invalidated", clear)
    window.addEventListener(signInChangedEvent, recheck)
    return () => {
      verified.current = null
      channel?.close()
      window.removeEventListener("openfibu:change", change)
      window.removeEventListener("va-banking-invalidated", clear)
      window.removeEventListener(signInChangedEvent, recheck)
      clear()
    }
  }, [queryClient, router, session.scope, verified])
  useEffect(() => {
    let active = true
    // Open forms must survive this: an unreachable API is not a sign-out.
    // Only a different sign-in starts over.
    const verify = async () => {
      if (document.visibilityState !== "visible") return
      const result = await sessionCheck().catch(() => null)
      if (!active || !result || result.unavailable) return
      const sameSignIn = result.session?.scope === session.scope
      if (sameSignIn) learnSignIn(result.session!)
      else {
        forgetSignIn()
        stopAhead()
        queryClient.clear()
      }
      if (!sameSignIn || JSON.stringify(result.session?.user) !== JSON.stringify(session.user) || berlinToday() !== today)
        void reloadSession(router)
    }
    if (checkedPath.current !== pathname) void verify()
    checkedPath.current = pathname
    document.addEventListener("visibilitychange", verify)
    return () => {
      active = false
      document.removeEventListener("visibilitychange", verify)
    }
  }, [pathname, queryClient, router, session, today])
  return (
    <CheckedSessionContext value={session}>
      <SidebarProvider key={session.scope}>
        <AppSidebar user={session.user} />
        <SidebarInset className="min-w-0 bg-muted/25">
          <Outlet />
        </SidebarInset>
      </SidebarProvider>
    </CheckedSessionContext>
  )
}
