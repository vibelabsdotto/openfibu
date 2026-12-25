"use client"

import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { cn } from "cn"

/** A view selector with Base UI's tab semantics and keyboard navigation. */
function PillTabs({
  className,
  orientation = "horizontal",
  ...props
}: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      data-slot="pill-tabs"
      orientation={orientation}
      className={(state) =>
        cn(
          "flex min-h-0 min-w-0 gap-4 data-horizontal:flex-col data-vertical:flex-row",
          typeof className === "function" ? className(state) : className,
        )
      }
      {...props}
    />
  )
}

function PillTabsList({
  className,
  children,
  ...props
}: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List
      data-slot="pill-tabs-list"
      className={(state) =>
        cn(
          "relative isolate inline-flex h-11 w-62 max-w-full shrink-0 items-center rounded-full border border-border/60 bg-muted/35 p-1 data-vertical:h-auto data-vertical:w-fit data-vertical:flex-col",
          typeof className === "function" ? className(state) : className,
        )
      }
      {...props}
    >
      {children}
      <TabsPrimitive.Indicator
        data-slot="pill-tabs-indicator"
        renderBeforeHydration
        className="pointer-events-none absolute top-0 left-0 -z-1 h-(--active-tab-height) w-(--active-tab-width) translate-x-(--active-tab-left) translate-y-(--active-tab-top) rounded-full border border-border bg-accent shadow-xs transition-[translate,width,height] duration-200 ease-out motion-reduce:transition-none"
      />
    </TabsPrimitive.List>
  )
}

function PillTabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="pill-tabs-trigger"
      className={(state) =>
        cn(
          "relative inline-flex h-full min-w-0 flex-1 items-center justify-center gap-2 rounded-full border border-transparent bg-transparent px-3 py-1 text-sm font-medium text-muted-foreground outline-none select-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 data-active:text-foreground data-vertical:w-full motion-reduce:transition-none [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
          typeof className === "function" ? className(state) : className,
        )
      }
      {...props}
    />
  )
}

/** Leave keepMounted unset for request-backed panels such as PDF previews. */
function PillTabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="pill-tabs-content"
      className={(state) =>
        cn(
          "min-h-0 min-w-0 flex-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring inert:hidden [[hidden]]:hidden",
          typeof className === "function" ? className(state) : className,
        )
      }
      {...props}
    />
  )
}

export { PillTabs, PillTabsList, PillTabsTrigger, PillTabsContent }
