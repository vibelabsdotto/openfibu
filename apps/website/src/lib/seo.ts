import { FOUNDER_URL, GITHUB_URL, SITE_NAME, SITE_ORIGIN } from "./site";

export type JsonLd = Record<string, unknown>;

const ORGANIZATION_ID = `${SITE_ORIGIN}/#organization`;
const WEBSITE_ID = `${SITE_ORIGIN}/#website`;

export const absoluteUrl = (pathname: string): string => new URL(pathname, SITE_ORIGIN).href;

/** The home page is the origin itself, every other page has no trailing slash. */
export const pageUrl = (pathname: string): string => absoluteUrl(pathname).replace(/\/$/, "");

export const organizationJsonLd = (): JsonLd => ({
  "@type": "Organization",
  "@id": ORGANIZATION_ID,
  name: "VibeLabs",
  url: FOUNDER_URL,
  founder: { "@type": "Person", name: "Max Mannstein" },
  sameAs: ["https://github.com/vibelabsdotto"],
});

export const websiteJsonLd = (): JsonLd => ({
  "@type": "WebSite",
  "@id": WEBSITE_ID,
  name: SITE_NAME,
  url: SITE_ORIGIN,
  inLanguage: "de",
  publisher: { "@id": ORGANIZATION_ID },
});

export const softwareJsonLd = (description: string): JsonLd => ({
  "@type": "SoftwareApplication",
  "@id": `${SITE_ORIGIN}/#software`,
  name: SITE_NAME,
  description,
  url: SITE_ORIGIN,
  downloadUrl: absoluteUrl("/installieren"),
  applicationCategory: "FinanceApplication",
  operatingSystem: "macOS, Windows, Linux",
  license: "https://opensource.org/license/mit",
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "EUR" },
  publisher: { "@id": ORGANIZATION_ID },
  sameAs: [GITHUB_URL],
});

export const breadcrumbJsonLd = (items: ReadonlyArray<{ name: string; path: string }>): JsonLd => ({
  "@type": "BreadcrumbList",
  itemListElement: items.map((item, index) => ({
    "@type": "ListItem",
    position: index + 1,
    name: item.name,
    item: absoluteUrl(item.path),
  })),
});

export const jsonLdGraph = (nodes: ReadonlyArray<JsonLd>): string =>
  // `<` is escaped so page text inside the graph can never close the script tag.
  JSON.stringify({ "@context": "https://schema.org", "@graph": nodes }).replace(/</g, "\\u003c");
