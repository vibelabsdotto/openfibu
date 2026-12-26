import { onDemand } from "@/lib/on-demand"
import { InfoIcon } from "lucide-react"
import { OverlaySuspense } from "@/components/overlay-suspense"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import type { BookkeepingOwner, RelatedIssue } from "@/lib/bookkeeping-api"

const SourceLinks = onDemand(() => import("./bookkeeping-sources").then((module) => module.SourceLinks))

/** Opens the other record of a hint in its own drawer. */
export function RelatedLink({ owner, related, onSaved }: { owner: Omit<BookkeepingOwner, "sessionId"> & { sessionId?: string }; related: NonNullable<RelatedIssue["related"]>; onSaved?: () => void }) {
  return <OverlaySuspense><SourceLinks owner={{ userId: owner.userId, tenantId: owner.tenantId, sessionId: owner.sessionId ?? "" }} sources={[{ kind: related.type, id: related.id, label: "" }]} documents={[]} onSaved={onSaved} /></OverlaySuspense>
}
/** Possible duplicates: a hint with the way to the other record, never a block. */
export function RelatedHints({ owner, issues, title = "Vielleicht doppelt", onSaved }: { owner: Omit<BookkeepingOwner, "sessionId"> & { sessionId?: string }; issues: RelatedIssue[] | undefined; title?: string; onSaved?: () => void }) {
  if (!issues?.length) return null
  return <Alert role="status"><InfoIcon /><AlertTitle>{title}</AlertTitle><AlertDescription>
    <ul className="flex min-w-0 flex-col gap-2">{issues.map((issue, index) => <li key={`${issue.code}:${issue.related?.id ?? index}`} className="flex min-w-0 flex-col items-start gap-0.5"><span className="break-words">{issue.message}</span>{issue.related && <RelatedLink owner={owner} related={issue.related} onSaved={onSaved} />}</li>)}</ul>
  </AlertDescription></Alert>
}
