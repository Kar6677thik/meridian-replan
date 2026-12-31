import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, release, totalmem } from "node:os";
import { fileURLToPath } from "node:url";
import { CASE_COUNT, ENUMERATION_LIMIT, MASTER_SEED, REPETITIONS, SEARCH_EXPANSIONS, WARM_UP } from "./definition.ts";
import { list, record, text } from "./json.ts";
import { CP_SAT_LIMITS, oracleVersions } from "./oracle.ts";

const ROOT = new URL("../", import.meta.url);
const BYTES_PER_MIB = 1024 * 1024;
/** Everything that can change an answer. Documents and the analysis cannot, so they may be edited after a run. */
const SOURCE_DIRECTORIES = ["src/domain/", "experiments/", "oracle/meridian_oracle/"];
const SOURCE_FILES = [
  "oracle/pyproject.toml",
  "oracle/uv.lock",
  "package-lock.json",
  "tests/oracle.ts",
  "tests/random-plans.ts",
  "tests/support.ts",
];

/** One command that added to the raw files, or that failed. */
export interface Invocation {
  readonly command: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly added: number;
  readonly remaining: number;
  readonly error: string | null;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface Manifest {
  readonly definition: unknown;
  readonly source: { readonly sha256: string };
  readonly invocations: readonly unknown[];
}

export function sha256(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

/** Which code produced the numbers. There is no commit to name, so every file is named by its hash. */
function describeSource(): { readonly commit: null; readonly note: string; readonly sha256: string; files: unknown } {
  const names = [
    ...SOURCE_DIRECTORIES.flatMap((directory) =>
      readdirSync(new URL(directory, ROOT))
        .filter((name) => /\.(?:ts|py)$/.test(name))
        .map((name) => `${directory}${name}`),
    ),
    ...SOURCE_FILES,
  ].sort();
  const files = Object.fromEntries(names.map((name) => [name, sha256(readFileSync(new URL(name, ROOT)))]));
  return {
    commit: null,
    note: "The repository had no commit at the time. `sha256` is the hash of `files` as compact JSON.",
    sha256: sha256(JSON.stringify(files)),
    files,
  };
}

/** The CPUs this process may run on, as Linux writes them, or null elsewhere. */
export function allowedCpus(): string | null {
  const path = "/proc/self/status";
  if (!existsSync(path)) return null;
  return /^Cpus_allowed_list:\s*(\S+)$/m.exec(readFileSync(path, "utf8"))?.[1] ?? null;
}

function describeSystem(): string {
  const path = "/etc/os-release";
  const name = existsSync(path) ? /^PRETTY_NAME="(.*)"$/m.exec(readFileSync(path, "utf8"))?.[1] : undefined;
  return `${name ?? process.platform}, kernel ${release()}, ${arch()}`;
}

/** Opens the manifest of a run, or starts one. Refuses to add to a run that other code or settings began. */
export function openManifest(directory: URL, python: string, caseCount: number, note: string | null): Manifest {
  const definition = {
    cases: caseCount,
    isFullExperiment: caseCount === CASE_COUNT,
    seeds: { master: MASTER_SEED, warmUp: WARM_UP.seed, cpSat: CP_SAT_LIMITS.seed },
    budgets: { searchExpansions: SEARCH_EXPANSIONS, enumerationCandidates: ENUMERATION_LIMIT, cpSat: CP_SAT_LIMITS },
    timing: { repetitions: REPETITIONS, warmUp: WARM_UP },
  };
  const source = describeSource();
  const path = new URL("manifest.json", directory);
  if (existsSync(path)) {
    const found = record(JSON.parse(readFileSync(path, "utf8")));
    const foundSource = record(found.source);
    if (foundSource.sha256 !== source.sha256 || JSON.stringify(found.definition) !== JSON.stringify(definition)) {
      throw new Error("This run was started by other code or with other settings. Start a new run.");
    }
    return {
      ...found,
      definition,
      source: { ...foundSource, sha256: text(foundSource.sha256) },
      invocations: list(found.invocations),
    };
  }
  const [cpu] = cpus();
  const manifest = {
    definition,
    source,
    hardware: {
      cpu: cpu?.model.trim() ?? "unknown",
      logicalCpus: cpus().length,
      memoryMiB: Math.round(totalmem() / BYTES_PER_MIB),
      note,
    },
    software: { system: describeSystem(), node: process.versions.node, ...oracleVersions(python) },
    invocations: [],
  };
  writeManifest(directory, manifest);
  return manifest;
}

export function writeManifest(directory: URL, manifest: Manifest): void {
  writeFileSync(new URL("manifest.json", directory), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Probes the clock on every CPU in turn, because it need not be the same on all. Empty without `taskset`. */
export function probeEveryCpu(): Readonly<Record<string, unknown>> {
  const script = fileURLToPath(new URL("clock.ts", import.meta.url));
  return Object.fromEntries(
    cpus().flatMap((_, cpu) => {
      const { status, stdout } = spawnSync("taskset", ["-c", String(cpu), process.execPath, script], {
        encoding: "utf8",
      });
      return status === 0 ? [[String(cpu), JSON.parse(stdout)] as const] : [];
    }),
  );
}
