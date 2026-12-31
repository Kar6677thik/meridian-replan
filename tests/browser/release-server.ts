import { readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join, relative, sep } from "node:path";

const HOST = "127.0.0.1";
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

/** Every file of a build, as paths relative to it. */
export function filesIn(directory: string): readonly string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).replaceAll(sep, "/"))
    .sort();
}

/**
 * A plain static host that can put another build in place of the first and can
 * go away, which is what these tests need and a preview server cannot do.
 */
export class ReleaseServer {
  readonly origin: string;
  /** The path of every request that reached this server. */
  readonly requested: string[] = [];
  readonly #port: number;
  #files: ReadonlyMap<string, Buffer> = new Map();
  #server: Server | null = null;

  constructor(port: number) {
    this.#port = port;
    this.origin = `http://${HOST}:${port}`;
  }

  /** Read into memory, so that a page never sees half of one build and half of another. */
  deploy(directory: string, change: (path: string, content: Buffer) => Buffer = (_, content) => content): void {
    this.#files = new Map(filesIn(directory).map((path) => [path, change(path, readFileSync(join(directory, path)))]));
  }

  async start(): Promise<void> {
    const server = createServer((request, response) => {
      const { pathname } = new URL(request.url ?? "/", this.origin);
      this.requested.push(pathname);
      const path = pathname === "/" ? "index.html" : pathname.slice(1);
      const content = this.#files.get(path);
      if (content === undefined) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, {
        "content-type": CONTENT_TYPES[extname(path)] ?? "application/octet-stream",
        "cache-control": "no-cache",
      });
      response.end(content);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.#port, HOST, resolve);
    });
    this.#server = server;
  }

  async stop(): Promise<void> {
    const server = this.#server;
    if (server === null) return;
    this.#server = null;
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
}
