import { type CollectionEntry, getCollection } from "astro:content";

export const blogDescription = "Der OpenFibu-Blog.";
export type Post = CollectionEntry<"blog">;

/** Newest first. Drafts exist only on the development server. */
export async function getPosts(): Promise<Post[]> {
  const posts = await getCollection("blog", ({ data }) => import.meta.env.DEV || !data.draft);
  for (const { id, body = "" } of posts) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))
      throw new Error(`content/blog/${id}.mdx: Dateiname nur mit Kleinbuchstaben, Ziffern und Bindestrichen`);
    if (/^(?:import|export)\s/m.test(body.replace(/```[\s\S]*?```/g, "")))
      throw new Error(`content/blog/${id}.mdx: Keine Imports oder Exports in Beiträgen`);
  }
  return posts.sort(
    (a, b) => b.data.date.localeCompare(a.data.date) || a.data.title.localeCompare(b.data.title),
  );
}

export const postPath = (post: Post) => `/blog/${post.id}`;
export const lastModified = (post: Post) => post.data.updated ?? post.data.date;

export const formatDate = (date: string) =>
  new Date(date).toLocaleDateString("de", { dateStyle: "long", timeZone: "UTC" });

export function readingMinutes(post: Post) {
  const words = (post.body ?? "")
    .replace(/```[\s\S]*?```|<[^>]+>/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  return Math.max(1, Math.round(words.length / 220));
}
