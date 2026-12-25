import { createFileRoute } from "@tanstack/react-router";
import posts from "virtual:posts";
import { formPages } from "@/lib/legal-forms";
import { site, blogUrl, lastModified } from "@/lib/blog";

function entry(url: string, modified?: string) {
  return `<url>\n<loc>${url}</loc>\n${modified ? `<lastmod>${modified}</lastmod>\n` : ""}</url>\n`;
}

function sitemap() {
  const newest = posts.map(lastModified).sort().at(-1);
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entry(site)}${formPages.map((p) => entry(`${site}/${p.slug}`)).join("")}${entry(blogUrl, newest)}${posts.map((p) => entry(p.url, lastModified(p))).join("")}</urlset>
`,
    { headers: { "Content-Type": "application/xml" } },
  );
}

export const Route = createFileRoute("/sitemap.xml")({ server: { handlers: { GET: sitemap } } });
