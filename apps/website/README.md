# OpenFibu-Website

Eigenständige Website für https://openfibu.de. `apps/web` ist weiterhin die Produkt-App. Diese App verwendet Next.js App Router, React 19, strict TypeScript, Tailwind v4 und shadcn mit Base UI.

Die Startseite enthält nur OpenFibu, "Deine Buchhaltung wird delegierbar." und den Blog-Link. Die Landingpage folgt in einem separaten Ticket. Es gibt kein öffentliches Preis- oder Zugangsangebot.

## Lokal ausführen

Alle Befehle vom Repository-Root:

```sh
npm run dev --workspace apps/website
npm run lint --workspace apps/website
npm run build --workspace apps/website
npm run typecheck --workspace apps/website
npm run start --workspace apps/website
```

Entwicklungs- und Production-Server binden an `localhost:3105`. Vor `start` ist ein Production-Build nötig. Die bestehenden Root-Gates für API, CLI und Produkt-App bleiben unverändert; die Website wird gezielt über ihren Workspace geprüft.

## Blog

`@vibelabsdotto/blog` rendert Beiträge aus `content/blog/*.mdx`. Konfiguration in `src/lib/blog.ts`, redaktionelle Regeln in `content/blog/AGENTS.md`. Sprache ist `de`, die kanonische Origin ist fest `https://openfibu.de`.

- `/blog` zeigt ohne veröffentlichte Beiträge "Noch keine Beiträge."
- `/blog/rss.xml` ist der RSS-Feed.
- `/sitemap.xml` enthält die Startseite und die Einträge des Blogs.
- `/robots.txt` erlaubt Crawling und verweist auf die Sitemap.
- `/opengraph-image` liefert das Standard-OG-Bild mit 1200 × 630 Pixeln.
- `content/blog/hello-world.mdx` bleibt mit `draft: true` unveröffentlicht.

Der Blog verwendet die shadcn-Farbwerte der Website. Hell und dunkel folgen der Systemeinstellung. Der Header ist nicht sticky; der Standardabstand der Post-Sidebar bleibt gültig.

Die Integration entstand mit `npx vibeblog init --site-url https://openfibu.de --locale de`. Package-Code bleibt in der Dependency und wird nicht lokal gepatcht. Updates gezielt mit `npm update @vibelabsdotto/blog --workspace apps/website` durchführen und danach erneut bauen und prüfen.

## Betrieb

Die lokale Production-Prüfung verwendet `next build` und `next start`. Ein Dockerfile oder eine Standalone-Bereitstellung ist hier noch nicht konfiguriert.

Host-Weiterleitungen für HTTP und `www`, DNS, Hosting und Search Console gehören zur späteren Veröffentlichung. Dieses Ticket ändert kein Deployment.
