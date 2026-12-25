import { useResourceQuery } from "@/lib/resources"
import { bookkeepingQuery } from "@/lib/queries"
import { bookkeepingError, type BookkeepingOwner } from "@/lib/bookkeeping-api"

/** `keep` leaves the shown page of a list in place while the next one loads; `previous` then says so. */
export function useBookkeepingResource<T>(owner: BookkeepingOwner, path: string | null, revision = 0, { keep = false } = {}) {
  return useResourceQuery(bookkeepingQuery<T>(owner, path ?? ""), bookkeepingError, { revision, enabled: !!path, keep })
}
