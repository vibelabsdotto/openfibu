import type { ReactNode } from "react"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Field, FieldLabel } from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { formatDate } from "@/lib/format"
import type { FiscalYear } from "@/lib/appropriations"

/** Heading of a report by fiscal year, with the steps to other years. */
export function ReportHeading({ id, title, year, range, onYear, badge, children }: { id: string; title: string; year: number; range?: FiscalYear; onYear: (year: number) => void; badge?: string; children?: ReactNode }) {
  return <div className="flex flex-wrap items-start justify-between gap-3">
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={id} className="text-lg font-semibold">{title} {year}</h2>
        {badge && <Badge variant="outline">{badge}</Badge>}
        {range?.short && <Badge variant="outline">Rumpfjahr</Badge>}
      </div>
      {range && <p className="text-sm text-muted-foreground">Geschäftsjahr {formatDate(range.from)} bis {formatDate(range.to)}</p>}
    </div>
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <ButtonGroup aria-label="Geschäftsjahr">
        <Button variant="outline" size="icon" aria-label="Vorjahr" onClick={() => onYear(year - 1)}><ChevronLeftIcon /></Button>
        <Button variant="outline" className="tabular-nums" tabIndex={-1} aria-live="polite">{year}</Button>
        <Button variant="outline" size="icon" aria-label="Folgejahr" onClick={() => onYear(year + 1)}><ChevronRightIcon /></Button>
      </ButtonGroup>
      {children}
    </div>
  </div>
}

export function DraftSwitch({ id, checked, onChange }: { id: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <Field orientation="horizontal" className="w-auto print:hidden">
    <Switch id={id} checked={checked} onCheckedChange={onChange} />
    <FieldLabel htmlFor={id}>Entwürfe einrechnen</FieldLabel>
  </Field>
}
