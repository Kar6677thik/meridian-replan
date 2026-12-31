import {
  addressOf,
  cachedAddressFor,
  cacheNameOf,
  outdatedCaches,
  type ShellManifest,
  showsShell,
} from "./shell-cache.ts";
import { ACTIVATE_UPDATE, OTHER_TABS_OPEN } from "./update-messages.ts";

declare const self: ServiceWorkerGlobalScope;

/** Filled in by the build, see scripts/build/offline-shell.ts. A changed file changes this script, which is how a browser notices a release. */
declare const SHELL_MANIFEST: ShellManifest;

const { version, files } = SHELL_MANIFEST;
const scope = self.registration.scope;

self.addEventListener("install", (event) => {
  event.waitUntil(storeRelease());
});

// Deliberately no skipWaiting on install: a new release waits until the organizer asks for it or closes every tab.
self.addEventListener("activate", (event) => {
  event.waitUntil(takeOver());
});

self.addEventListener("fetch", (event) => {
  const address = cachedAddressFor(event.request, scope, files);
  if (address !== null) event.respondWith(answer(event.request, address));
});

self.addEventListener("message", (event) => {
  if (event.data === ACTIVATE_UPDATE) event.waitUntil(activateUpdate(event.ports[0]));
});

/** Stores every file or none: if one is missing or differs from the build, the release is not installed. */
async function storeRelease(): Promise<void> {
  const cache = await caches.open(cacheNameOf(version));
  await cache.addAll(
    files.map(({ path, integrity }) => new Request(addressOf(path, scope), { integrity, cache: "no-cache" })),
  );
}

async function takeOver(): Promise<void> {
  const outdated = outdatedCaches(await caches.keys(), version);
  await Promise.all(outdated.map((name) => caches.delete(name)));
  // The page of the first visit loaded without a worker. Claiming it means it needs no reload to work offline.
  await self.clients.claim();
}

/** The network is only a fallback for a browser that dropped part of the cache. */
async function answer(request: Request, address: string): Promise<Response> {
  const cache = await caches.open(cacheNameOf(version));
  return (await cache.match(address, { ignoreVary: true })) ?? fetch(request);
}

async function activateUpdate(reply: MessagePort | undefined): Promise<void> {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const tabs = windows.filter(({ url }) => showsShell(url, scope, files));
  if (tabs.length > 1) reply?.postMessage(OTHER_TABS_OPEN);
  else await self.skipWaiting();
}
