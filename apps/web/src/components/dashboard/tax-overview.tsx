"use client"

import { useMemo } from "react"
import Link from "@/lib/navigation"
import { cn } from "cn"
import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { formatMinor } from "@/lib/format"
import { kz83, parseUstvaReport, taxIssueLabel, ustvaNotes, type UstvaReport } from "@/lib/ustva"
import { NoData, ResourceContent } from "./dashboard-parts"
import { draftsLabel, MONTHS_HREF, sumMoney } from "./dashboard-format"
import { SmallBusinessNumbers } from "@/components/taxes/limits"
import { vatMethodLabels, vatPeriodLabel, vatPeriodLabels, type CompanyVat } from "@/lib/company-tax"
import { relevantPeriod, type DashboardWorklist } from "./dashboard-worklist"
import {
  useDashboardResource,
  type DashboardResource,
} from "./use-dashboard-resource"

/** Server notes as the tax page shows them. A bare check code that has no
 * sentence there yet gets the plain-language label. */
function overviewNotes(report: UstvaReport): string[] {
  return [...new Set(ustvaNotes(report).map((note) => (/^[a-z0-9_-]+$/.test(note) ? taxIssueLabel(note) : note)))]
}

/** Years with an official form, from the worklist. Unknown (worklist failed): the preview decides. */
function formYears(worklist: DashboardWorklist | null): string[] | null {
  const years = worklist?.ustva.supported_years
  return Array.isArray(years) ? years.filter((year) => /^\d{4}$/.test(year)) : null
}

export function TaxOverview({
  today,
  revision,
  retry,
  worklist,
}: {
  today: string
  revision: number
  retry: () => void
  worklist: DashboardResource<DashboardWorklist>
}) {
  const period = relevantPeriod(worklist.data, today)
  const ustva = worklist.data?.ustva
  const method = ustva?.method ?? "soll"
  const years = useMemo(() => formYears(worklist.data), [worklist.data])
  const supported = !years || years.includes(period.slice(0, 4))
  if (ustva?.profile && !ustva.required) return <NoReturn revision={revision} retry={retry} />
  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>Umsatzsteuer {vatPeriodLabel(period)}</h2>
        </CardTitle>
        <CardDescription>
          {ustva?.profile
            ? `${vatMethodLabels[method]}, ${vatPeriodLabels[ustva.interval]}`
            : worklist.loading || !ustva ? "" : "Annahme: Sollversteuerung, vierteljährlich. Nicht gespeichert."}
        </CardDescription>
        <CardAction>
          <Badge variant="secondary">Vorschau</Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-5">
        {worklist.loading ? (
          <ResourceContent resource={worklist} retry={retry}>
            {() => null}
          </ResourceContent>
        ) : supported ? (
          <TaxNumbers period={period} method={method} years={years} revision={revision} retry={retry} />
        ) : (
          <NoData title={`Für ${period.slice(0, 4)} noch keine Voranmeldung`}>
            {years?.length
              ? `OpenFibu rechnet die Umsatzsteuer-Voranmeldung bisher nur für ${years.join(", ")}. Für ${period.slice(0, 4)} fehlt noch das amtliche Formular.`
              : `Für ${period.slice(0, 4)} fehlt noch das amtliche Formular.`}
          </NoData>
        )}
      </CardContent>
      <CardFooter className="justify-end">
        <Link
          href={`/reports?tab=ustva&period=${period}`}
          className={cn(buttonVariants({ variant: "link", size: "sm" }))}
        >
          Zur Voranmeldung
        </Link>
      </CardFooter>
    </Card>
  )
}

/** Small business, exempt or yearly: there is no preliminary return to show. */
function NoReturn({ revision, retry }: { revision: number; retry: () => void }) {
  const resource = useDashboardResource<CompanyVat>("/v1/company-tax/vat", revision)
  const small = resource.data?.small_business
  return (
    <Card className="min-w-0 [--card-spacing:--spacing(6)]">
      <CardHeader>
        <CardTitle>
          <h2>{small ? "Kleinunternehmer" : "Umsatzsteuer"}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex-1">
        <ResourceContent resource={resource} retry={retry}>
          {(data) => data.small_business
            ? <SmallBusinessNumbers state={data.small_business} />
            : <NoData title="Keine Voranmeldung nötig">
              {data.status === "exempt"
                ? "Nach den Angaben zum Unternehmen fällt keine Umsatzsteuer an."
                : "Du gibst nur die Jahreserklärung ab."}
            </NoData>}
        </ResourceContent>
      </CardContent>
      <CardFooter className="justify-end">
        <Link href="/reports?tab=ustva" className={cn(buttonVariants({ variant: "link", size: "sm" }))}>
          Zur Umsatzsteuer
        </Link>
      </CardFooter>
    </Card>
  )
}

function TaxNumbers({
  period,
  method,
  years,
  revision,
  retry,
}: {
  period: string
  method: "soll" | "ist"
  years: string[] | null
  revision: number
  retry: () => void
}) {
  const raw = useDashboardResource<unknown>(
    `/v1/ustva/preview?month=${period}&method=${method}`,
    revision,
  )
  const { data: rawData, error: rawError, loading } = raw
  // Same reader as the tax page, so both show the same Kz 83.
  const resource = useMemo((): DashboardResource<UstvaReport> => {
    if (loading || rawError || !rawData) return { data: null, error: rawError, loading }
    try {
      return { data: parseUstvaReport(rawData, period, method, years ?? undefined), error: null, loading: false }
    } catch (error) {
      return { data: null, loading: false, error: error instanceof Error ? error.message : "Die Daten sind unvollständig." }
    }
  }, [rawData, rawError, loading, period, method, years])
  return (
    <ResourceContent resource={resource} retry={retry}>
      {(data) => {
        const input = sumMoney([
          data.kz66_input_tax,
          data.kz61_input_eu_acquisition,
          data.kz62_input_eu_import,
          data.kz67_input_rc,
        ])
        const output = sumMoney([
          data.kz81_tax_19,
          data.kz86_tax_7,
          data.kz36_tax_other,
          data.acquisition_tax_19,
          data.acquisition_tax_7,
          data.kz98_acquisition_tax_other,
          data.kz47_eu_service_tax,
          data.kz85_rc_tax,
        ])
        const drafts = data.draft_booking_count
        const { value: balance, journal, rounded } = kz83(data)
        const warnings = overviewNotes(data)
        return (
          <div className="flex flex-col gap-5">
            {data.blocking_issues.length ? (
              <Alert variant="destructive">
                <AlertDescription>
                  {data.blocking_issues.length} Prüfhinweise verhindern die
                  Berechnung. Kläre sie in der Voranmeldung.
                </AlertDescription>
              </Alert>
            ) : (
              <>
                <div>
                  <p className="text-sm text-muted-foreground">
                    {balance < 0 ? "Vorsteuerüberschuss" : "Zahllast"}
                  </p>
                  <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">
                    {formatMinor(Math.abs(balance))}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Gleiche Berechnung wie unter Steuern
                    {drafts > 0 && (
                      <>
                        ,{" "}
                        <Link
                          href={MONTHS_HREF}
                          className="underline-offset-4 hover:text-foreground hover:underline"
                        >
                          inkl. {draftsLabel(drafts)}
                        </Link>
                      </>
                    )}
                  </p>
                </div>
                <dl className="flex flex-col gap-3">
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">Umsatzsteuer</dt>
                    <dd className="tabular-nums">{formatMinor(output)}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">Abzüglich Vorsteuer</dt>
                    <dd className="tabular-nums">{formatMinor(input)}</dd>
                  </div>
                  {rounded && (
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">Rundung laut Formular</dt>
                      <dd className="tabular-nums">{formatMinor(balance - journal)}</dd>
                    </div>
                  )}
                </dl>
              </>
            )}
            {data.skipped_foreign > 0 && (
              <p className="text-sm text-muted-foreground">
                {data.skipped_foreign} Buchungen in Fremdwährung sind nicht
                enthalten.
              </p>
            )}
            {warnings.map((warning) => (
              <p key={warning} className="text-xs break-words text-muted-foreground">
                {warning}
              </p>
            ))}
          </div>
        )
      }}
    </ResourceContent>
  )
}
