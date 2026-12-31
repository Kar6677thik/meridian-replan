import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { offlineShell } from "./scripts/build/offline-shell.ts";
import { thirdPartyNotices } from "./scripts/build/third-party-notices.ts";

/** Loopback only: a development server must not be reachable from the network. */
const HOST = "127.0.0.1";

const notices = thirdPartyNotices();

export default defineConfig({
  plugins: [react(), notices.application, offlineShell()],
  worker: { plugins: notices.worker },
  // Every browser that can run the application preloads modules by itself.
  build: { modulePreload: { polyfill: false } },
  server: { host: HOST, port: 18200, strictPort: true },
  preview: { host: HOST, port: 18201, strictPort: true },
});
