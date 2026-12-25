import { keepPreviousData, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"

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
/** Reads ahead without waiting. A failure is left to the view, which reads again. */
export function preload(client: QueryClient, ...queries: ResourceQuery<unknown>[]) {
  if (!import.meta.env.SSR) for (const query of queries) void client.prefetchQuery(queryOptions(query))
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
 * What a form starts with: one current answer, kept until `revision` asks for a
 * new one. Later answers never replace what is being edited. An answer read
 * ahead is there in the first frame.
 */
export function useOpened<T>(query: ResourceQuery<T>, enabled: boolean, revision = 0) {
  const client = useQueryClient()
  const [answer, setAnswer] = useState<{ revision: number; data?: T; error?: unknown } | null>(() => {
    const known = client.getQueryState<T>(query.queryKey)
    const current = enabled && known?.status === "success" && !known.isInvalidated && Date.now() - known.dataUpdatedAt < 20_000
    return current ? { revision, data: known.data } : null
  })
  const latest = useRef(query)
  useEffect(() => { latest.current = query })
  const due = enabled && answer?.revision !== revision
  useEffect(() => {
    if (!due) return
    let active = true
    client.fetchQuery({ ...queryOptions(latest.current), ...(revision ? { staleTime: 0 } : {}) }).then(
      (data) => { if (active) setAnswer({ revision, data }) },
      (error: unknown) => { if (active) setAnswer({ revision, error }) },
    )
    return () => { active = false }
  }, [client, due, revision])
  const current = due ? null : answer
  return { data: current?.data ?? null, error: current?.error ?? null, loading: due }
}
