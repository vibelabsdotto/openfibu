import { contentSecurityPolicy, websiteRoutes } from "./http.mjs";
import { fileURLToPath } from "node:url";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type UserConfig } from "vite";
import { readPosts } from "./scripts/posts.tsx";
import { formPages } from "./src/lib/legal-forms.ts";

export default defineConfig(async ({ command }): Promise<UserConfig> => {
  const posts = await readPosts(command === "serve");
  const clientId = process.env.NEXT_PUBLIC_OPENPANEL_CLIENT_ID?.trim() || "";
  const pages = ["/", "/blog", "/404", "/blog/rss.xml", "/sitemap.xml", ...formPages.map((p) => "/" + p.slug), ...posts.map((p) => p.path)];

  return {
    server: { host: "127.0.0.1", port: 3030, strictPort: true },
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
    define: { "import.meta.env.OPENPANEL_CLIENT_ID": JSON.stringify(clientId) },
    plugins: [
      {
        name: "openfibu-blog",
        resolveId(id) {
          if (id === "virtual:posts") return "\0virtual:posts";
        },
        load(id) {
          if (id === "\0virtual:posts") return "export default " + JSON.stringify(posts);
        },
        configureServer(server) {
          server.middlewares.use(websiteRoutes(contentSecurityPolicy(clientId)));
          server.watcher.on("all", (_, file) => {
            if (file.endsWith(".mdx")) void server.restart();
          });
        },
      },
      tanstackStart({
        router: { routeTreeFileHeader: [] },
        pages: pages.map((path) => ({ path })),
        prerender: { enabled: true, failOnError: true, crawlLinks: false, autoStaticPathsDiscovery: false },
      }),
      react(),
    ],
  };
});
