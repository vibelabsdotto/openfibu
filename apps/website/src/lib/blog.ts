export const site = "https://openfibu.io";
export const blogUrl = site + "/blog";
export const blogDescription = "Der OpenFibu-Blog.";
export type Post = (typeof import("virtual:posts").default)[number];

export function formatDate(date: string) {
  return new Date(date).toLocaleDateString("de", { dateStyle: "long", timeZone: "UTC" });
}

export function postImage(post?: Post) {
  return new URL(post?.image || "/opengraph-image", site).href;
}

export function lastModified(post: Post) {
  return post.updated ?? post.date;
}
