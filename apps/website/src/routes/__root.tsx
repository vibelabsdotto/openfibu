import { openPanelInit, openPanelScript } from "@/lib/openpanel";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "cn";
import { githubUrl } from "@/lib/github";
import { LogoMark } from "@/components/landing/logo";
import { createRootRoute } from "@tanstack/react-router";
import { NotFound } from "@/components/not-found";
import styles from "@/globals.css?url";
import font from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url";

const clientId = import.meta.env.OPENPANEL_CLIENT_ID;
const footerLinkClass =
  "rounded-sm underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring";

export const Route = createRootRoute({
  shellComponent: RootLayout,
  notFoundComponent: NotFound,
});

function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="de">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="icon" type="image/svg+xml" href="/icon.svg" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <link rel="preload" href={font} as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="stylesheet" href={styles} />
      </head>
      <body className="flex min-h-svh flex-col font-sans antialiased">
        <a
          href="#inhalt"
          className="sr-only focus:not-sr-only focus:absolute focus:left-6 focus:top-4 focus:rounded-lg focus:bg-background focus:p-3 focus:outline-2 focus:outline-ring"
        >
          Zum Inhalt
        </a>
        <header>
          <nav aria-label="Hauptnavigation" className="mx-auto flex min-h-18 max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 py-4">
            <a
              href="/"
              className="flex items-center gap-2.5 rounded-sm text-lg font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            >
              <LogoMark />
              OpenFibu
            </a>
            <div className="flex flex-wrap items-center gap-1">
              <a href="/#ablauf" className={buttonVariants({ variant: "ghost", className: "max-sm:hidden" })}>
                Ablauf
              </a>
              <a href="/#rechtsformen" className={buttonVariants({ variant: "ghost", className: "max-sm:hidden" })}>
                Rechtsformen
              </a>
              <a href="/#umfang" className={buttonVariants({ variant: "ghost", className: "max-sm:hidden" })}>
                Umfang
              </a>
              <a href="/#fragen" className={buttonVariants({ variant: "ghost", className: "max-sm:hidden" })}>
                Fragen
              </a>
              <a href="/blog" className={buttonVariants({ variant: "ghost" })}>
                Blog
              </a>
              <a
                href={githubUrl}
                data-track="cta_click"
                data-placement="nav"
                className={cn(buttonVariants({ variant: "outline" }), "ml-1")}
              >
                GitHub
              </a>
            </div>
          </nav>
        </header>
        <div id="inhalt" tabIndex={-1} className="flex flex-1 flex-col">{children}</div>
        <footer className="border-t">
          <nav
            aria-label="Fußzeile"
            className="mx-auto flex max-w-6xl flex-wrap gap-x-6 gap-y-2 px-6 py-6 text-sm text-muted-foreground"
          >
            <a href={githubUrl} data-track="cta_click" data-placement="footer" className={footerLinkClass}>
              GitHub
            </a>
            <a href="https://vibelabs.to/de/imprint" className={footerLinkClass}>
              Impressum
            </a>
            <a href="https://vibelabs.to/de/privacy#openfibu" className={footerLinkClass}>
              Datenschutz
            </a>
            <a href="https://vibelabs.to/privacy#openfibu" hrefLang="en" lang="en" className={footerLinkClass}>
              Privacy
            </a>
          </nav>
        </footer>
        {clientId ? (
          <>
            <script dangerouslySetInnerHTML={{ __html: openPanelInit(clientId) }} />
            <script src={openPanelScript} defer />
          </>
        ) : null}
      </body>
    </html>
  );
}
