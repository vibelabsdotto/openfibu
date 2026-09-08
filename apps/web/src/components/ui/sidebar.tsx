"use client";

import { Slot } from "@radix-ui/react-slot";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { useIsMobile } from "@/lib/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "./sheet";

type SidebarContextProps = {
  state: "expanded" | "collapsed";
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isMobile: boolean;
  openMobile: boolean;
  setOpenMobile: React.Dispatch<React.SetStateAction<boolean>>;
  toggleSidebar: () => void;
};

const SidebarContext = React.createContext<SidebarContextProps | null>(null);

export function useSidebar() {
  const ctx = React.useContext(SidebarContext);
  if (!ctx) throw new Error("useSidebar must be used within a SidebarProvider.");
  return ctx;
}

export function SidebarProvider({ children }: { children: React.ReactNode }) {
  const isMobile = useIsMobile();
  const [open, setOpen] = React.useState(true);
  const [openMobile, setOpenMobile] = React.useState(false);
  const toggleSidebar = React.useCallback(() => {
    if (isMobile) setOpenMobile((value) => !value);
    else setOpen((value) => !value);
  }, [isMobile]);
  const value = React.useMemo<SidebarContextProps>(
    () => ({ state: open ? "expanded" : "collapsed", open, setOpen, isMobile, openMobile, setOpenMobile, toggleSidebar }),
    [open, isMobile, openMobile, toggleSidebar],
  );

  return (
    <SidebarContext.Provider value={value}>
      <Sheet open={isMobile && openMobile} onOpenChange={setOpenMobile}>
        <div data-slot="sidebar-wrapper" className="flex min-h-svh w-full bg-background text-foreground">
          {children}
        </div>
      </Sheet>
    </SidebarContext.Provider>
  );
}

/** One responsive tree. Radix unmounts the closed drawer and manages focus. */
export function Sidebar({ children, className }: { children: React.ReactNode; className?: string }) {
  const { open, state, isMobile } = useSidebar();
  if (isMobile) {
    return (
      <SheetContent data-sidebar="sidebar" data-state="expanded" className={className}>
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        <SheetDescription className="sr-only">Seiten und Kontoeinstellungen</SheetDescription>
        {children}
      </SheetContent>
    );
  }
  return (
    <>
      <div
        data-slot="sidebar-gap"
        aria-hidden="true"
        className={cn("hidden shrink-0 transition-[width] duration-200 motion-reduce:transition-none md:block", open ? "w-64" : "w-16")}
      />
      <aside
        aria-label="Seitenleiste"
        data-sidebar="sidebar"
        data-state={state}
        className={cn(
          "fixed inset-y-0 left-0 z-40 hidden h-dvh min-h-0 flex-col overflow-hidden border-r border-border bg-sidebar text-sidebar-foreground transition-[width] duration-200 motion-reduce:transition-none md:flex",
          open ? "w-64" : "w-16",
          className,
        )}
      >
        {children}
      </aside>
    </>
  );
}

export const SidebarMobileTrigger = SheetTrigger;

export function SidebarTrigger({ className }: { className?: string }) {
  const { open, toggleSidebar } = useSidebar();
  const label = open ? "Seitenleiste einklappen" : "Seitenleiste ausklappen";
  return (
    <Button variant="ghost" size="icon" onClick={toggleSidebar} className={className} aria-label={label} title={label} aria-expanded={open}>
      {open ? <PanelLeftClose /> : <PanelLeftOpen />}
    </Button>
  );
}

export function SidebarHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-sidebar="header" className={cn("flex shrink-0 items-center gap-1 p-2", className)} {...props} />;
}

export function SidebarContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-sidebar="content" className={cn("min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-2 pb-3", className)} {...props} />;
}

export function SidebarFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-sidebar="footer" className={cn("shrink-0 border-t border-sidebar-border p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]", className)} {...props} />;
}

export function SidebarGroupLabel({ className, ...props }: React.ComponentProps<"p">) {
  const { open, isMobile } = useSidebar();
  return <p data-sidebar="group-label" className={cn("px-2 pt-4 pb-2 text-xs font-medium text-muted-foreground", !open && !isMobile && "sr-only", className)} {...props} />;
}

export function SidebarMenuButton({ asChild = false, isActive = false, className, ...props }: React.ComponentProps<"button"> & { asChild?: boolean; isActive?: boolean }) {
  const Component = asChild ? Slot : "button";
  return (
    <Component
      data-sidebar="menu-button"
      data-active={isActive}
      className={cn(
        "relative flex min-h-11 min-w-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-sm outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground hover:no-underline focus-visible:ring-2 focus-visible:ring-sidebar-ring data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium data-[active=true]:text-sidebar-accent-foreground data-[state=open]:bg-sidebar-accent disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export function SidebarMenuItem({ href, active, icon, label, badge, badgeTitle, onNavigate }: {
  href: string;
  active: boolean;
  icon: React.ReactNode;
  label: string;
  badge?: number | null;
  badgeTitle?: string;
  onNavigate?: () => void;
}) {
  const { open, isMobile } = useSidebar();
  const collapsed = !open && !isMobile;
  const hasBadge = badge != null && badge > 0;
  return (
    <SidebarMenuButton asChild isActive={active} className={cn("text-muted-foreground", collapsed && "justify-center px-0")}>
      <Link href={href} prefetch={false} onClick={onNavigate} aria-current={active ? "page" : undefined} title={collapsed ? label : undefined}>
        <span className="shrink-0" aria-hidden="true">{icon}</span>
        <span className={collapsed ? "sr-only" : "min-w-0 flex-1 truncate"}>{label}</span>
        {hasBadge && (
          <span className={cn("badge", collapsed && "absolute top-0.5 right-0 min-w-4 px-1 text-[10px]")} title={badgeTitle ?? label} aria-label={`${badge} ${badgeTitle ?? label}`}>
            {badge}
          </span>
        )}
      </Link>
    </SidebarMenuButton>
  );
}
