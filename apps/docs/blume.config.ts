import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { defineConfig } from "blume";

const DOCS_ROOT = NodePath.resolve(import.meta.dirname, "../../docs/user");
const SITE = "https://openfibu.io";

// Die Seitenleiste folgt dem Abschnitt „Inhaltsverzeichnis“ in docs/user/README.md.
function sidebarFromReadme() {
  const readme = NodeFS.readFileSync(NodePath.join(DOCS_ROOT, "README.md"), "utf8");
  const groups: { label: string; items: string[] }[] = [];
  let inIndex = false;
  for (const rawLine of readme.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^##\s+Inhaltsverzeichnis$/.test(line)) {
      inIndex = true;
      continue;
    }
    if (!inIndex) continue;
    if (/^##\s/.test(line)) break;
    const heading = /^###\s+(.+)$/.exec(line);
    if (heading?.[1]) {
      groups.push({ label: heading[1], items: [] });
      continue;
    }
    const slug = /^-\s+\[[^\]]+\]\(\.\/([^)#]+)\.md/.exec(line)?.[1];
    if (slug) groups.at(-1)?.items.push(`/${slug}`);
  }
  const listed = new Set(groups.flatMap(({ items }) => items));
  const missing = NodeFS.readdirSync(DOCS_ROOT)
    .filter((file) => file.endsWith(".md") && file !== "README.md")
    .filter((file) => !listed.has(`/${file.slice(0, -3)}`));
  if (missing.length) throw new Error(`Nicht im Inhaltsverzeichnis von docs/user/README.md: ${missing.join(", ")}`);
  return ["/", ...groups];
}

export default defineConfig({
  title: "OpenFibu-Docs",
  description: "OpenFibu installieren, benutzen und deinen Agenten damit arbeiten lassen.",
  logo: { image: "/logo.svg", text: "OpenFibu", href: SITE },
  github: { owner: "vibelabsdotto", repo: "openfibu", dir: "apps/docs" },
  theme: { mode: "dark", toggle: false },
  content: { root: DOCS_ROOT },
  i18n: {
    defaultLocale: "de",
    locales: [{ code: "de", label: "Deutsch" }],
    ui: { de: { notFound: { suggestions: "Hier geht es weiter", llms: "Verzeichnis für Agenten (llms.txt)" } } },
  },
  navigation: {
    sidebar: sidebarFromReadme(),
    actions: [{ href: `${SITE}/installieren`, label: "Installieren" }],
    // GitHub steht wie auf openfibu.io als Textlink in der Fußzeile.
    repo: false,
  },
  // Entspricht der Fußzeile in apps/website/src/layouts/Layout.astro.
  footer: {
    copyright: `© ${new Date().getFullYear()} VibeLabs · MIT-Lizenz`,
    links: [
      { label: "GitHub", href: "https://github.com/vibelabsdotto/openfibu" },
      { label: "Installieren", href: `${SITE}/installieren` },
      { label: "Impressum", href: "https://vibelabs.to/de/imprint" },
      { label: "Datenschutz", href: "https://vibelabs.to/de/privacy#openfibu" },
    ],
  },
  ai: { openInChat: false },
  feedback: false,
  // apps/website liefert die robots.txt für die ganze Domain.
  seo: { robots: false },
  // apps/website liefert die gebauten Seiten unter openfibu.io/docs aus.
  deployment: { site: SITE, base: "/docs" },
});
