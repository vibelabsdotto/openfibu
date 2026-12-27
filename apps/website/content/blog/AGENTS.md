# Blogbeiträge

Jede `.mdx`-Datei in diesem Ordner ist ein Beitrag. Der Dateiname ist der URL-Slug. `mein-beitrag.mdx` wird zu `/blog/mein-beitrag`. Nur Kleinbuchstaben, Ziffern und Bindestriche verwenden. Vorlagen außerhalb dieses Ordners ablegen.

## Frontmatter

Pflichtfelder sind `title` und `date`. `date` verwendet `YYYY-MM-DD` und bezeichnet die erste Veröffentlichung. `description` liefert den Text für Suchergebnisse, Beitragsliste und RSS. Optional sind `updated`, `seoTitle`, `image` und `author`.

- Neue Beiträge immer mit `draft: true` beginnen. Erst nach redaktioneller Freigabe veröffentlichen.
- Entwürfe sind mit `npm run dev --workspace apps/website` sichtbar, im Production-Build nicht.
- `hello-world.mdx` ist nur ein Beispiel. Es bleibt dauerhaft ein Entwurf und darf nicht veröffentlicht werden.
- `updated` nur bei tatsächlichen Inhaltsänderungen setzen, niemals vor `date`.
- Veröffentlichte Slugs beibehalten. Ein anderer Dateiname ändert die URL.
- `image` liegt unter `apps/website/public/` oder ist eine absolute URL. Ohne eigenes Bild verwendet der Blog das Standard-OG-Bild.

## Text und MDX

- Deutsch schreiben und den Skill `unslop` anwenden.
- Keine Preise, Testphasen, Zahlen, Testimonials oder Produktfunktionen erfinden. Was OpenFibu heute kann, steht im Handbuch unter `docs/user`, was nicht, in `docs/user/grenzen.md`.
- Mit Text beginnen, nicht mit einer H1. Die Seite zeigt `title` bereits als H1.
- `##` und `###` füllen das Inhaltsverzeichnis der Sidebar.
- Markdown, GFM-Tabellen, Aufgabenlisten und Fußnoten sind möglich.
- Codeblöcke mit Sprache versehen. Ein optionales `title="src/lib/blog.ts"` zeigt den Dateinamen in der Codeleiste.
- Verfügbar ist `<Callout type="note|tip|warning" title="Hinweis">Text</Callout>`.
- Keine `import`- oder `export`-Anweisungen in Beiträgen. Zusätzliche MDX-Komponenten liegen in `src/components/blog` und werden in `src/pages/blog/[slug].astro` eingetragen.

## Prüfung

Vom Repository-Root `npm run build --workspace apps/website` ausführen. Ungültiges Frontmatter oder MDX lässt den Build mit dem betreffenden Dateinamen fehlschlagen. Nach der Veröffentlichung im lokalen Production-Build die Beitrags-URL, RSS und Sitemap prüfen. Keine Tests anlegen oder bestehende Tests ändern.
