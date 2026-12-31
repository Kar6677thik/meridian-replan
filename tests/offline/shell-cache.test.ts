import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addressOf, cachedAddressFor, cacheNameOf, outdatedCaches, showsShell } from "../../src/offline/shell-cache.ts";

const ROOT = "http://127.0.0.1:9/";
const FILES = ["index.html", "assets/app-1.js", "third-party-notices.txt"].map((path) => ({ path }));

const request = (url: string, changes: { method?: string; mode?: RequestMode } = {}) => ({
  url: new URL(url, ROOT).href,
  method: "GET",
  mode: "no-cors" as RequestMode,
  ...changes,
});

describe("cache names", () => {
  it("lists the caches of other releases, and nobody else's", () => {
    const names = [cacheNameOf("old"), "someone-else", cacheNameOf("new"), cacheNameOf("older")];
    assert.deepEqual(outdatedCaches(names, "new"), [cacheNameOf("old"), cacheNameOf("older")]);
  });

  it("never lists the current cache", () => {
    assert.deepEqual(outdatedCaches([cacheNameOf("new")], "new"), []);
  });
});

describe("cachedAddressFor", () => {
  it("answers every file of the build under its own address, whatever the query", () => {
    assert.equal(cachedAddressFor(request("/assets/app-1.js"), ROOT, FILES), `${ROOT}assets/app-1.js`);
    assert.equal(cachedAddressFor(request("/assets/app-1.js?v=2"), ROOT, FILES), `${ROOT}assets/app-1.js`);
    assert.equal(cachedAddressFor(request("/"), ROOT, FILES), ROOT);
  });

  it("gives navigations the page, unless they ask for another file of the build", () => {
    const navigate = { mode: "navigate" } as const;
    for (const url of ["/", "/index.html", "/?from=home", "/no/such/page"]) {
      assert.equal(cachedAddressFor(request(url, navigate), ROOT, FILES), ROOT, url);
    }
    const notices = `${ROOT}third-party-notices.txt`;
    assert.equal(cachedAddressFor(request("/third-party-notices.txt", navigate), ROOT, FILES), notices);
  });

  it("lets everything else pass", () => {
    const passed = [
      request("/assets/app-2.js"),
      request("/", { method: "POST" }),
      request("/assets/app-1.js", { method: "HEAD" }),
      request("https://example.com/assets/app-1.js"),
      request("https://example.com/", { mode: "navigate" }),
      request("http://127.0.0.1:10/", { mode: "navigate" }),
    ];
    for (const one of passed) assert.equal(cachedAddressFor(one, ROOT, FILES), null, JSON.stringify(one));
  });

  it("stays inside its own directory when the application does not live at the root", () => {
    const scope = `${ROOT}meridian/`;
    const navigate = { mode: "navigate" } as const;
    assert.equal(cachedAddressFor(request("/meridian/", navigate), scope, FILES), scope);
    assert.equal(cachedAddressFor(request("/meridian/assets/app-1.js"), scope, FILES), `${scope}assets/app-1.js`);
    assert.equal(cachedAddressFor(request("/", navigate), scope, FILES), null);
    assert.equal(cachedAddressFor(request("/assets/app-1.js"), scope, FILES), null);
  });
});

it("fetches the page from the root, because some hosts redirect index.html there", () => {
  assert.equal(addressOf("index.html", ROOT), ROOT);
});

it("tells tabs that run the application from tabs that show the notices", () => {
  assert.equal(showsShell(ROOT, ROOT, FILES), true);
  assert.equal(showsShell(`${ROOT}?from=home#top`, ROOT, FILES), true);
  assert.equal(showsShell(`${ROOT}third-party-notices.txt`, ROOT, FILES), false);
  assert.equal(showsShell("https://example.com/", ROOT, FILES), false);
});
