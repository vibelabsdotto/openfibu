import mdx from "@astrojs/mdx";
import { defineConfig } from "astro/config";
import { fileURLToPath } from "node:url";
import { contentSecurityPolicy, websiteRoutes } from "./http.mjs";

const clientId = process.env.NEXT_PUBLIC_OPENPANEL_CLIENT_ID?.trim() || "";

export default defineConfig({
  site: "https://openfibu.io",
  // server.mjs leitet `/pfad/` auf `/pfad` um, deshalb verwenden alle Links und Canonicals eine Form.
  trailingSlash: "never",
  server: { host: "127.0.0.1", port: Number(process.env.PORT ?? 3030) },
  devToolbar: { enabled: false },
  integrations: [mdx()],
  markdown: { shikiConfig: { theme: "github-dark-default" } },
  vite: {
    define: { "import.meta.env.OPENPANEL_CLIENT_ID": JSON.stringify(clientId) },
    plugins: [
      {
        name: "openfibu-routes",
        configureServer(server) {
          server.middlewares.use(websiteRoutes(contentSecurityPolicy(clientId)));
        },
      },
    ],
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  },
});
