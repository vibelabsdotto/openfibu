import { Link as RouterLink, useLocation } from "@tanstack/react-router"
import type { ComponentPropsWithoutRef } from "react"

// Some targets come from document and booking references, including their query string.
export default function Link({href, ...props}:ComponentPropsWithoutRef<"a"> & {href:string}) {
  const url = new URL(href, "https://local.invalid")
  if (!href.startsWith("/") || href.startsWith("//")) return <a href={href} {...props} />
  return <RouterLink {...props} to={url.pathname} search={Object.fromEntries(url.searchParams)} hash={url.hash.slice(1)} />
}

export function usePathname() {
  return useLocation({select: location => location.pathname})
}
export function useSearchParams() {
  return new URLSearchParams(useLocation({select: location => location.searchStr}))
}
