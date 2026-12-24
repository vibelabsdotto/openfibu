import path from "node:path";
import { createRequire } from "node:module";
import { defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);

export default defineConfig({
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: [
      { find: "@", replacement: path.resolve(import.meta.dirname, "src") },
      { find: /^react$/, replacement: require.resolve("react") },
      { find: /^react\/(.*)$/, replacement: path.join(path.dirname(require.resolve("react")), "$1") },
      { find: /^react-dom$/, replacement: require.resolve("react-dom") },
      { find: /^react-dom\/(.*)$/, replacement: path.join(path.dirname(require.resolve("react-dom")), "$1") },
    ],
  },
  test: {
    environment: "node",
    clearMocks: true,
    // Shared Base UI and Lucide dependencies otherwise resolve the reference
    // workspace's React. Prebundle every subpath with this app's React aliases.
    deps: {
      optimizer: { client: { enabled: true, include: ["@tanstack/react-router", "@tanstack/react-query", "@base-ui/react/**", "@testing-library/react", "lucide-react"] } },
    },
  },
});
