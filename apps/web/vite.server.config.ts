import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { brotliCompressSync, gzipSync, constants } from "node:zlib"
import { defineConfig } from "vite"

// Bundle the HTTP adapter separately so the runner only needs Node and dist/.
export default defineConfig({
  ssr: { noExternal: true },
  plugins: [
    {
      name: "compress-client-assets",
      closeBundle() {
        const root = "dist/client/assets/"
        for (const name of readdirSync(root)) {
          if (!/\.(?:js|css)$/.test(name)) continue
          const data = readFileSync(root + name)
          if (data.length < 1024) continue
          writeFileSync(
            root + name + ".br",
            brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }),
          )
          writeFileSync(root + name + ".gz", gzipSync(data))
        }
      },
    },
  ],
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
