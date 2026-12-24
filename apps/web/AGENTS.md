# OpenFibu Web

- TanStack Start mit Vite. Routen unter `src/routes` pflegen, `src/routeTree.gen.ts` per Build generieren.
- Geschützte Seiten liegen unter `_app`. Router und QueryClient pro Anfrage erzeugen. Sitzungen, PIN und TAN nie in den Query-Cache legen.
- Browserzugriffe bleiben same-origin. Dev und Produktion verwenden dieselbe Middleware in `gateway.mjs`.
- Bevor du abschließt, Typecheck, Lint, Vitest und Production-Build ausführen.
