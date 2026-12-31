// The 1,000-case experiment. Every step appends to raw files and can be stopped and started again:
//   node experiments/run.ts --run NAME [--step cases|solve|certify|time] [--minutes N] [--cases N] [--note TEXT]
// Without --step it does all of them. With --minutes a step stops early and exits with code 3 if work is left.
// The note goes into the manifest of a new run, for what the machine cannot say about itself.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { Plan } from "../src/domain/plan.ts";
import { repairPlan } from "../src/domain/search.ts";
import { encodeSnapshot } from "../src/domain/snapshot.ts";
import { type Answer, askEnumeration, askRightShift, askSearch, candidateCount, inspect } from "./answers.ts";
import { type Case, caseSpecs, drawCase, featuresOf } from "./cases.ts";
import { probeClock } from "./clock.ts";
import { CASE_COUNT, ENUMERATION_LIMIT, MASTER_SEED, REPETITIONS, SEARCH_EXPANSIONS, WARM_UP } from "./definition.ts";
import { toLines } from "./json.ts";
import { allowedCpus, openManifest, probeEveryCpu, sha256, writeManifest } from "./manifest.ts";
import { askOracle, requireOraclePython } from "./oracle.ts";
import { type CaseRecord, RAW_FILES, readAnswers, readTimings, type TimingRecord } from "./raw.ts";

const STEPS = ["cases", "solve", "certify", "time"] as const;
type Step = (typeof STEPS)[number];
const EXIT_WORK_LEFT = 3;
const MS_PER_MINUTE = 60_000;

const { values } = parseArgs({
  options: {
    run: { type: "string" },
    step: { type: "string" },
    minutes: { type: "string" },
    cases: { type: "string" },
    note: { type: "string" },
  },
});
const runId = values.run ?? `${new Date().toISOString().slice(0, 10)}-local`;
if (!/^[a-z0-9-]+$/.test(runId)) throw new Error("A run name holds small letters, digits and hyphens.");
const caseCount = Number(values.cases ?? CASE_COUNT);
if (!Number.isInteger(caseCount) || caseCount < 1) throw new Error("--cases takes a whole number from 1.");
const step = STEPS.find((name) => name === values.step);
if (values.step !== undefined && step === undefined) throw new Error(`--step takes one of ${STEPS.join(", ")}.`);
const stopAt =
  values.minutes === undefined ? Number.POSITIVE_INFINITY : Date.now() + Number(values.minutes) * MS_PER_MINUTE;
if (Number.isNaN(stopAt)) throw new Error("--minutes takes a number.");
const directory = new URL(`../results/${runId}/`, import.meta.url);

/** What one step did. `details` goes into the manifest as it is. */
interface Progress {
  readonly added: number;
  readonly remaining: number;
  readonly details?: Readonly<Record<string, unknown>>;
}

if (step === undefined) runAllSteps();
else await runStep(step);

function quoted(argument: string): string {
  return argument.includes(" ") ? JSON.stringify(argument) : argument;
}

/** Each step gets a process of its own, and so does each repetition of the timing. */
function runAllSteps(): void {
  const timed = Array.from({ length: REPETITIONS }, (): Step => "time");
  for (const next of ["cases", "solve", "certify", ...timed] satisfies Step[]) {
    const forwarded = ["--run", runId, "--cases", String(caseCount), "--step", next].concat(
      values.note === undefined ? [] : ["--note", values.note],
    );
    const { status } = spawnSync(process.execPath, [import.meta.filename, ...forwarded], { stdio: "inherit" });
    if (status !== 0) process.exit(status ?? 1);
  }
}

async function runStep(name: Step): Promise<void> {
  mkdirSync(directory, { recursive: true });
  const manifest = openManifest(directory, requireOraclePython(), caseCount, values.note ?? null);
  const cpus = allowedCpus();
  const startedAt = new Date().toISOString();
  let progress: Progress = { added: 0, remaining: Number.NaN };
  let error: string | null = null;
  try {
    const cases = caseSpecs(MASTER_SEED, caseCount).map(drawCase);
    progress = await { cases: writeCases, solve, certify, time }[name](cases);
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.message : String(thrown);
  }
  const pinned = cpus !== null && /^\d+$/.test(cpus) ? `taskset -c ${cpus} ` : "";
  const invocation = {
    command: `${pinned}node experiments/run.ts ${process.argv.slice(2).map(quoted).join(" ")}`,
    startedAt,
    endedAt: new Date().toISOString(),
    added: progress.added,
    remaining: progress.remaining,
    error,
    details: { allowedCpus: cpus, ...progress.details },
  };
  writeManifest(directory, { ...manifest, invocations: [...manifest.invocations, invocation] });
  console.log(`${name}: added ${progress.added}, remaining ${progress.remaining}${error === null ? "" : `, ${error}`}`);
  if (error !== null) process.exitCode = 1;
  else if (progress.remaining > 0) process.exitCode = EXIT_WORK_LEFT;
}

function append(file: keyof typeof RAW_FILES, lines: readonly unknown[]): void {
  appendFileSync(new URL(RAW_FILES[file], directory), toLines(lines));
}

/** Writes the list of cases, or confirms that the stored one is what the seeds give. */
function writeCases(cases: readonly Case[]): Progress {
  const path = new URL(RAW_FILES.cases, directory);
  const content = toLines(
    cases.map(
      ({ id, seed, stratum, size, kind, redraws, plan }): CaseRecord => ({
        case: id,
        seed,
        stratum,
        size,
        kind,
        redraws,
        tasks: plan.tasks.length,
        resources: plan.resources.length,
        horizonMinutes: plan.deadline - plan.now,
        features: featuresOf(plan),
        candidates: candidateCount(plan),
        planSha256: sha256(encodeSnapshot(plan)),
      }),
    ),
  );
  if (existsSync(path)) {
    if (readFileSync(path, "utf8") !== content) throw new Error("The stored cases are not what the seeds give.");
    return { added: 0, remaining: 0 };
  }
  writeFileSync(path, content);
  return { added: cases.length, remaining: 0, details: { clockByCpu: probeEveryCpu() } };
}

/** Right shift, the bounded search and, where a case is small enough, enumeration. */
function solve(cases: readonly Case[]): Progress {
  const done = new Set(readAnswers(directory, "solutions").map((answer) => answer.case));
  const waiting = cases.filter(({ id }) => !done.has(id));
  let added = 0;
  for (const { id, plan } of waiting) {
    if (Date.now() >= stopAt) break;
    const answers: readonly Answer[] = [
      inspect(id, plan, "right_shift", askRightShift(plan)),
      inspect(id, plan, "search", askSearch(plan, SEARCH_EXPANSIONS)),
      ...(candidateCount(plan) <= ENUMERATION_LIMIT ? [inspect(id, plan, "enumeration", askEnumeration(plan))] : []),
    ];
    append("solutions", answers);
    added += 1;
  }
  return { added, remaining: waiting.length - added };
}

async function certify(cases: readonly Case[]): Promise<Progress> {
  const done = new Set(readAnswers(directory, "oracle").map((answer) => answer.case));
  const waiting = cases.filter(({ id }) => !done.has(id));
  const plans = new Map<string, Plan>(waiting.map(({ id, plan }) => [id, plan]));
  let added = 0;
  if (waiting.length > 0) {
    for await (const { case: id, claimed } of askOracle(requireOraclePython(), plans)) {
      const plan = plans.get(id);
      if (plan === undefined) throw new Error(`There is no case ${id}.`);
      append("oracle", [inspect(id, plan, "cp_sat", claimed)]);
      added += 1;
      if (Date.now() >= stopAt) break;
    }
  }
  return { added, remaining: waiting.length - added };
}

/** One repetition over all cases, or the rest of it, in this process. Times `repairPlan` alone. */
function time(cases: readonly Case[]): Progress {
  const cpus = allowedCpus();
  if (cpus !== null && !/^\d+$/.test(cpus)) throw new Error("Timing has to be pinned to one CPU: taskset -c 0 ...");
  const recorded = readTimings(directory);
  const repetition = Array.from({ length: REPETITIONS }, (_, index) => index + 1).find(
    (number) => recorded.filter((entry) => entry.repetition === number).length < cases.length,
  );
  if (repetition === undefined) return { added: 0, remaining: 0 };
  const done = new Set(recorded.filter((entry) => entry.repetition === repetition).map((entry) => entry.case));
  const waiting = cases.filter(({ id }) => !done.has(id));

  const clock = probeClock();
  for (const spec of caseSpecs(WARM_UP.seed, WARM_UP.cases)) repairPlan(drawCase(spec).plan, WARM_UP.expansions);
  let added = 0;
  for (const { id, plan } of waiting) {
    if (Date.now() >= stopAt) break;
    const start = performance.now();
    const { status, nodesVisited } = repairPlan(plan, SEARCH_EXPANSIONS);
    const milliseconds = Number((performance.now() - start).toFixed(4));
    append("timing", [
      { case: id, repetition, milliseconds, nodes: nodesVisited, claim: status } satisfies TimingRecord,
    ]);
    added += 1;
  }
  return {
    added,
    remaining: waiting.length - added,
    details: { repetition, clock, peakResidentKiB: process.resourceUsage().maxRSS },
  };
}
