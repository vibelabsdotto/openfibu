"use client"

import type { ReactNode } from "react"
import { RefreshCwIcon } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import type { DashboardResource } from "./use-dashboard-resource"

export function ResourceContent<T>({
  resource,
  retry,
  children,
}: {
  resource: DashboardResource<T>
  retry: () => void
  children: (data: T) => ReactNode
}) {
  if (resource.loading)
    return (
      <div role="status" className="flex min-h-44 flex-col gap-4 py-2">
        <span className="sr-only">Daten werden geladen</span>
        <Skeleton className="h-8 w-2/5" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    )
  if (resource.error || !resource.data)
    return (
      <div className="flex min-h-44 flex-col justify-center gap-4">
        <Alert variant="destructive">
          <AlertDescription>
            {resource.error || "Es wurden keine Daten zurückgegeben."}
          </AlertDescription>
        </Alert>
        <Button variant="outline" onClick={retry} className="self-start">
          <RefreshCwIcon data-icon="inline-start" /> Erneut versuchen
        </Button>
      </div>
    )
  return children(resource.data)
}

export function NoData({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <Empty className="min-h-44">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}
