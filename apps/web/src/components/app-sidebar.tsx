"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import {
  ArrowRightLeftIcon,
  BookOpenIcon,
  ChartNoAxesCombinedIcon,
  ContactRoundIcon,
  FileTextIcon,
  LayoutDashboardIcon,
  ReceiptTextIcon,
  SettingsIcon,
} from "lucide-react"
import { LegalLinks } from "@/components/legal-links"
import { NavUser } from "@/components/nav-user"
import { OpenFibuLogo } from "@/components/openfibu-logo"
import type { SessionUser } from "@/lib/server-auth"
import { Kbd } from "@/components/ui/kbd"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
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
]

const noSubscription = () => () => {}

function useIsApplePlatform() {
  return React.useSyncExternalStore(
    noSubscription,
    () => /Mac|iPhone|iPad/.test(navigator.platform),
    () => false,
  )
}

export function AppSidebar({ user, ...props }: React.ComponentProps<typeof Sidebar> & { user: SessionUser }) {
  const pathname = usePathname()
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
                render={<Link href="/" aria-label="OpenFibu, zur Übersicht" onNavigate={() => setOpenMobile(false)} />}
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
                {navigation.map((item) => (
                  <SidebarMenuItem key={item.href}>
                    <SidebarMenuButton
                      isActive={isActive(item.href)}
                      tooltip={item.label}
                      render={
                        <Link
                          href={item.href}
                          aria-current={isActive(item.href) ? "page" : undefined}
                          onNavigate={() => setOpenMobile(false)}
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
                    href="/settings/company"
                    aria-current={isActive("/settings") ? "page" : undefined}
                    onNavigate={() => setOpenMobile(false)}
                  />
                }
              >
                <SettingsIcon />
                <span>Einstellungen</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
          <NavUser user={user} />
          <LegalLinks newTab className="justify-start px-2 pb-1 group-data-[collapsible=icon]:hidden" />
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
    </>
  )
}
