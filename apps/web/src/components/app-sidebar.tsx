"use client";

import {
  ArrowDownUp,
  Car,
  Clock,
  Coins,
  FileText,
  FileWarning,
  Inbox,
  KeyRound,
  Landmark,
  LayoutDashboard,
  Receipt,
  ScrollText,
  Settings,
  Upload,
  Users,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { asList, type Invoice, type Stats } from "@/lib/types";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenuItem,
  useSidebar,
} from "./ui/sidebar";

const NAV = [
  { href: "/", label: "Dashboard", icon: <LayoutDashboard size={18} /> },
  { href: "/bookings", label: "Buchungen", icon: <ArrowDownUp size={18} /> },
  { href: "/documents", label: "Belege", icon: <Inbox size={18} /> },
  { href: "/invoices", label: "Rechnungen", icon: <Receipt size={18} /> },
  { href: "/quotes", label: "Angebote", icon: <FileText size={18} /> },
  { href: "/reminders", label: "Mahnungen", icon: <FileWarning size={18} /> },
  { href: "/assets", label: "Anlagen", icon: <Landmark size={18} /> },
  { href: "/worktime", label: "Arbeitszeit", icon: <Clock size={18} /> },
  { href: "/trips", label: "Fahrten", icon: <Car size={18} /> },
  { href: "/contacts", label: "Kontakte", icon: <Users size={18} /> },
  { href: "/masterdata", label: "Stammdaten", icon: <Coins size={18} /> },
  { href: "/import", label: "Import", icon: <Upload size={18} /> },
  { href: "/export", label: "Export", icon: <ScrollText size={18} /> },
  { href: "/reports", label: "Berichte", icon: <ScrollText size={18} /> },
  { href: "/periods", label: "Periodensperren", icon: <Clock size={18} /> },
  { href: "/filings", label: "Abgabeakte", icon: <ScrollText size={18} /> },
  { href: "/closings", label: "Abschlussvorbereitung", icon: <ScrollText size={18} /> },
];

const SETTINGS_NAV = [
  { href: "/settings/users", label: "Mitglieder", icon: <Users size={18} /> },
  { href: "/settings/tokens", label: "API-Tokens", icon: <KeyRound size={18} /> },
];

function isActive(pathname: string, href: string) {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Badge: offene Bankbuchungen via /v1/stats. Fehler → kein Badge. */
function OpenBookingsBadge() {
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
function OverdueInvoicesBadge() {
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

export function AppSidebar() {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  const openBookings = OpenBookingsBadge();
  const overdueInvoices = OverdueInvoicesBadge();
  const closeMobile = () => setOpenMobile(false);

  return (
    <>
      <SidebarHeader>
        <Link href="/" prefetch={false} onClick={closeMobile} className="hover:no-underline">
          <span className="brand-gradient-text font-display text-lg font-bold tracking-tight">
            VibeAccounting
          </span>
        </Link>
      </SidebarHeader>

      <SidebarContent>
        <nav className="flex flex-col gap-1" aria-label="Hauptnavigation">
          {NAV.map((item) => (
            <SidebarMenuItem
              key={item.href}
              href={item.href}
              active={isActive(pathname, item.href)}
              icon={item.icon}
              label={item.label}
              badge={item.href === "/bookings" ? openBookings : undefined}
              badgeTitle={item.href === "/bookings" ? "Offene Bankbuchungen" : undefined}
              onNavigate={closeMobile}
            />
          ))}
        </nav>

        <SidebarGroupLabel>
          <span className="inline-flex items-center gap-1">
            <Settings size={12} /> Einstellungen
          </span>
        </SidebarGroupLabel>
        <nav className="flex flex-col gap-1" aria-label="Einstellungen">
          {SETTINGS_NAV.map((item) => (
            <SidebarMenuItem
              key={item.href}
              href={item.href}
              active={isActive(pathname, item.href)}
              icon={item.icon}
              label={item.label}
              onNavigate={closeMobile}
            />
          ))}
        </nav>
      </SidebarContent>

      <SidebarFooter>
        <p className="px-2 text-xs muted">Mandantenbezogener Arbeitsbereich</p>
        {overdueInvoices != null && overdueInvoices > 0 && (
          <p className="px-2 text-xs" style={{ color: "var(--danger)" }}>
            {overdueInvoices} überfällige Rechnung{overdueInvoices === 1 ? "" : "en"}
          </p>
        )}
      </SidebarFooter>
    </>
  );
}
