import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "vite";
import { SHELL_PAGE, type ShellManifest } from "../../src/offline/shell-cache.ts";

/** Not hashed: a browser finds a new release by asking for the same address again. */
export const SERVICE_WORKER_FILE = "sw.js";

const SERVICE_WORKER_SOURCE = fileURLToPath(new URL("../../src/offline/service-worker.ts", import.meta.url));
/** Everything else would need escaping in a URL, and no such name comes out of the build today. */
const PLAIN_PATH = /^[A-Za-z0-9._/-]+$/;
const VERSION_DIGITS = 16;

/**
 * Lists every file of a finished build with a hash of its content. It reads the
 * directory rather than the bundler's list, so files copied from public/ and
 * anything a later plugin writes are included without being named anywhere.
 */
export function describeBuild(directory: string): ShellManifest {
  const files = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((file) => ({ file, path: file.slice(resolve(directory).length + 1).replaceAll(sep, "/") }))
    // The browser stores the service worker itself, and a copy in its own list could never match.
    .filter(({ path }) => path !== SERVICE_WORKER_FILE)
    .map(({ file, path }) => {
      if (!PLAIN_PATH.test(path)) throw new Error(`The offline copy cannot hold a file named ${JSON.stringify(path)}.`);
      return { path, integrity: `sha256-${createHash("sha256").update(readFileSync(file)).digest("base64")}` };
    })
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  if (!files.some(({ path }) => path === SHELL_PAGE)) throw new Error(`The build has no ${SHELL_PAGE}.`);
  const version = createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, VERSION_DIGITS);
  return { version, files };
}

/** Adds the service worker to the finished build, with the list of files it has to store. */
export function offlineShell(): Plugin {
  let root = "";
  let outDir = "";
  return {
    name: "meridian:offline-shell",
    apply: "build",
    configResolved(config) {
      root = config.root;
      outDir = resolve(config.root, config.build.outDir);
    },
    writeBundle: {
      order: "post",
      sequential: true,
      async handler() {
        await build({
          root,
          configFile: false,
          publicDir: false,
          logLevel: "warn",
          define: { SHELL_MANIFEST: JSON.stringify(describeBuild(outDir)) },
          build: {
            outDir,
            emptyOutDir: false,
            rolldownOptions: {
              input: SERVICE_WORKER_SOURCE,
              // One classic script: not every browser accepts a module as a service worker.
              output: { format: "iife", entryFileNames: SERVICE_WORKER_FILE },
            },
          },
        });
      },
    },
  };
}
