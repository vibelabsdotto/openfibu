import { useEffect, useState } from "react"
import { cn } from "cn"
import { RefreshCwIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

/**
 * Reload action with visible progress. It stays enabled while loading, so it
 * keeps the keyboard focus, and turns long enough to be noticed.
 */
export function RefreshButton({
  label,
  hint = "Neu laden",
  refreshing,
  disabled,
  variant = "outline",
  onClick,
}: {
  label: string
  hint?: string
  refreshing: boolean
  disabled?: boolean
  variant?: "outline" | "ghost"
  onClick: () => void
}) {
  const [clicked, setClicked] = useState(0)
  useEffect(() => {
    if (!clicked) return
    const timer = setTimeout(() => setClicked(0), 600)
    return () => clearTimeout(timer)
  }, [clicked])
  const active = refreshing || clicked > 0
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant={variant}
            size="icon"
            aria-label={label}
            aria-busy={active}
            disabled={disabled}
            onClick={() => {
              if (active) return
              setClicked((value) => value + 1)
              onClick()
            }}
          />
        }
      >
        <RefreshCwIcon className={cn(active && "motion-safe:animate-spin")} />
        <span role="status" className="sr-only">
          {clicked > 0 ? "Wird aktualisiert" : ""}
        </span>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  )
}
