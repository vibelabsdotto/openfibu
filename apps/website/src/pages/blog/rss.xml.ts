import type { APIRoute } from "astro";
import { blogDescription, getPosts, lastModified, postPath } from "@/lib/blog";
import { absoluteUrl } from "@/lib/seo";

const escapeXml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

export const GET: APIRoute = async () => {
  const posts = await getPosts();
  const newest = posts.map(lastModified).sort().at(-1);
  const items = posts.map((post) => {
    const url = absoluteUrl(postPath(post));
    const { title, date, description } = post.data;
    return `    <item>
      <title>${escapeXml(title)}</title>
      <link>${url}</link>
      <guid isPermaLink="true">${url}</guid>
      <pubDate>${new Date(date).toUTCString()}</pubDate>${description ? `\n      <description>${escapeXml(description)}</description>` : ""}
    </item>\n`;
  });
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Blog</title>
    <link>${absoluteUrl("/blog")}</link>
    <description>${blogDescription}</description>
    <language>de</language>
    <atom:link href="${absoluteUrl("/blog/rss.xml")}" rel="self" type="application/rss+xml" />${newest ? `\n    <lastBuildDate>${new Date(newest).toUTCString()}</lastBuildDate>` : ""}
${items.join("")}  </channel>
</rss>
`;
  return new Response(body, { headers: { "Content-Type": "application/rss+xml; charset=utf-8" } });
};
