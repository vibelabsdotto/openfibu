# OpenFibu-Website

Startseite, Installationsseite, Rechtsform-Seiten und Blog auf https://openfibu.io. Gebaut mit [Astro](https://astro.build), Aufbau und Layout nach dem Vorbild von [T3 Code](https://t3.codes) ([Lizenzhinweis](../../THIRD_PARTY_NOTICES.md#t3-code)). Die App selbst liegt in `apps/web`, das Handbuch unter https://openfibu.io/docs in `apps/docs`.

## Lokal ausführen

Node ab 22.19 und installierte npm-Workspaces vorausgesetzt. Alle Befehle laufen im Repository-Root.

```sh
npm run dev --workspace apps/website
npm run typecheck --workspace apps/website
npm run lint --workspace apps/website
npm test --workspace apps/website
npm run build --workspace apps/website
npm run start --workspace apps/website
```

Entwicklung und fertiger Build laufen abwechselnd auf `http://127.0.0.1:3030`. Der Entwicklungsserver zeigt kein Handbuch, dafür gibt es `npm run dev --workspace apps/docs`. Die Root-Gates prüfen die Website nicht.

## Aufbau

| Ort | Inhalt |
| --- | --- |
| `src/pages` | Seiten, dazu `sitemap.xml`, `llms.txt` und RSS |
| `src/components/home` | Abschnitte der Startseite |
| `src/lib/legal-forms.ts` | Texte der drei Rechtsform-Seiten. Ein neuer Eintrag in `formPages` ergibt eine neue Seite |
| `src/assets/home` | Screenshots aus der App, nur mit erfundenen Daten |
| `src/layouts/Layout.astro` | Kopf, Fuß, Farben und Metadaten |
| `content/blog` | Beiträge, Regeln in `content/blog/AGENTS.md` |

Die Zitate auf der Startseite stammen von Max. Gibt es Stimmen von anderen, ersetzen sie die Einträge in `src/components/home/Wall.astro`.

## Auslieferung

`npm run build` baut zuerst das Handbuch und dann die Website, legt beides in `dist` zusammen, bricht bei Verweisen ins Leere ab und erzeugt Brotli- und gzip-Dateien. `server.mjs` liefert `dist` aus, `http.mjs` enthält Weiterleitungen und CSP. `/datenschutz` und `/privacy` führen zu den zentralen Rechtstexten.

Ohne veröffentlichten Beitrag nennt das Menü den Blog nicht. Entwürfe zeigt nur der Entwicklungsserver.

## OpenPanel

Die öffentliche Web-Client-ID beim Build als `NEXT_PUBLIC_OPENPANEL_CLIENT_ID` übergeben. Ohne Wert lädt die Website kein SDK, und die CSP erlaubt nur Verbindungen zur eigenen Adresse. Nach Änderungen neu bauen.

- Erfasst werden `screen_view` und `link_out`.
- `cta_click` tragen Links mit `data-track` und `data-placement`.
- Das Handbuch lädt kein OpenPanel.
- Für Prüfungen im Browser eine Platzhalter-ID verwenden und den Tracking-Endpunkt abfangen.

## Betrieb

Das Image baut aus dem Repository-Root. Der Container läuft als Benutzer `node` auf Port 3000.

```sh
docker build -f apps/website/Dockerfile \
  --build-arg NEXT_PUBLIC_OPENPANEL_CLIENT_ID="$NEXT_PUBLIC_OPENPANEL_CLIENT_ID" \
  -t openfibu-website .
```
