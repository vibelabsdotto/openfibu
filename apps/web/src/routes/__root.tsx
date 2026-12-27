import { createRootRouteWithContext, HeadContent, Scripts } from "@tanstack/react-router"
import type { QueryClient } from "@tanstack/react-query"
import type { CheckedSession } from "@/lib/server-auth"
import { Toaster } from "@/components/ui/toast"
import { loadLegalLinks } from "@/lib/legal"
import { themeScript } from "@/lib/theme"
import ErrorPage from "@/components/error-page"
import "@fontsource-variable/geist"
import "@fontsource-variable/geist-mono"
import "../globals.css"

export const Route = createRootRouteWithContext<{ queryClient: QueryClient; verified: { current: CheckedSession | null } }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "OpenFibu" },
    ],
    links: [
      { rel: "icon", href: "/icon.svg" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
    ],
  }),
  // Set by the operator, so once per page load is enough.
  loader: () => loadLegalLinks(),
  staleTime: Infinity,
  errorComponent: ErrorPage,
  notFoundComponent: () => (
    <main className="grid min-h-svh place-content-center gap-4">
      <h1>Seite nicht gefunden</h1>
      <a className="underline" href="/">
        Zur Übersicht
      </a>
    </main>
  ),
  shellComponent: ({ children }) => (
    <html lang="de" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <HeadContent />
      </head>
      <body className="font-sans antialiased">
        <Toaster>{children}</Toaster>
        <Scripts />
      </body>
    </html>
  ),
})
