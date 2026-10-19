import { cn } from "cn"

// Rechtstexte: eigene Adressen per NEXT_PUBLIC_IMPRINT_URL/NEXT_PUBLIC_PRIVACY_URL
// (beim Build gesetzt), sonst die zentralen Texte der VibeLabs UG.
function legalUrl(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim()
  return trimmed && /^https?:\/\//i.test(trimmed) ? trimmed : fallback
}

const links = [
  { href: legalUrl(process.env.NEXT_PUBLIC_IMPRINT_URL, "https://vibelabs.to/de/imprint"), label: "Impressum" },
  { href: legalUrl(process.env.NEXT_PUBLIC_PRIVACY_URL, "https://vibelabs.to/de/privacy#openfibu"), label: "Datenschutz" },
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
