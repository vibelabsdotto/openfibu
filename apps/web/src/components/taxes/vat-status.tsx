"use client"

import { InfoIcon } from "lucide-react"
import Link from "@/lib/navigation"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { ResourceContent } from "@/components/dashboard/dashboard-parts"
import { useDashboardResource } from "@/components/dashboard/use-dashboard-resource"
import type { CompanyVat } from "@/lib/company-tax"
import { LevelBadge, SmallBusinessNumbers } from "./limits"

/** Instead of the preliminary return where none is due. */
export function VatStatus({ date, showing, onToggle, revision, retry }: { date: string; showing: boolean; onToggle: () => void; revision: number; retry: () => void }) {
  const resource = useDashboardResource<CompanyVat>(`/v1/company-tax/vat?date=${date}`, revision)
  const small = resource.data?.small_business
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle><h3>{small ? `Kleinunternehmer ${small.year}` : "Keine Voranmeldung nötig"}</h3></CardTitle>
        <CardDescription>{small ? "Du stellst keine Umsatzsteuer in Rechnung und gibst keine Voranmeldung ab."
          : resource.data?.status === "exempt" ? "Nach den Angaben zum Unternehmen fällt keine Umsatzsteuer an."
            : resource.data ? "Du gibst nur die Jahreserklärung ab." : ""}</CardDescription>
        {small && small.level !== "ok" && <CardAction><LevelBadge level={small.level} /></CardAction>}
      </CardHeader>
      <CardContent>
        <ResourceContent resource={resource} retry={retry}>
          {(data) => data.small_business ? <SmallBusinessNumbers state={data.small_business} /> : null}
        </ResourceContent>
      </CardContent>
      <CardFooter className="flex-wrap justify-between gap-3">
        <p className="min-w-0 flex-1 basis-60 text-xs text-muted-foreground">{small && "Kaufst du Waren oder Leistungen im Ausland ein, kann für diesen Zeitraum doch eine Voranmeldung nötig sein (§ 18 Abs. 4a UStG)."}</p>
        <Button variant="outline" size="sm" onClick={onToggle}>{showing ? "Voranmeldung ausblenden" : "Voranmeldung ansehen"}</Button>
      </CardFooter>
    </Card>
  )
}

/** The stored period no longer fits the year. Never changed silently. */
export function PeriodHints({ revision }: { revision: number }) {
  const resource = useDashboardResource<CompanyVat>("/v1/company-tax/vat", revision)
  const checks = (resource.data?.period_checks ?? []).filter((check) => check.hint)
  return checks.map((check) => (
    <Alert key={check.year} role="note">
      <InfoIcon />
      <AlertTitle>Zeitraum {check.year} prüfen</AlertTitle>
      <AlertDescription><p>{check.hint} ({check.basis})</p><Link href="/settings/company" className="underline underline-offset-4">Unternehmen öffnen</Link></AlertDescription>
    </Alert>
  ))
}
