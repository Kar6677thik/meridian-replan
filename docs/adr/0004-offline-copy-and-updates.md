# ADR 0004: Offline copy and updates

Status: proposed. 27 December 2026.

## Context

The brief asks for no network after the first load. The plan is already in IndexedDB, but the page, its script and its worker still came from a server at every reload. Once the browser holds a copy of them, two new risks appear. A copy can be incomplete or mixed from two releases, and an update can change the code under an organizer who is in the middle of a decision.

## Decision

- A service worker, written by hand, stores every file of the production build and answers from that copy first, online too. Navigations inside the application's scope get the page. Everything else, other origins and other methods included, passes through untouched.
- The build derives the list of files by reading its own output directory after everything is written, with a SHA-256 of each file. Nobody maintains a list.
- The list is part of the service worker script. A changed file therefore changes the script, which is what a browser compares to find a new release.
- Each release has its own cache, named after the hash of its list. Installing checks every file against its hash and stores all of them or none.
- A new release waits. The page says "Update ready", and only the organizer's click activates it and reloads. An ordinary reload keeps the old release. Activation deletes the caches of other releases.
- While another tab runs the application, the click changes nothing and asks to close that tab first.
- The service worker is registered only by the production build, in a secure context, which includes loopback. If that fails, the application runs as before and says that it is not available offline, and why.

## Alternatives

- **Workbox or a build plugin.** They solve more than we need, and add dependencies to approve and audit. The worker and its pure part are under 150 lines.
- **Network first, with the cache as a fallback.** It updates by itself, but a slow network delays every start, and a deployment between two requests mixes releases.
- **Activate at once (`skipWaiting` on install).** The open page would keep running old code while its files, such as the script of the repair worker, are already gone.
- **Let one tab's click update all tabs.** That reloads a tab nobody asked about, and could lose an edit in it.
- **Precache from the bundler's list.** It misses files copied from `public/` and files that later plugins write.

## Consequences

- The host must serve the files byte for byte. A proxy that rewrites HTML makes the installation fail, and the application then says that it is not available offline.
- A forgotten tab holds an update back. The old release keeps working meanwhile. Browsers also activate a waiting release by themselves once every tab is closed.
- A browser looks for a new release when a page is opened or reloaded. A tab that stays open for hours learns of it late, which is acceptable for a session of at most four hours.
- The messages between page and service worker are a contract between releases, because the two sides may come from different ones.
- A release that ships a broken service worker is repaired by a release with a working one, since browsers fetch the script itself past our cache.

## Revisit when

The application has more than one page, the build outgrows a download that everyone can afford at the first visit, or a release has to be withdrawn quickly.

## Sources

- [Service Workers, W3C](https://w3c.github.io/ServiceWorker/)
- [The service worker lifecycle, web.dev](https://web.dev/articles/service-worker-lifecycle)
- [Subresource Integrity, W3C](https://www.w3.org/TR/SRI/)
- [Storage Standard, WHATWG](https://storage.spec.whatwg.org/)
