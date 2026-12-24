import { createFileRoute, Outlet } from "@tanstack/react-router"
import { SettingsNav } from "@/components/settings/settings-nav"
export const Route = createFileRoute("/_app/settings")({
  component: () => (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-4 md:p-8">
      <h1 id="settings-title" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">
        Einstellungen
      </h1>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6 md:grid-cols-[13rem_minmax(0,1fr)] md:gap-10">
        <SettingsNav />
        <div className="flex min-w-0 flex-col gap-10">
          <Outlet />
        </div>
      </div>
    </div>
  ),
})
