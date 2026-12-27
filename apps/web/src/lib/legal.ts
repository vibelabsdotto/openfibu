import { createServerFn } from "@tanstack/react-start"

// Rechtstexte des Betreibers: IMPRINT_URL und PRIVACY_URL zur Laufzeit oder
// NEXT_PUBLIC_IMPRINT_URL und NEXT_PUBLIC_PRIVACY_URL beim Build. Ohne Adresse
// erscheint kein Link.
export type LegalLink = { href: string; label: string }

export function legalLinksOf(imprint: string | undefined, privacy: string | undefined): LegalLink[] {
  return [
    { href: imprint?.trim() ?? "", label: "Impressum" },
    { href: privacy?.trim() ?? "", label: "Datenschutz" },
  ].filter(({ href }) => /^https?:\/\//i.test(href))
}

export const loadLegalLinks = createServerFn({ method: "GET" }).handler(async () =>
  legalLinksOf(
    process.env.IMPRINT_URL || import.meta.env.PUBLIC_IMPRINT_URL,
    process.env.PRIVACY_URL || import.meta.env.PUBLIC_PRIVACY_URL,
  ),
)
