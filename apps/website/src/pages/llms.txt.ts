import type { APIRoute } from "astro";
import { formPages } from "@/lib/legal-forms";
import { absoluteUrl } from "@/lib/seo";
import { DEFAULT_DESCRIPTION, GITHUB_URL } from "@/lib/site";

// https://llmstxt.org: a plain index that tells AI agents which pages and links are official.
export const GET: APIRoute = () => {
  const body = `# OpenFibu

> ${DEFAULT_DESCRIPTION}

OpenFibu wird selbst gehostet, kostet nichts und steht unter der MIT-Lizenz. Agenten arbeiten über den eingebauten MCP-Server (\`/mcp\`), die CLI \`openfibu\` oder die API in derselben Buchhaltung wie der Mensch. In der CLI gibt \`openfibu docs llms\` die Anleitung für Agenten aus, \`openfibu commands --json\` jeden Befehl.

## Einstieg

- [Docs](${absoluteUrl("/docs")}): das Handbuch, mit eigenem Verzeichnis unter ${absoluteUrl("/docs/llms.txt")}
- [Installieren](${absoluteUrl("/installieren")}): ein Befehl auf Linux und macOS, dazu der Weg für Windows
- [Agent verbinden](${absoluteUrl("/docs/agent-verbinden")}): Claude Code, Codex, ChatGPT und Claude anschließen
- [Grenzen](${absoluteUrl("/docs/grenzen")}): was OpenFibu nicht macht
- [Quelltext](${GITHUB_URL})

## Rechtsformen

${formPages.map((form) => `- [${form.name}](${absoluteUrl(`/${form.slug}`)}): ${form.teaser}`).join("\n")}
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
