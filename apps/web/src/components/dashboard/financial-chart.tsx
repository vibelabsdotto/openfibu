import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts"
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"
import {formatMinor} from "@/lib/format"
const chartConfig = {
  income: { label: "Erträge", color: "var(--chart-4)" },
  expense: { label: "Aufwendungen", color: "var(--chart-1)" },
} satisfies ChartConfig

const axisFormat = new Intl.NumberFormat("de-DE", {
  style: "currency",
  currency: "EUR",
  maximumFractionDigits: 0,
})

export default function FinancialChart({chartData,year,axis}:{chartData:{label:string;income:number;expense:number}[]; year:string; axis:{domain:[number,number];ticks:number[]}}) {
  return (
                <ChartContainer
                  config={chartConfig}
                  className="h-64 w-full"
                  aria-label={`Monatsverlauf ${year}, Erträge und Aufwendungen in Euro`}
                >
                  <AreaChart
                    accessibilityLayer
                    data={chartData}
                    margin={{ top: 12, left: 0, right: 12, bottom: 0 }}
                  >
                    <CartesianGrid vertical={false} />
                    <XAxis
                      dataKey="label"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={10}
                      minTickGap={24}
                    />
                    <YAxis
                      tickLine={false}
                      axisLine={false}
                      width={72}
                      tickFormatter={(value) => axisFormat.format(value)}
                      domain={axis.domain}
                      ticks={axis.ticks}
                      interval={0}
                    />
                    <ReferenceLine y={0} stroke="var(--border)" />
                    <ChartTooltip
                      content={
                        <ChartTooltipContent
                          formatter={(value, name) => (
                            <div className="flex min-w-44 items-center justify-between gap-4">
                              <span className="text-muted-foreground">
                                {name === "income" ? "Erträge" : "Aufwendungen"}
                              </span>
                              <span className="font-medium tabular-nums">
                                {formatMinor(Math.round(Number(value) * 10000))}
                              </span>
                            </div>
                          )}
                        />
                      }
                    />
                    <Area
                      type="linear"
                      dataKey="expense"
                      stroke="var(--color-expense)"
                      fill="var(--color-expense)"
                      fillOpacity={0.18}
                      strokeWidth={2}
                      isAnimationActive={false}
                    />
                    <Area
                      type="linear"
                      dataKey="income"
                      stroke="var(--color-income)"
                      fill="var(--color-income)"
                      fillOpacity={0.08}
                      strokeWidth={2}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ChartContainer>
  )
}
