import { defineConfig } from "vite"
import { tanstackStart } from "@tanstack/react-start/plugin/vite"
import react from "@vitejs/plugin-react"
import { gateway, apiOrigin } from "./gateway.mjs"

apiOrigin()
export default defineConfig(({ command }) => ({
  resolve: {
    alias: { "@": import.meta.dirname + "/src" },
    dedupe: ["react", "react-dom"],
  },
  define: Object.fromEntries(
    ["API", "WEB", "IMPRINT", "PRIVACY"].map((key) => [
      `import.meta.env.PUBLIC_${key}_URL`,
      JSON.stringify(process.env[`NEXT_PUBLIC_${key}_URL`] ?? ""),
    ]),
  ),
  ssr: { noExternal: command === "build" ? true : undefined },
  plugins: [
    {
      name: "openfibu-api",
      configureServer(server) {
        server.middlewares.use(gateway())
      },
    },
    tanstackStart({ router: { routeTreeFileHeader: [] } }),
    react(),
  ],
}))
