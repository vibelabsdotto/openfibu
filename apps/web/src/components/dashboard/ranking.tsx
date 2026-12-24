import { formatMinor } from "@/lib/format"
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"
import { Pie, PieChart } from "recharts"
export type RankedValue = { id: string; name: string; amount: number }
const fills = ["var(--chart-5)", "var(--chart-4)", "var(--chart-3)", "var(--chart-2)", "var(--chart-1)"]

export default function Ranking({ rows }: { rows: RankedValue[] }) {
  const data = rows.map((row, index) => ({ ...row, fill: fills[index] }))
  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row">
      <ChartContainer
        config={{ amount: { label: "Nettowert" } }}
        className="size-40 shrink-0"
        aria-label="Verteilung der fünf größten Nettowerte"
      >
        <PieChart accessibilityLayer>
          <ChartTooltip
            content={
              <ChartTooltipContent
                hideLabel
                formatter={(value, _name, item) => (
                  <div className="flex max-w-64 items-center gap-3">
                    <span className="truncate">{String(item.payload.name)}</span>
                    <span className="font-medium tabular-nums">{formatMinor(Number(value))}</span>
                  </div>
                )}
              />
            }
          />
          <Pie
            data={data}
            dataKey="amount"
            nameKey="name"
            innerRadius={50}
            outerRadius={72}
            paddingAngle={2}
            stroke="var(--card)"
            isAnimationActive={false}
          />
        </PieChart>
      </ChartContainer>
      <ol className="flex w-full min-w-0 flex-col gap-4">
        {rows.map((row, index) => (
          <li key={row.id} className="flex min-w-0 items-start gap-2">
            <span
              aria-hidden="true"
              className="mt-1.5 size-2 shrink-0 rounded-full"
              style={{ backgroundColor: fills[index] }}
            />
            <div className="min-w-0 flex-1">
              <p className="truncate" title={row.name}>
                {row.name}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">{formatMinor(row.amount)}</p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  )
}
