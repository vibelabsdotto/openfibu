import { createRouter } from "@tanstack/react-router"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { routeTree } from "./routeTree.gen"

export function getRouter() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 20_000, gcTime: Infinity } },
  })
  return createRouter({
    routeTree,
    context: { queryClient, verified: { current: null } },
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    scrollRestoration: true,
    parseSearch: (text) => {
      const result: Record<string, string | string[]> = Object.create(null)
      for (const [key, value] of new URLSearchParams(text)) {
        const old = result[key]
        result[key] = old === undefined ? value : [old, value].flat()
      }
      return result
    },
    stringifySearch: (search) => {
      const params = new URLSearchParams()
      for (const [key, value] of Object.entries(search))
        for (const item of [value].flat()) if (item != null) params.append(key, String(item))
      return params.size ? "?" + params : ""
    },
    Wrap: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  })
}
declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
