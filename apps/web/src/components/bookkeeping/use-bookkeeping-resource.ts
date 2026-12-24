import { useResource } from "@/lib/resources"
import { bookkeepingError, bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"

export function useBookkeepingResource<T>(owner: BookkeepingOwner, path: string | null, revision = 0) {
  return useResource(["bookkeeping",owner,path], revision, !!path,
    signal=>bookkeepingRequest<T>(owner,path!,signal),bookkeepingError)
}
