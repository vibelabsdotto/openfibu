"use client";

import {
  ArrowDownUp,
  Car,
  Clock,
  DatabaseBackup,
  Inbox,
  Landmark,
  LayoutDashboard,
  Receipt,
  ScrollText,
  Settings,
  Users,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { isNavigationActive } from "@/lib/navigation";
import { asList, type Invoice, type Stats } from "@/lib/types";
import { AccountMenu } from "./account-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "./ui/sidebar";

const NAV_GROUPS = [
  [{ href: "/", label: "Dashboard", icon: <LayoutDashboard size={18} /> }],
  [
    { href: "/bookings", label: "Buchungen", icon: <ArrowDownUp size={18} /> },
    { href: "/documents", label: "Belege", icon: <Inbox size={18} /> },
    { href: "/invoices", label: "Rechnungen", icon: <Receipt size={18} /> },
    { href: "/contacts", label: "Kontakte", icon: <Users size={18} /> },
    { href: "/assets", label: "Anlagen", icon: <Landmark size={18} /> },
    { href: "/worktime", label: "Arbeitszeit", icon: <Clock size={18} /> },
    { href: "/trips", label: "Fahrten", icon: <Car size={18} /> },
  ],
  [
    { href: "/reports", label: "Berichte & Abschluss", icon: <ScrollText size={18} /> },
    { href: "/import", label: "Datenübertragung", icon: <DatabaseBackup size={18} /> },
  ],
];

/** Badge: offene Bankbuchungen via /v1/stats. Fehler → kein Badge. */
function useOpenBookings() {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const stats = await apiFetch<Stats>("/v1/stats");
        if (!cancelled) setCount(stats.openBookings ?? null);
      } catch {
        if (!cancelled) setCount(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return count;
}

/** Badge: überfällige Rechnungen. Fehler → kein Badge. */
function useOverdueInvoices() {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await apiFetch<unknown>("/v1/invoices?overdue=true&limit=100");
        if (!cancelled) setCount(asList<Invoice>(data, "invoices").length);
      } catch {
        if (!cancelled) setCount(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return count;
}

export function AppSidebar({ userEmail, userName }: { userEmail: string; userName?: string }) {
  const pathname = usePathname();
  const { open, isMobile, setOpenMobile } = useSidebar();
  const openBookings = useOpenBookings();
  const overdueInvoices = useOverdueInvoices();
  const closeMobile = () => setOpenMobile(false);
  const collapsed = !open && !isMobile;

  return (
    <Sidebar>
      <SidebarHeader className={isMobile ? "pr-14" : undefined}>
        {!collapsed && <Link href="/" prefetch={false} onClick={closeMobile} className="flex min-h-11 min-w-0 flex-1 items-center px-2 hover:no-underline">
          <span className="brand-gradient-text truncate font-display text-base font-bold tracking-tight">
            VibeAccounting
          </span>
        </Link>}
        {!isMobile && <SidebarTrigger />}
      </SidebarHeader>

      <SidebarContent>
        <nav className="flex flex-col gap-4" aria-label="Hauptnavigation">
          {NAV_GROUPS.map((group) => (
            <div key={group[0].href} className="flex flex-col gap-1">
              {group.map((item) => (
                <SidebarMenuItem
                  key={item.href}
                  href={item.href}
                  active={isNavigationActive(pathname, item.href)}
                  icon={item.icon}
                  label={item.label}
                  badge={item.href === "/bookings" ? openBookings : item.href === "/invoices" ? overdueInvoices : undefined}
                  badgeTitle={item.href === "/bookings" ? "Offene Bankbuchungen" : item.href === "/invoices" ? "Überfällige Rechnungen" : undefined}
                  onNavigate={closeMobile}
                />
              ))}
            </div>
          ))}
        </nav>
      </SidebarContent>

      <SidebarFooter className="space-y-1">
        <SidebarMenuItem href="/masterdata" label="Einstellungen" icon={<Settings size={18} />} active={isNavigationActive(pathname, "/masterdata")} onNavigate={closeMobile} />
        <AccountMenu userEmail={userEmail} userName={userName} />
      </SidebarFooter>
    </Sidebar>
  );
}
