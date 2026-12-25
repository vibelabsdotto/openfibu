import { cn } from "cn"

// Rechtstexte des Betreibers: NEXT_PUBLIC_IMPRINT_URL und NEXT_PUBLIC_PRIVACY_URL
// beim Build setzen. Ohne Adresse erscheint kein Link.
function legalUrl(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed && /^https?:\/\//i.test(trimmed) ? trimmed : null
}

const links = [
  { href: legalUrl(import.meta.env.PUBLIC_IMPRINT_URL), label: "Impressum" },
  { href: legalUrl(import.meta.env.PUBLIC_PRIVACY_URL), label: "Datenschutz" },
].flatMap(({ href, label }) => (href ? [{ href, label }] : []))

export function LegalLinks({
  newTab = false,
  className,
  ...props
}: React.ComponentProps<"nav"> & { newTab?: boolean }) {
  if (!links.length) return null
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
