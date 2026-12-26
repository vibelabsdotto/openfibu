import { defineConfig } from "vite"
import { tanstackStart } from "@tanstack/react-start/plugin/vite"
import react from "@vitejs/plugin-react"
import { gateway, apiOrigin } from "./gateway.mjs"

apiOrigin()
export default defineConfig(({ command }) => ({
  resolve: {
    alias: { "@": import.meta.dirname + "/src" },
    dedupe: ["react", "react-dom", "react-is"],
  },
  define: Object.fromEntries(
    ["API", "WEB", "IMPRINT", "PRIVACY"].map((key) => [
      `import.meta.env.PUBLIC_${key}_URL`,
      JSON.stringify(process.env[`NEXT_PUBLIC_${key}_URL`] ?? ""),
    ]),
  ),
  // Hoisted UI packages must use the same React as the SSR renderer.
  ssr: {
    noExternal: command === "build" ? true : [/^@base-ui\//, /^@floating-ui\/react/, /^@tanstack\/react-/, "@reduxjs/toolkit", "lucide-react", "react-redux", "recharts", "use-sync-external-store"],
    optimizeDeps: {
      include: ["use-sync-external-store/shim", "use-sync-external-store/shim/with-selector", "use-sync-external-store/with-selector"],
      exclude: ["react", "react-dom"],
    },
  },
  plugins: [
    {
      name: "openfibu-api",
      configureServer(server) {
        server.middlewares.use(gateway())
      },
    },
    tanstackStart({
      router: {
        routeTreeFileHeader: [],
        // The reads of a page stay with its code, so the first script only carries the frame.
        codeSplittingOptions: { defaultBehavior: [["loader", "component"], ["errorComponent"], ["notFoundComponent"]] },
      },
    }),
    react(),
  ],
}))
