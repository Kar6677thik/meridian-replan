/** One file of the production build. */
export interface ShellFile {
  /** Relative to the application's root, such as "assets/index-abc.js". */
  readonly path: string;
  /** Subresource Integrity value of the content. A half-finished deployment must not become the offline copy. */
  readonly integrity: string;
}

/** What one release consists of. The build works it out from the files it wrote. */
export interface ShellManifest {
  /** Changes whenever a file does. */
  readonly version: string;
  readonly files: readonly ShellFile[];
}

/** The page that every navigation gets. */
export const SHELL_PAGE = "index.html";

const CACHE_PREFIX = "meridian-shell-";

export function cacheNameOf(version: string): string {
  return CACHE_PREFIX + version;
}

/** The caches of other releases. Caches with another prefix belong to somebody else on this origin. */
export function outdatedCaches(names: readonly string[], version: string): readonly string[] {
  return names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== cacheNameOf(version));
}

/**
 * The URL a file is fetched from and cached under. The page goes by the root,
 * because some hosts redirect "/index.html" there, and a browser refuses a
 * redirected answer to a navigation.
 */
export function addressOf(path: string, scope: string): string {
  return new URL(path === SHELL_PAGE ? "./" : path, scope).href;
}

/**
 * The address of the cached file that answers a request, or null when the
 * request is none of the application's business and has to pass through.
 */
export function cachedAddressFor(
  request: Pick<Request, "method" | "url" | "mode">,
  scope: string,
  files: readonly Pick<ShellFile, "path">[],
): string | null {
  if (request.method !== "GET") return null;
  const url = new URL(request.url);
  const root = new URL(scope);
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return null;
  const address = url.origin + url.pathname;
  if (files.some(({ path }) => addressOf(path, scope) === address)) return address;
  return request.mode === "navigate" ? addressOf(SHELL_PAGE, scope) : null;
}

/** Whether a window at this URL runs the application, rather than showing another of its files. */
export function showsShell(url: string, scope: string, files: readonly Pick<ShellFile, "path">[]): boolean {
  return cachedAddressFor({ method: "GET", mode: "navigate", url }, scope, files) === addressOf(SHELL_PAGE, scope);
}
