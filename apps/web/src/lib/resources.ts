import { keepPreviousData, useQuery, type QueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { apiFetch, crowded, readPath } from "@/lib/changes"

/** One read: a fixed key per sign-in and address, and how to load and check it. */
export type ResourceQuery<T> = {
  queryKey: readonly unknown[]
  load: (signal: AbortSignal) => Promise<T>
  /** How long the answer counts as current. A write marks it as outdated earlier. */
  staleTime?: number
}
/** Catalogues that only change with a new version of the app. */
export const fixedCatalogue = 3_600_000
/** Accounts and offered cases: they change rarely, and a write marks them as outdated. */
export const rarelyChanged = 300_000

/** A read that nobody shows any more still finishes: whoever comes back finds the answer. Only a list that is
 * being searched drops the reads of earlier letters. */
export const queryOptions = <T,>({ queryKey, load, staleTime }: ResourceQuery<T>, drop = false) => ({
  queryKey,
  queryFn: (context: { signal: AbortSignal }) => {
    const timeout = AbortSignal.timeout(30000)
    return load(drop ? AbortSignal.any([context.signal, timeout]) : timeout)
  },
  ...(staleTime === undefined ? {} : { staleTime }),
})
/** A list of the settings, checked by `parse`; null means the answer does not fit. */
export async function readList<T>(path: string, signal: AbortSignal, parse: (value: unknown) => T[] | null): Promise<T[]> {
  const response = await apiFetch(path, { credentials: "same-origin", cache: "no-store", redirect: "error", signal })
  const list = response.ok ? parse(await response.json()) : null
  if (!list) throw new Error("not_loaded")
  return list
}
/** Reads one answer ahead, unless its route is already busy. A failure is left to the view, which reads again. */
export async function readAhead(client: QueryClient, query: ResourceQuery<unknown>) {
  if (!import.meta.env.SSR && !crowded(readPath(query.queryKey) ?? "")) await client.prefetchQuery(queryOptions(query))
}
/** Reads ahead without waiting. */
export function preload(client: QueryClient, ...queries: ResourceQuery<unknown>[]) {
  for (const query of queries) void readAhead(client, query)
}
/** Nothing loads, and somebody is looking. */
export const quiet = (client: QueryClient) => !client.isFetching() && document.visibilityState === "visible"

/** Reads ahead what only follows from the answer of another read. */
export function preloadThen<T>(client: QueryClient, query: ResourceQuery<T>, next: (data: T) => ResourceQuery<unknown>[]) {
  if (!import.meta.env.SSR && !crowded(readPath(query.queryKey) ?? ""))
    // The view asks again and shows what went wrong.
    client.fetchQuery(queryOptions(query)).then((data) => preload(client, ...next(data)), () => undefined)
}

/** A write has already started the new read when a view counts its revision up afterwards. */
const justRead = 1000

export function useResource<T>(
  key: readonly unknown[],
  revision: number,
  enabled: boolean,
  load: (signal: AbortSignal) => Promise<T>,
  message: (error: unknown) => string,
  /** `keep` leaves the last page of a list in place while the next one loads. */
  { keep = false, staleTime }: { keep?: boolean; staleTime?: number } = {},
) {
  const { data, error, isPending, isFetching, isPlaceholderData, dataUpdatedAt, isStale, refetch } = useQuery({
    ...queryOptions({ queryKey: key, load, staleTime }, keep),
    enabled: enabled && !import.meta.env.SSR,
    ...(keep ? { placeholderData: keepPreviousData } : {}),
  })
  const last = useRef(revision)
  useEffect(() => {
    if (last.current !== revision && enabled && (isStale || error || Date.now() - dataUpdatedAt > justRead)) void refetch({ cancelRefetch: false })
    last.current = revision
  }, [enabled, revision, refetch, isStale, error, dataUpdatedAt])
  return {
    data: enabled && !error ? (data ?? null) : null,
    error: enabled && error ? message(error) : null,
    /** First load only; cached data stays visible during later reads. */
    loading: enabled && isPending,
    refreshing: enabled && isFetching && !isPending,
    /** The shown data still belongs to the previous page or filter. */
    previous: enabled && isPlaceholderData,
    reload: () => void refetch(),
  }
}
export function useResourceQuery<T>(
  { queryKey, load, staleTime }: ResourceQuery<T>,
  message: (error: unknown) => string,
  { revision = 0, enabled = true, keep = false }: { revision?: number; enabled?: boolean; keep?: boolean } = {},
) {
  return useResource(queryKey, revision, enabled, load, message, { keep, staleTime })
}

/**
 * What a form starts with. It opens with the known answer, and later answers
 * never replace what is being edited: `newer` says there is one, and the form
 * takes it over with `adopt` while nothing was typed.
 */
export function useOpened<T>(query: ResourceQuery<T>, enabled = true) {
  const { data, error, refetch } = useQuery({ ...queryOptions(query), enabled: enabled && !import.meta.env.SSR })
  const [opened, setOpened] = useState<{ data?: T; version: number }>({ data, version: 0 })
  const [reloading, setReloading] = useState(false)
  const waiting = opened.data === undefined && !reloading
  if (waiting && data !== undefined && !error) setOpened({ data, version: opened.version })
  const adopt = (next = data) => setOpened((old) => ({ data: next, version: old.version + 1 }))
  return {
    data: opened.data ?? null,
    /** Counts up when the form starts again with another answer. */
    version: opened.version,
    newer: opened.data !== undefined && data !== undefined && data !== opened.data,
    error: waiting ? error : null,
    adopt,
    /** Drops what is open and starts with the saved state. */
    reload: async () => {
      setReloading(true)
      setOpened((old) => ({ version: old.version }))
      const next = await refetch()
      if (next.data !== undefined && !next.error) adopt(next.data)
      setReloading(false)
    },
  }
}
