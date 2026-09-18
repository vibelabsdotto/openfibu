"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { cn } from "cn"
import { NavUser } from "@/components/nav-user"
import type { SessionUser } from "@/lib/server-auth"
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
import {
  ArrowRightLeftIcon,
  BellRingIcon,
  BookOpenIcon,
  Building2Icon,
  ChartNoAxesCombinedIcon,
  FileTextIcon,
  FilePlus2Icon,
  GalleryVerticalEndIcon,
  LayoutDashboardIcon,
  LayoutTemplateIcon,
  LockIcon,
  ReceiptTextIcon,
  SettingsIcon,
  WalletIcon,
} from "lucide-react"

const navigation = [
  { href: "/", label: "Übersicht", icon: LayoutDashboardIcon },
  { href: "/invoices", label: "Rechnungen", icon: FileTextIcon },
  { href: "/quotes", label: "Angebote", icon: FilePlus2Icon },
  { href: "/invoices/open-items", label: "Offene Posten", icon: WalletIcon },
  { href: "/invoice-templates", label: "Vorlagen", icon: LayoutTemplateIcon },
  { href: "/reminders", label: "Mahnungen", icon: BellRingIcon },
  { href: "/documents", label: "Belege", icon: ReceiptTextIcon },
  { href: "/transactions", label: "Umsätze", icon: ArrowRightLeftIcon },
  { href: "/contacts", label: "Unternehmensdaten", icon: Building2Icon },
  { href: "/bookkeeping", label: "Buchhaltung", icon: BookOpenIcon },
  { href: "/periods", label: "Perioden", icon: LockIcon },
  { href: "/reports", label: "Steuern", icon: ChartNoAxesCombinedIcon },
]

export function AppSidebar({ user, ...props }: React.ComponentProps<typeof Sidebar> & { user: SessionUser }) {
  const pathname = usePathname()
  const { state, isMobile, openMobile, setOpenMobile } = useSidebar()
  const collapsed = !isMobile && state === "collapsed"
  const expanded = isMobile ? openMobile : !collapsed
  const toggleLabel = expanded ? "Seitenleiste einklappen" : "Seitenleiste aufklappen"

  function isActive(href: string) {
    return pathname === href || (href !== "/" && pathname.startsWith(`${href}/`))
  }

  return (
    <>
    {isMobile && (
      <Sidebar collapsible="none" className="sticky top-0 h-svh w-(--sidebar-width-icon) shrink-0 border-r">
        <SidebarHeader className="h-16 items-center justify-center">
          <SidebarTrigger aria-label="Seitenleiste aufklappen" title="Seitenleiste aufklappen" aria-expanded={openMobile} />
        </SidebarHeader>
      </Sidebar>
    )}
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader className={cn("h-16 flex-row items-center", collapsed && "justify-center")}>
        {!collapsed && <SidebarMenu className="flex-1">
          <SidebarMenuItem>
            <SidebarMenuButton render={<Link href="/" onNavigate={() => setOpenMobile(false)} />}>
              <GalleryVerticalEndIcon />
              <span>VibeAccounting</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>}
        <SidebarTrigger aria-label={toggleLabel} title={toggleLabel} aria-expanded={expanded} />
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
                  href="/settings"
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
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
    </>
  )
}
