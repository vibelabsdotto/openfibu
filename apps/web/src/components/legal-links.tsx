import { cn } from "cn"

// Rechtstexte liegen zentral bei der VibeLabs UG auf vibelabs.to.
const links = [
  { href: "https://vibelabs.to/de/imprint", label: "Impressum" },
  { href: "https://vibelabs.to/de/privacy#openfibu", label: "Datenschutz" },
]

export function LegalLinks({
  newTab = false,
  className,
  ...props
}: React.ComponentProps<"nav"> & { newTab?: boolean }) {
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
