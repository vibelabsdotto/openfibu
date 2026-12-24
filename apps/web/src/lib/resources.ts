import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef } from "react"

export function useResource<T>(
  key: readonly unknown[],
  revision: number,
  enabled: boolean,
  load: (signal: AbortSignal) => Promise<T>,
  message: (error: unknown) => string,
) {
  const { data, error, isPending, isFetching, refetch } = useQuery({
    queryKey: key,
    enabled: enabled && !import.meta.env.SSR,
    queryFn: ({ signal }) => load(AbortSignal.any([signal, AbortSignal.timeout(30000)])),
  })
  const last = useRef(revision)
  useEffect(() => {
    if (last.current !== revision && enabled) void refetch({ cancelRefetch: false })
    last.current = revision
  }, [enabled, revision, refetch])
  return {
    data: enabled && !error ? (data ?? null) : null,
    error: enabled && error ? message(error) : null,
    /** First load only; cached data stays visible during later reads. */
    loading: enabled && isPending,
    refreshing: enabled && isFetching && !isPending,
  }
}
