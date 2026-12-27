"use client"

import Link from "@/lib/navigation"
import { usePathname } from "@/lib/navigation"
import { Building2Icon, LandmarkIcon, RefreshCwIcon, UserRoundIcon, UsersIcon } from "lucide-react"
import { cn } from "cn"
import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { useUpdateAvailable } from "@/lib/updates"

const sections = [
  { href: "/settings/company", label: "Unternehmen", icon: Building2Icon },
  { href: "/settings/users", label: "Benutzer und Zugriff", icon: UsersIcon },
  { href: "/settings/banking", label: "Bankzugänge", icon: LandmarkIcon },
  { href: "/settings/profile", label: "Profil", icon: UserRoundIcon },
  { href: "/settings/updates", label: "Updates", icon: RefreshCwIcon },
] as const

export function SettingsNav() {
  const pathname = usePathname()
  const updateAvailable = useUpdateAvailable()
  return (
    <nav aria-label="Einstellungen" className="-mx-1 overflow-x-auto px-1 md:mx-0 md:overflow-visible md:px-0">
      <ul className="grid grid-cols-2 gap-1 sm:flex md:flex-col">
        {sections.map((section) => {
          const active = pathname === section.href || pathname.startsWith(`${section.href}/`)
          return (
            <li key={section.href} className="shrink-0">
              <Link
                href={section.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  buttonVariants({ variant: "ghost" }),
                  "w-full justify-start text-muted-foreground max-sm:px-2",
                  active && "bg-muted text-foreground hover:bg-muted",
                )}
              >
                <section.icon data-icon="inline-start" className="max-md:hidden" />
                {section.label}
                {section.href === "/settings/updates" && updateAvailable && <Badge variant="secondary">Neu</Badge>}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
