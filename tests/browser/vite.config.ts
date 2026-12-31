import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/**
 * Builds the store on its own page for the storage tests, so the production
 * build needs no test hooks. It is built rather than served as source, because
 * the development client reloads the page whenever its connection drops.
 */
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  build: {
    outDir: fileURLToPath(new URL("../../dist-harness", import.meta.url)),
    emptyOutDir: true,
    rolldownOptions: { input: fileURLToPath(new URL("harness.html", import.meta.url)) },
  },
  preview: { host: "127.0.0.1", port: 18202, strictPort: true },
});
