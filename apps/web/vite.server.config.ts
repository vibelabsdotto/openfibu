import { defineConfig } from "vite"

// Bundle the HTTP adapter separately so the runner only needs Node and dist/.
export default defineConfig({
  ssr: { noExternal: true },
  build: {
    ssr: "server.mjs",
    outDir: "dist",
    emptyOutDir: false,
    copyPublicDir: false,
    rolldownOptions: {
      external: ["./server/server.js"],
      output: { entryFileNames: "http.mjs" },
    },
  },
})
