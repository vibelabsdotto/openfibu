import { createFileRoute } from "@tanstack/react-router";
import posts from "virtual:posts";
import { blogUrl, blogDescription, lastModified } from "@/lib/blog";

function escapeXml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function rss() {
  const newest = posts.map(lastModified).sort().at(-1);
  const items = posts
    .map(
      (p) => `    <item>
      <title>${escapeXml(p.title)}</title>
      <link>${p.url}</link>
      <guid isPermaLink="true">${p.url}</guid>
      <pubDate>${new Date(p.date).toUTCString()}</pubDate>${p.description ? `\n      <description>${escapeXml(p.description)}</description>` : ""}
    </item>`,
    )
    .join("\n");
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Blog</title>
    <link>${blogUrl}</link>
    <description>${blogDescription}</description>
    <language>de</language>
    <atom:link href="${blogUrl}/rss.xml" rel="self" type="application/rss+xml" />${newest ? `\n    <lastBuildDate>${new Date(newest).toUTCString()}</lastBuildDate>` : ""}
${items}
  </channel>
</rss>
`,
    { headers: { "Content-Type": "application/rss+xml; charset=utf-8" } },
  );
}

export const Route = createFileRoute("/blog/rss.xml")({ server: { handlers: { GET: rss } } });
