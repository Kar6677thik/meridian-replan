import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { it } from "node:test";

/** What each layer may import. Anything else, packages included, is a violation. */
const ALLOWED_IMPORTS = {
  domain: /^\.\/[a-z-]+\.ts$/,
  application: /^\.\/[a-z-]+\.ts$|^\.\.\/domain\/[a-z-]+\.ts$/,
  storage: /^\.\/[a-z-]+\.ts$|^\.\.\/(?:domain|application)\/[a-z-]+\.ts$/,
  worker: /^\.\/[a-z-]+\.ts$|^\.\.\/(?:domain|application)\/[a-z-]+\.ts$/,
  offline: /^\.\/[a-z-]+\.ts$|^\.\.\/application\/[a-z-]+\.ts$/,
  ui: /^react$|^\.\/[a-z-]+\.tsx?$|^\.\.\/(?:domain|application)\/[a-z-]+\.ts$/,
};
/** The composition root builds the real adapters, so it alone may import anything. */
const COMPOSITION_ROOT = "main.tsx";

for (const [layer, allowed] of Object.entries(ALLOWED_IMPORTS)) {
  it(`keeps imports in src/${layer} pointing inwards`, () => {
    const directory = new URL(`../src/${layer}/`, import.meta.url);
    const files = readdirSync(directory).filter((file) => layer !== "ui" || file !== COMPOSITION_ROOT);
    assert.ok(files.length > 0);
    for (const file of files) {
      const source = readFileSync(new URL(file, directory), "utf8");
      for (const [, target = ""] of source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
        assert.match(target, allowed, `${file} imports ${target}`);
      }
    }
  });
}
