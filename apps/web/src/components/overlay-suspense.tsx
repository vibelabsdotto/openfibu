import { Suspense, type ReactNode } from "react"
import { Spinner } from "@/components/ui/spinner"

/** Keeps the page and its opener mounted while an overlay loads its code. */
export function OverlaySuspense({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div
          role="status"
          className="fixed right-4 bottom-4 z-50 flex items-center gap-2 rounded-lg border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md animate-in fade-in delay-300 fill-mode-both"
        >
          <Spinner aria-hidden />
          Wird geöffnet
        </div>
      }
    >
      {children}
    </Suspense>
  )
}
