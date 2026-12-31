import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { describeBuild, SERVICE_WORKER_FILE } from "../../scripts/build/offline-shell.ts";

let directory = "";
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "meridian-build-"));
});
afterEach(() => rmSync(directory, { recursive: true }));

const write = (path: string, content: string): void => {
  mkdirSync(dirname(join(directory, path)), { recursive: true });
  writeFileSync(join(directory, path), content);
};
const pathsIn = () => describeBuild(directory).files.map(({ path }) => path);

describe("describeBuild", () => {
  it("lists every file at every depth, except the service worker itself", () => {
    write("index.html", "page");
    write("icon.svg", "icon");
    write("assets/app-1.js", "app");
    write("assets/deep/solver.js", "solver");
    write(SERVICE_WORKER_FILE, "worker");
    assert.deepEqual(pathsIn(), ["assets/app-1.js", "assets/deep/solver.js", "icon.svg", "index.html"]);
  });

  it("hashes the content in the form that a browser checks", () => {
    write("index.html", "page");
    // printf page | openssl dgst -sha256 -binary | base64
    assert.deepEqual(describeBuild(directory).files, [
      { path: "index.html", integrity: "sha256-NmAxWprz3yVdjxmrB35Hl4IrQUiKDioEvGr3EhPCMnQ=" },
    ]);
  });

  it("changes the version when a file changes, appears or is renamed, and not otherwise", () => {
    write("index.html", "page");
    write("assets/app-1.js", "app");
    const versions = [describeBuild(directory).version];
    assert.equal(describeBuild(directory).version, versions[0]);
    write("assets/app-1.js", "changed");
    versions.push(describeBuild(directory).version);
    write("assets/app-2.js", "more");
    versions.push(describeBuild(directory).version);
    renameSync(join(directory, "assets/app-2.js"), join(directory, "assets/app-3.js"));
    versions.push(describeBuild(directory).version);
    assert.equal(new Set(versions).size, versions.length, versions.join(" "));
  });

  it("refuses a build without a page and a file name that a URL would change", () => {
    write("assets/app-1.js", "app");
    assert.throws(() => describeBuild(directory), /no index\.html/);
    write("index.html", "page");
    write("50% off.txt", "text");
    assert.throws(() => describeBuild(directory), /cannot hold a file named "50% off\.txt"/);
  });
});
