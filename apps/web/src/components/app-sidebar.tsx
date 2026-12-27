"use client"

import * as React from "react"
import Link from "@/lib/navigation"
import { quiet } from "@/lib/resources"
import { usePathname } from "@/lib/navigation"
import { useQueryClient } from "@tanstack/react-query"
import { useRouter } from "@tanstack/react-router"
import {
  ArrowRightLeftIcon,
  BookOpenIcon,
  ChartNoAxesCombinedIcon,
  ContactRoundIcon,
  FileTextIcon,
  HeartHandshakeIcon,
  LandmarkIcon,
  LayersIcon,
  LayoutDashboardIcon,
  ReceiptTextIcon,
  SettingsIcon,
  UsersIcon,
} from "lucide-react"
import { InstalledVersion } from "@/components/installed-version"
import { LegalLinks } from "@/components/legal-links"
import { NavUser } from "@/components/nav-user"
import { OpenFibuLogo } from "@/components/openfibu-logo"
import { useCompanyForm } from "@/lib/company-form"
import type { SessionUser } from "@/lib/server-auth"
import { useUpdateAvailable } from "@/lib/updates"
import { Kbd } from "@/components/ui/kbd"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

const navigation = [
  { href: "/", label: "Übersicht", icon: LayoutDashboardIcon },
  { href: "/invoices", label: "Rechnungen", icon: FileTextIcon },
  { href: "/documents", label: "Belege", icon: ReceiptTextIcon },
  { href: "/transactions", label: "Umsätze", icon: ArrowRightLeftIcon },
  { href: "/bookkeeping", label: "Buchhaltung", icon: BookOpenIcon },
  { href: "/reports", label: "Steuern", icon: ChartNoAxesCombinedIcon },
  { href: "/contacts", label: "Kontakte", icon: ContactRoundIcon },
] as const

const noSubscription = () => () => {}

function useIsApplePlatform() {
  return React.useSyncExternalStore(
    noSubscription,
    () => /Mac|iPhone|iPad/.test(navigator.platform),
    () => false,
  )
}

/**
 * Gets the main pages ready, code and data, one after another while nothing
 * else loads. A write makes some of the data outdated: once a series of
 * writes is over it is read again, a single time. A hidden tab reads nothing.
 */
const seriesEnds = 5000
function useIdlePages(hrefs: string) {
  const router = useRouter()
  const queryClient = useQueryClient()
  React.useEffect(() => {
    let waiting: string[] = []
    let timer: ReturnType<typeof setTimeout>
    let round = 0
    const step = async (mine: number) => {
      // What fails here is requested again by the click.
      if (quiet(queryClient)) await router.preloadRoute({ to: waiting.shift() as "/" }).catch(() => undefined)
      if (mine === round && waiting.length) timer = setTimeout(step, 100, mine)
    }
    const start = (delay: number) => {
      clearTimeout(timer)
      waiting = hrefs.split(" ")
      timer = setTimeout(step, delay, ++round)
    }
    const first = () => start(100)
    const again = () => start(seriesEnds)
    if (document.readyState === "complete") first()
    else window.addEventListener("load", first, { once: true })
    window.addEventListener("openfibu:change", again)
    return () => {
      round = -1
      clearTimeout(timer)
      window.removeEventListener("load", first)
      window.removeEventListener("openfibu:change", again)
    }
  }, [router, queryClient, hrefs])
}

export function AppSidebar({ user, ...props }: React.ComponentProps<typeof Sidebar> & { user: SessionUser }) {
  const pathname = usePathname()
  const company = useCompanyForm(user.id)
  const updateAvailable = useUpdateAvailable()
  const items = [
    ...navigation,
    ...(company?.charitable ? [{ href: "/nonprofit", label: "Gemeinnützigkeit", icon: HeartHandshakeIcon }] : []),
    ...(company?.spheres && !company.charitable ? [{ href: "/nonprofit", label: "Bereiche", icon: LayersIcon }] : []),
    ...(company?.donations ? [{ href: "/nonprofit", label: "Spenden", icon: HeartHandshakeIcon }] : []),
    ...(company?.memberRole ? [{ href: "/members", label: company.memberRole.label_plural, icon: UsersIcon }] : []),
    ...(company?.publicBody ? [{ href: "/public-business", label: "Betrieb", icon: LandmarkIcon }] : []),
  ]
  useIdlePages([...new Set(items.map((item) => item.href)), "/settings/company"].join(" "))
  const { state, isMobile, openMobile, setOpenMobile } = useSidebar()
  const apple = useIsApplePlatform()
  const collapsed = !isMobile && state === "collapsed"
  const toggleLabel = isMobile
    ? "Navigation schließen"
    : collapsed ? "Seitenleiste aufklappen" : "Seitenleiste einklappen"

  function isActive(href: string) {
    return pathname === href || (href !== "/" && pathname.startsWith(`${href}/`))
  }

  return (
    <>
      {/* Mobile top bar. globals.css stacks it above the page content. */}
      <header
        data-slot="mobile-topbar"
        className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-background px-3 md:hidden"
      >
        <SidebarTrigger aria-label="Navigation öffnen" aria-expanded={openMobile} />
        <Link href="/" className="flex items-center gap-2 rounded-md text-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          <OpenFibuLogo className="size-7" />
          OpenFibu
        </Link>
      </header>
      <Sidebar collapsible="icon" {...props}>
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem className="flex items-center gap-1 group-data-[collapsible=icon]:flex-col">
              <SidebarMenuButton
                size="lg"
                className="flex-1"
                render={<Link href="/" aria-label="OpenFibu, zur Übersicht" onClick={() => setOpenMobile(false)} />}
              >
                <OpenFibuLogo className="size-8!" />
                <span className="font-semibold">OpenFibu</span>
              </SidebarMenuButton>
              <Tooltip>
                <TooltipTrigger
                  render={<SidebarTrigger aria-label={toggleLabel} aria-expanded={isMobile ? openMobile : !collapsed} />}
                />
                <TooltipContent side={collapsed ? "right" : "bottom"}>
                  {toggleLabel}
                  {!isMobile && <Kbd>{apple ? "⌘B" : "Strg+B"}</Kbd>}
                </TooltipContent>
              </Tooltip>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                {items.map((item) => (
                  <SidebarMenuItem key={item.href}>
                    <SidebarMenuButton
                      isActive={isActive(item.href)}
                      tooltip={item.label}
                      render={
                        <Link
                          href={item.href}
                          aria-current={isActive(item.href) ? "page" : undefined}
                          onClick={() => setOpenMobile(false)}
                        />
                      }
                    >
                      <item.icon />
                      <span>{item.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                isActive={isActive("/settings")}
                tooltip="Einstellungen"
                render={
                  <Link
                    href={updateAvailable ? "/settings/updates" : "/settings/company"}
                    aria-current={isActive("/settings") ? "page" : undefined}
                    onClick={() => setOpenMobile(false)}
                  />
                }
              >
                <SettingsIcon />
                <span>Einstellungen</span>
              </SidebarMenuButton>
              {updateAvailable && <SidebarMenuBadge>Update</SidebarMenuBadge>}
            </SidebarMenuItem>
          </SidebarMenu>
          <NavUser user={user} />
          <LegalLinks newTab className="justify-start px-2 pb-1 group-data-[collapsible=icon]:hidden" />
          <InstalledVersion onNavigate={() => setOpenMobile(false)} />
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
    </>
  )
}
