import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

export const NOTICES_FILE = "third-party-notices.txt";

const PACKAGE_DIRECTORY = /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/;
/** Code that a build tool adds by itself carries the tool's name, as in "\0rolldown/runtime.js". */
const TOOL_MODULE = /^\0(rolldown|vite)\//;
const LICENCE_FILE = /^(?:licen[cs]e|copying|notice)(?:[.-]|$)/i;
const RULE = "=".repeat(80);

export interface Notice {
  readonly name: string;
  readonly version: string;
  readonly licence: string;
  readonly text: string;
}

/**
 * The directories of the packages that the given modules belong to. A module
 * that can be attributed to nobody is an error, because its notice would be
 * missing without anyone noticing.
 */
export function packageDirectories(moduleIds: Iterable<string>, projectRoot: string): readonly string[] {
  const directories = new Set<string>();
  for (const id of moduleIds) {
    const [path = ""] = id.replace(/^\0(?=\/|[A-Za-z]:)/, "").split("?");
    const installed = PACKAGE_DIRECTORY.exec(path)?.[0];
    const tool = TOOL_MODULE.exec(id)?.[1];
    if (installed !== undefined) directories.add(installed);
    else if (tool !== undefined) directories.add(toolDirectory(tool));
    else if (!path.startsWith(`${projectRoot}/`)) {
      throw new Error(`The build contains ${JSON.stringify(id)}, and nobody is known to have written it.`);
    }
  }
  return [...directories];
}

function toolDirectory(name: string): string {
  const entry = import.meta.resolve(name);
  const found = PACKAGE_DIRECTORY.exec(new URL(entry).pathname)?.[0];
  if (found === undefined) throw new Error(`The package ${name} was not found from ${entry}.`);
  return decodeURIComponent(found);
}

/** Reads what a package's licence asks to be passed on. A package without a licence text must not ship. */
export function readNotice(directory: string): Notice {
  const manifest: unknown = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  const field = (name: string): string => {
    const value: unknown = typeof manifest === "object" && manifest !== null ? Reflect.get(manifest, name) : undefined;
    if (typeof value !== "string" || value === "") throw new Error(`${directory}/package.json has no ${name}.`);
    return value;
  };
  const files = readdirSync(directory)
    .filter((file) => LICENCE_FILE.test(file))
    .sort();
  const text = files
    .map((file) => readFileSync(join(directory, file), "utf8").trim())
    .filter((content) => content !== "")
    .join("\n\n");
  const [name, version, licence] = [field("name"), field("version"), field("license")];
  if (text === "") throw new Error(`${name} ${version} is part of the build and has no licence text.`);
  return { name, version, licence, text };
}

/** The same packages always give the same text, whatever order the bundler visited them in. */
export function formatNotices(notices: readonly Notice[]): string {
  const sorted = [...notices].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const sections = sorted.map(
    ({ name, version, licence, text }) => `${RULE}\n${name} ${version} (${licence})\n${RULE}\n\n${text}\n`,
  );
  return `Meridian contains code from the packages below, under these licences.\n\n${sections.join("\n")}`;
}

export interface NoticesPlugins {
  /** For the application's own build, which writes the file. */
  readonly application: Plugin;
  /** For the builds of Web Workers. Vite runs them apart from the application's, so they report here. */
  readonly worker: () => Plugin[];
}

/** Writes the notices of every package that is really in the bundle, or fails the build. */
export function thirdPartyNotices(): NoticesPlugins {
  let root = "";
  const workerModules = new Set<string>();
  return {
    worker: () => [
      {
        name: "meridian:worker-modules",
        generateBundle(_, bundle) {
          for (const id of moduleIdsIn(bundle)) workerModules.add(id);
        },
      },
    ],
    application: {
      name: "meridian:third-party-notices",
      apply: "build",
      configResolved(config) {
        root = config.root;
      },
      generateBundle(_, bundle) {
        const directories = packageDirectories([...moduleIdsIn(bundle), ...workerModules], root);
        this.emitFile({
          type: "asset",
          fileName: NOTICES_FILE,
          source: formatNotices(directories.map(readNotice)),
        });
      },
    },
  };
}

/** Structural, so that it accepts the bundler's own output type and a test's. */
type Bundle = Readonly<
  Record<string, { readonly type: "asset" } | { readonly type: "chunk"; readonly moduleIds: readonly string[] }>
>;

export function moduleIdsIn(bundle: Bundle): readonly string[] {
  return Object.values(bundle).flatMap((output) => (output.type === "chunk" ? output.moduleIds : []));
}
