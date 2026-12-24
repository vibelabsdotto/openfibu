import { createBlog } from "@vibelabsdotto/blog";

export const blog = createBlog({
  siteUrl: "https://openfibu.io",
  basePath: "/blog",
  contentDir: "content/blog",
  title: "Blog",
  description: "Der OpenFibu-Blog.",
  locale: "de",
  ogImage: "/opengraph-image",
});
