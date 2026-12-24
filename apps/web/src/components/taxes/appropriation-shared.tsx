import { AlertCircleIcon, InfoIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import type { Finding, PlannedBooking } from "@/lib/appropriations"
import { formatDate, formatMinor } from "@/lib/format"

export function Amounts({ rows, total }: { rows: [string, number][]; total?: [string, number] }) {
  return <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 text-sm">
    {rows.map(([label, value], index) => <div key={`${label}:${index}`} className="contents"><dt className="min-w-0 break-words text-muted-foreground">{label}</dt><dd className="text-right tabular-nums">{formatMinor(value)}</dd></div>)}
    {total && <div className="contents font-medium"><dt className="border-t pt-1.5">{total[0]}</dt><dd className="border-t pt-1.5 text-right tabular-nums">{formatMinor(total[1])}</dd></div>}
  </dl>
}

export function Findings({ blockers, warnings }: { blockers: Finding[]; warnings: Finding[] }) {
  const list = (items: Finding[]) => <ul className="flex flex-col gap-1">{items.map((item) => <li key={`${item.code}:${item.message}`}>{item.message}</li>)}</ul>
  return <>
    {blockers.length > 0 && <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Das fehlt noch</AlertTitle><AlertDescription>{list(blockers)}</AlertDescription></Alert>}
    {warnings.length > 0 && <Alert role="note"><InfoIcon /><AlertTitle>Hinweis</AlertTitle><AlertDescription>{list(warnings)}</AlertDescription></Alert>}
  </>
}

export function PlannedBookings({ bookings }: { bookings: (PlannedBooking & { id?: string })[] }) {
  return <ul className="divide-y rounded-lg border">{bookings.map((booking, index) => <li key={booking.id ?? index} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 px-3 py-2 text-sm">
    <span className="min-w-0 break-words">{booking.text}</span><span className="text-right tabular-nums">{formatMinor(booking.amount)}</span>
    <span className="col-span-2 text-xs text-muted-foreground tabular-nums">{formatDate(booking.date)}, {booking.debit} an {booking.credit}</span>
  </li>)}</ul>
}
