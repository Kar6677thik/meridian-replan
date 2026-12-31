import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import {
  formatNotices,
  moduleIdsIn,
  NOTICES_FILE,
  type Notice,
  packageDirectories,
  readNotice,
  thirdPartyNotices,
} from "../../scripts/build/third-party-notices.ts";

const ROOT = "/work/app";

describe("packageDirectories", () => {
  it("names each package once, scoped, nested and marked modules included", () => {
    const ids = [
      `${ROOT}/src/ui/main.tsx`,
      `${ROOT}/node_modules/react/index.js`,
      `${ROOT}/node_modules/react/cjs/react.production.js`,
      `\0${ROOT}/node_modules/react-dom/client.js?commonjs-es-import`,
      `${ROOT}/node_modules/@scope/kit/dist/a.js`,
      "/work/node_modules/react-dom/node_modules/scheduler/index.js",
    ];
    assert.deepEqual(packageDirectories(ids, ROOT), [
      `${ROOT}/node_modules/react`,
      `${ROOT}/node_modules/react-dom`,
      `${ROOT}/node_modules/@scope/kit`,
      "/work/node_modules/react-dom/node_modules/scheduler",
    ]);
  });

  it("attributes code that the bundler adds to the bundler", () => {
    const [directory = ""] = packageDirectories(["\0rolldown/runtime.js"], ROOT);
    assert.equal(readNotice(directory).name, "rolldown");
  });

  it("refuses code of unknown origin", () => {
    for (const id of ["\0some-plugin/helper.js", "/elsewhere/file.js", `${ROOT}-other/file.js`]) {
      assert.throws(() => packageDirectories([id], ROOT), /nobody is known to have written it/, id);
    }
  });
});

describe("readNotice", () => {
  let directory = "";
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "meridian-package-"));
    writeFileSync(join(directory, "package.json"), '{ "name": "kit", "version": "1.2.3", "license": "MIT" }');
  });
  afterEach(() => rmSync(directory, { recursive: true }));

  it("joins the licence and notice files of a package, and nothing else", () => {
    writeFileSync(join(directory, "LICENSE.md"), "Permission is granted.\n");
    writeFileSync(join(directory, "NOTICE"), "By the kit authors.\n");
    writeFileSync(join(directory, "licenses.js"), "code");
    assert.deepEqual(readNotice(directory), {
      name: "kit",
      version: "1.2.3",
      licence: "MIT",
      text: "Permission is granted.\n\nBy the kit authors.",
    });
  });

  it("refuses a package whose licence text is missing or empty", () => {
    assert.throws(() => readNotice(directory), /kit 1\.2\.3 is part of the build and has no licence text/);
    writeFileSync(join(directory, "LICENSE"), "\n");
    assert.throws(() => readNotice(directory), /no licence text/);
  });

  it("refuses a package that does not state its licence", () => {
    writeFileSync(join(directory, "LICENSE"), "Permission is granted.");
    writeFileSync(join(directory, "package.json"), '{ "name": "kit", "version": "1.2.3" }');
    assert.throws(() => readNotice(directory), /has no license/);
  });
});

it("writes the same text whatever the order, with every licence in full", () => {
  const notice = (name: string): Notice => ({ name, version: "1.0.0", licence: "MIT", text: `Text of ${name}.` });
  const text = formatNotices([notice("b"), notice("a")]);
  assert.equal(text, formatNotices([notice("a"), notice("b")]));
  assert.ok(text.indexOf("a 1.0.0 (MIT)") < text.indexOf("b 1.0.0 (MIT)"));
  for (const name of ["a", "b"]) assert.ok(text.includes(`Text of ${name}.`));
});

it("reads the modules of every chunk and skips assets", () => {
  const bundle = {
    "app.js": { type: "chunk", moduleIds: ["one", "two"] },
    "app.css": { type: "asset" },
    "more.js": { type: "chunk", moduleIds: ["three"] },
  } as const;
  assert.deepEqual(moduleIdsIn(bundle), ["one", "two", "three"]);
});

it("includes a package that only a worker uses", async () => {
  const notices = thirdPartyNotices();
  const built = await build({
    root: fileURLToPath(new URL("worker-app/", import.meta.url)),
    configFile: false,
    logLevel: "warn",
    build: { write: false, modulePreload: { polyfill: false } },
    plugins: [notices.application],
    worker: { format: "es", plugins: notices.worker },
  });
  assert.ok("output" in built);
  const file = built.output.find(({ fileName }) => fileName === NOTICES_FILE);
  assert.ok(file?.type === "asset");
  assert.match(String(file.source), /^scheduler \d+\.\d+\.\d+ \(MIT\)$/m);
});
