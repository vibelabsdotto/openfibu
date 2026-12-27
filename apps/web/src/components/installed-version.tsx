import Link from "@/lib/navigation"
import { useUpdates, versionLabel } from "@/lib/updates"

/** The installed version at the end of the sidebar. The line keeps its place
 * while the answer is on its way, so nothing above it moves. */
export function InstalledVersion({ onNavigate }: { onNavigate?: () => void }) {
  const { isOwner, updates } = useUpdates()
  if (!isOwner) return null
  return (
    <div className="h-5 px-2 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
      {updates && (
        <Link
          href="/settings/updates"
          onClick={onNavigate}
          className="rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {versionLabel(updates.current)}
        </Link>
      )}
    </div>
  )
}
