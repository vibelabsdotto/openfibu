"use client"

import { Fragment, useMemo, type ReactNode } from "react"
import { AlertCircleIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Skeleton } from "@/components/ui/skeleton"
import { authClient } from "@/lib/auth-client"
import { ownerKey, type BookkeepingOwner } from "@/lib/bookkeeping-api"

export function ReportSession({ userId, children }: { userId: string; children: (owner: BookkeepingOwner) => ReactNode }) {
  const session = authClient.useSession()
  const user = session.data?.user as { id?: string; tenantId?: string; disabled?: boolean } | undefined
  const authenticatedUserId = user?.id
  const tenantId = user?.tenantId
  const sessionId = session.data?.session.id
  const owner = useMemo(() => authenticatedUserId && tenantId && sessionId
    ? { userId: authenticatedUserId, tenantId, sessionId } : null, [authenticatedUserId, tenantId, sessionId])
  if (session.isPending) return <div role="status" aria-label="Anmeldung wird geprüft"><Skeleton className="h-24 w-full" /></div>
  if (session.error || !owner || owner.userId !== userId || user?.disabled) return <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Anmeldung prüfen</AlertTitle><AlertDescription>Die Sitzung konnte nicht bestätigt werden. Bitte im ursprünglichen Konto erneut anmelden.</AlertDescription></Alert>
  // A changed user, tenant or session unmounts pending reads and downloads.
  return <Fragment key={ownerKey(owner)}>{children(owner)}</Fragment>
}
