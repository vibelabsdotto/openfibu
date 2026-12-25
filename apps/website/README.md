# OpenFibu-Website

Die Marketingseite und der Blog auf https://openfibu.io verwenden TanStack Start, Vite, React 19, TypeScript und Tailwind v4. Die Produkt-App liegt separat in `apps/web`.

Die Startseite zeigt einen Film aus der App (`public/landing/openfibu-hero.mp4`, Poster daneben, Kapitel springen im Film), die Monatsmatrix „Bisher / Mit OpenFibu“, die Rechtsformen, Kontrolle, Umfang mit Grenzen, FAQ und den Abschnitt von Max. Das Videoprojekt des Films gehört nicht zum Repository. Nach einem neuen Film die Kapitelzeiten in `src/routes/index.tsx` anpassen. Die Seiten zu UG und GmbH, zu Einzelunternehmen und GbR und zu Vereinen haben eine gemeinsame Vorlage (`src/components/landing/legal-form-page.tsx`), die Texte stehen in `src/lib/legal-forms.ts`. Eine neue Seite braucht dort einen Eintrag in `formPages` und eine Route mit demselben Namen.

OpenFibu gibt es nur zum Selbsthosten. Die Seite nennt keinen Preis und bietet keine Anmeldung an. Jeder Aufruf zum Mitmachen führt zum Quelltext auf GitHub, die Adresse steht einmal in `src/lib/github.ts`.

## Lokal ausführen

Node ab 22.12 und installierte npm-Workspaces vorausgesetzt. Vom Repository-Root aus gelten folgende Befehle.

```sh
npm run dev --workspace apps/website
npm run typecheck --workspace apps/website
npm run lint --workspace apps/website
npm test --workspace apps/website
npm run build --workspace apps/website
npm run start --workspace apps/website
```

Entwicklung und Production-Build laufen abwechselnd auf `http://127.0.0.1:3030`. Vor `start` einmal bauen. Die Root-Gates prüfen die Website nicht.

## Auslieferung

TanStack Start erzeugt beim Build die HTML-Seiten, RSS und Sitemap. Die Dateirouten liegen in `src/routes`. Vite aktualisiert `src/routeTree.gen.ts` automatisch. `src/server.tsx` rendert das vollständige Dokument ohne Hydration. Normale Links laden die Zielseite. Nur der Film und die Monatsmatrix (`src/landing.js`) sowie Kopierknopf und Inhaltsverzeichnis (`src/article.js`) benötigen eigenes Browser-JavaScript. Das FAQ verwendet native `details`-Elemente.

`scripts/static.mjs` prüft die Asset-Verweise, entfernt ungenutzte Client-Bundles und erzeugt Brotli- und gzip-Dateien. `server.mjs` liefert `dist/client` mit unveränderlichen, versionierten Assets aus. Unbekannte Seiten erhalten `dist/404.html` mit Status 404. `/opengraph-image` liefert das PNG aus `public` mit 1200 × 630 Pixeln. `/datenschutz` und `/privacy` leiten mit 308 zu den zentralen Rechtstexten weiter.

## Blog

Beiträge bleiben in `content/blog/*.mdx`, die redaktionellen Regeln stehen in `content/blog/AGENTS.md`. `scripts/posts.tsx` prüft Dateinamen und Frontmatter, verarbeitet MDX, GFM, Überschriften, Callouts und Codeblöcke und meldet Fehler mit dem Dateinamen. Das Stylesheet in `src/blog.css` stammt aus der bisherigen MIT-lizenzierten Blogbibliothek von VibeLabs.

Entwürfe sind nur im Entwicklungsserver sichtbar. `hello-world.mdx` bleibt ein Entwurf. Ohne Veröffentlichungen erscheint auf `/blog` „Noch keine Beiträge.“. Nach dem Build den Beitrag unter `/blog/<slug>`, `/blog/rss.xml` und `/sitemap.xml` prüfen. `/robots.txt` verweist auf die Sitemap. Alle kanonischen URLs verwenden https://openfibu.io.

## OpenPanel

Nur die öffentliche Web-Client-ID beim Build als `NEXT_PUBLIC_OPENPANEL_CLIENT_ID` übergeben. Ohne Wert lädt die Website kein SDK und die CSP erlaubt ausschließlich Verbindungen zur eigenen Origin. Bei aktiver Messung lädt das Layout einmal `https://openpanel.vibelabs.to/op1.js` und erlaubt zusätzlich `https://openpanel.vibelabs.to/api/track`. Nach Änderungen neu bauen.

- Der normale Modus erfasst `screen_view` mit vollständiger Adresse einschließlich Kampagnenparametern, Titel und Referrer, auch bei Abschnittswechseln.
- Externe Links erzeugen `link_out`. Für `cta_click` tragen die Buttons `data-track` und `data-placement` mit `nav`, `hero`, `legal_forms`, `legal_form_page`, `legal_form_page_end`, `origin` oder `footer`.
- Für lokale Browserprüfungen eine Platzhalter-ID verwenden und den Tracking-Endpunkt abfangen.

## Betrieb

Das Image baut aus dem Repository-Root. Der Container läuft als Benutzer `node` auf Port 3000. Der Healthcheck ruft `http://127.0.0.1:3000/` auf.

```sh
docker build -f apps/website/Dockerfile \
  --build-arg NEXT_PUBLIC_OPENPANEL_CLIENT_ID="$NEXT_PUBLIC_OPENPANEL_CLIENT_ID" \
  -t openfibu-website .
```
