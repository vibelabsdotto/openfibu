import { getRouteApi } from "@tanstack/react-router"
import { cn } from "cn"

const root = getRouteApi("__root__")

export function LegalLinks({
  newTab = false,
  className,
  ...props
}: React.ComponentProps<"nav"> & { newTab?: boolean }) {
  const links = root.useLoaderData()
  if (!links?.length) return null
  return (
    <nav
      aria-label="Rechtliches"
      className={cn("flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground", className)}
      {...props}
    >
      {links.map((link) => (
        <a
          key={link.href}
          href={link.href}
          {...(newTab ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          className="rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {link.label}
        </a>
      ))}
    </nav>
  )
}
