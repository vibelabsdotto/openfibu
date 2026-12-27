import type { APIRoute } from "astro";
import { getPosts, lastModified, postPath } from "@/lib/blog";
import { formPages } from "@/lib/legal-forms";
import { pageUrl } from "@/lib/seo";

const entry = (path: string, modified?: string) =>
  `  <url><loc>${pageUrl(path)}</loc>${modified ? `<lastmod>${modified}</lastmod>` : ""}</url>`;

// The docs have their own sitemap at /docs/sitemap.xml, see robots.txt.
export const GET: APIRoute = async () => {
  const posts = await getPosts();
  const newest = posts.map(lastModified).sort().at(-1);
  const urls = [
    entry("/"),
    entry("/installieren"),
    ...formPages.map((form) => entry(`/${form.slug}`)),
    entry("/blog", newest),
    ...posts.map((post) => entry(postPath(post), lastModified(post))),
  ];
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>
`;
  return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
};
