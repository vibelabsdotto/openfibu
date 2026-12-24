import { useState } from "react"
import { useRouter } from "@tanstack/react-router"
import { Link as RouterLink, useLocation } from "@tanstack/react-router"
import type { ComponentPropsWithoutRef } from "react"

// Some targets come from document and booking references, including their query string.
export default function Link({ href, ...props }: ComponentPropsWithoutRef<"a"> & { href: string }) {
  const url = new URL(href, "https://local.invalid")
  if (!href.startsWith("/") || href.startsWith("//")) return <a href={href} {...props} />
  return (
    <RouterLink {...props} to={url.pathname} search={Object.fromEntries(url.searchParams)} hash={url.hash.slice(1)} />
  )
}

export function usePathname() {
  return useLocation({ select: (location) => location.pathname })
}
export function useSearchParams() {
  return new URLSearchParams(useLocation({ select: (location) => location.searchStr }))
}

export function useFilters() {
  const router = useRouter()
  const params = useSearchParams()
  function replace(changes: Record<string, string | null>) {
    const url = new URL(window.location.href)
    for (const [key, value] of Object.entries(changes)) {
      if (key === "allocation") url.searchParams.delete("filter")
      if (value && value !== "all") url.searchParams.set(key, value)
      else url.searchParams.delete(key)
    }
    void router.navigate({ href: url.pathname + url.search + url.hash, replace: true, resetScroll: false })
  }
  function columns(keys: Record<string, string>) {
    return Object.entries(keys).flatMap(([id, key]) => {
      const value = params.get(key)
      return value ? [{ id, value }] : []
    })
  }
  return { params, replace, columns }
}

export function useListFilters<T extends Record<string, string>>(defaults: T, initial: Partial<T> = {}) {
  const { params, replace } = useFilters()
  const [values, setValues] = useState<T>(() => ({
    ...defaults,
    ...initial,
    ...Object.fromEntries(Object.keys(defaults).flatMap((key) => (params.has(key) ? [[key, params.get(key)]] : []))),
  }))
  function change(patch: Partial<T>) {
    const next = { ...values, ...patch }
    setValues(next)
    replace(
      Object.fromEntries(Object.entries(next).map(([key, value]) => [key, value === defaults[key] ? null : value])),
    )
  }
  return [values, change] as const
}
