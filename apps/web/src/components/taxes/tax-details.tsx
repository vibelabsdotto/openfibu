"use client"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { ChevronDownIcon } from "lucide-react"
import { postingKindLabel } from "@/lib/booking-labels"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { inputTaxDeductionLabels, isPurchaseWithoutVat, purchaseWithoutVatLabel, taxCategoryText, taxRateStatusLabels, taxRateText, taxSupportLabels, type TaxCaseCatalog, type TaxCaseSupport, type TaxFields } from "@/lib/tax-model"
import type { TaxCatalogResource } from "./use-tax-case-catalog"

const text = (value: string | null | undefined) => value === undefined ? "Nicht übermittelt" : value === null ? "Nicht angegeben" : value
function Support({ support }: { support: TaxCaseSupport }) {
  return <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">{Object.entries(taxSupportLabels).map(([key, label]) => <div key={key} className="flex flex-wrap gap-x-2"><dt>{label}:</dt><dd>{support[key as keyof TaxCaseSupport] ? "Unterstützt" : "Nicht unterstützt"}</dd></div>)}</dl>
}
export function TaxCatalogState({ resource, onRetry }: { resource: TaxCatalogResource; onRetry?: () => void }) {
  if (resource.data) return null
  if (resource.loading) return <p role="status" className="text-xs text-muted-foreground">Steuerfälle werden geladen.</p>
  return <Alert><AlertTitle>Steuerfallkatalog nicht bestätigt</AlertTitle><AlertDescription>{resource.error || "Fallbezeichnungen sind gerade nicht verfügbar."}{onRetry && <Button variant="outline" className="w-fit" onClick={onRetry}>Katalog erneut laden</Button>}</AlertDescription></Alert>
}
export function TaxCaseSummary({ value, catalog }: { value: Partial<TaxFields> & { tax_amount?: number }; catalog: TaxCaseCatalog | null }) {
  const selected = catalog?.cases.find((item) => item.id === value.tax_category)
  // "Nicht anwendbar" repeats on every non-tax line; only informative facts go into the short form.
  const facts = [
    value.tax_rate_status === "not-applicable" ? null : value.tax_rate_status === "unknown" ? "Steuersatz ungeklärt" : taxRateText(value.tax_rate, value.tax_rate_status),
    !value.input_tax_deduction ? "Vorsteuer nicht übermittelt" : value.input_tax_deduction === "not-applicable" ? null : `Vorsteuer ${(inputTaxDeductionLabels[value.input_tax_deduction] ?? value.input_tax_deduction).toLowerCase()}`,
  ].filter(Boolean)
  return <div className="flex max-w-80 min-w-48 flex-col gap-1 whitespace-normal text-xs">
    <span className="break-words">{taxCategoryText(value.tax_category, catalog)}</span>
    {isPurchaseWithoutVat(value) && <span className="break-words">{purchaseWithoutVatLabel}</span>}
    {facts.length > 0 && <span className="break-words text-muted-foreground">{facts.join(", ")}</span>}
    {value.tax_subcase && <span className="break-words text-muted-foreground">{selected?.subcases.find((subcase) => subcase.id === value.tax_subcase)?.label ?? value.tax_subcase}</span>}
    {selected && (!selected.support.posting || !selected.support.ustva) && <span className="break-words text-muted-foreground">Nicht unterstützt: {(["posting", "ustva"] as const).filter((key) => !selected.support[key]).map((key) => taxSupportLabels[key]).join(", ")}</span>}
  </div>
}
/** Displays stored facts only. Support flags never authorize an individual write. */
export function TaxDetails({ value, catalog }: { value: Partial<TaxFields> & { tax_amount?: number }; catalog: TaxCaseCatalog | null }) {
  const selected = catalog?.cases.find((item) => item.id === value.tax_category)
  const subcase = selected?.subcases.find((item) => item.id === value.tax_subcase)
  return <section aria-label="Gespeicherte Steuerangaben" className="flex w-full min-w-0 flex-col gap-3 text-sm">
    <div className="flex flex-wrap items-center gap-2"><h3 className="font-medium">Steuerangaben</h3>{value.tax_category === null && <Badge variant="outline">Steuerfall ungeklärt</Badge>}{selected && <Badge variant="outline">{selected.kind === "correction" ? "Korrekturereignis" : "Geschäftsfall"}</Badge>}</div>
    {isPurchaseWithoutVat(value) && <p className="break-words">{purchaseWithoutVatLabel}. Kein Nullsteuersatz. DATEV-Export weiterhin nicht unterstützt.</p>}
    <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
      <div className="min-w-0"><dt className="text-muted-foreground">Steuerfall</dt><dd className="break-words">{taxCategoryText(value.tax_category, catalog)}</dd></div>
      <div className="min-w-0"><dt className="text-muted-foreground">Unterfall</dt><dd className="break-words">{subcase?.label ?? text(value.tax_subcase)}</dd></div>
      <div><dt className="text-muted-foreground">Steuersatz</dt><dd>{taxRateText(value.tax_rate, value.tax_rate_status)}</dd></div>
      <div><dt className="text-muted-foreground">Vorsteuerabzug</dt><dd>{value.input_tax_deduction ? inputTaxDeductionLabels[value.input_tax_deduction] ?? value.input_tax_deduction : "Nicht übermittelt"}</dd></div>
    </dl>
    {value.input_tax_deduction === "to-apportion" && <p className="text-xs text-muted-foreground">Aufzuteilen ist kein bestätigter Nullabzug. Anteil, Grundlage und Begründung sowie die konkrete Verwendbarkeit prüft der Server.</p>}
    {value.posting_kind === "payment" && <p className="text-xs text-muted-foreground">Reine Zahlung ist eine Buchungsrolle, kein eigener Steuerfall. Sie bestätigt keine Umsatz- oder Steuerwirkung.</p>}
    {selected && (!selected.support.posting || !selected.support.ustva || !selected.support.datev) && <p className="text-xs text-muted-foreground">Nicht unterstützt: {(["posting", "ustva", "datev"] as const).filter((key) => !selected.support[key]).map((key) => taxSupportLabels[key]).join(", ")}.</p>}
    <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
      {value.input_tax_deduction_percent != null && <div><dt className="text-muted-foreground">Abziehbarer Anteil</dt><dd>{`${String(value.input_tax_deduction_percent).replace(".", ",")} %`}</dd></div>}
      {value.input_tax_deduction_basis && <div className="min-w-0"><dt className="text-muted-foreground">Abzugsgrundlage</dt><dd className="whitespace-pre-wrap break-words">{value.input_tax_deduction_basis}</dd></div>}
      {value.input_tax_deduction_reason && <div className="min-w-0"><dt className="text-muted-foreground">Abzugsbegründung</dt><dd className="whitespace-pre-wrap break-words">{value.input_tax_deduction_reason}</dd></div>}
      {value.posting_kind && <div className="min-w-0"><dt className="text-muted-foreground">Buchungsrolle</dt><dd className="break-words">{postingKindLabel(value.posting_kind)}</dd></div>}
    </dl>
    {selected?.blocking_reason && <p className="break-words text-xs text-muted-foreground">Dieser Steuerfall ist für neue Buchungen gesperrt.</p>}
    {!selected && value.tax_category && <p className="break-words text-xs text-muted-foreground">{catalog ? "Fall im aktuellen Katalog nicht enthalten. Unterstützung nicht bestätigt." : "Unterstützung noch nicht bestätigt."}</p>}
    <Collapsible className="flex min-w-0 flex-col gap-3">
      <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="-mx-2.5 w-fit text-muted-foreground" />}>Technische Angaben<ChevronDownIcon data-icon="inline-end" /></CollapsibleTrigger>
      <CollapsibleContent className="flex min-w-0 flex-col gap-3 text-xs">
        <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
          <div className="min-w-0"><dt className="text-muted-foreground">Fall-ID</dt><dd className="break-all">{value.tax_category ?? "Nicht angegeben"}{subcase && <span className="block break-all text-muted-foreground">{subcase.id}</span>}</dd></div>
          <div><dt className="text-muted-foreground">Satzstatus</dt><dd>{value.tax_rate_status ? taxRateStatusLabels[value.tax_rate_status] ?? value.tax_rate_status : "Nicht übermittelt"}</dd></div>
          <div className="min-w-0"><dt className="text-muted-foreground">Modell / Regelversion</dt><dd className="break-all">{text(value.tax_model_version)} / {text(value.tax_rule_version)}</dd></div>
          {selected && <div className="min-w-0"><dt className="text-muted-foreground">Unterstützung laut Katalog</dt><dd><Support support={selected.support} /></dd></div>}
          {selected?.blocking_reason && <div className="min-w-0"><dt className="text-muted-foreground">Sperrgrund</dt><dd className="break-all">{selected.blocking_reason}</dd></div>}
          {subcase?.blocking_reason && <div className="min-w-0"><dt className="text-muted-foreground">Sperrgrund des Unterfalls</dt><dd className="break-all">{subcase.blocking_reason}</dd></div>}
          {selected && <div className="min-w-0 sm:col-span-2"><dt className="text-muted-foreground">Pflichtfelder laut Katalog</dt><dd className="break-all">{[...new Set([...selected.required_fields, ...(subcase?.required_fields ?? [])])].join(", ") || "Keine"}</dd></div>}
          <div className="min-w-0 sm:col-span-2"><dt className="text-muted-foreground">Steuerkontext</dt><dd>{value.tax_context ? <pre className="max-w-full whitespace-pre-wrap break-all font-mono">{JSON.stringify(value.tax_context, null, 2)}</pre> : "Nicht übermittelt"}</dd></div>
        </dl>
      </CollapsibleContent>
    </Collapsible>
  </section>
}
