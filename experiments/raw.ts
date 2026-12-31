import { existsSync, readFileSync } from "node:fs";
import { type Answer, type Places, SOLVERS, type Tiers } from "./answers.ts";
import { list, number, oneOf, orNull, readLines, record, text } from "./json.ts";

const CLAIMS = ["OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN"] as const;

/** The raw files of one run, next to its manifest. */
export const RAW_FILES = {
  cases: "cases.jsonl",
  solutions: "solutions.jsonl",
  oracle: "oracle.jsonl",
  timing: "timing.jsonl",
} as const;

/** One case as it is stored: everything but the plan, which its seed gives back and its hash confirms. */
export interface CaseRecord {
  readonly case: string;
  readonly seed: number;
  readonly stratum: string;
  readonly size: string;
  readonly kind: string;
  readonly redraws: number;
  readonly tasks: number;
  readonly resources: number;
  readonly horizonMinutes: number;
  readonly features: readonly string[];
  /** The most combinations the enumerator would have to consider. */
  readonly candidates: number;
  readonly planSha256: string;
}

export interface TimingRecord {
  readonly case: string;
  readonly repetition: number;
  readonly milliseconds: number;
  readonly nodes: number;
  readonly claim: string;
}

export function readCaseRecords(directory: URL): readonly CaseRecord[] {
  return readRaw(directory, RAW_FILES.cases, (value) => {
    const fields = record(value);
    return {
      case: text(fields.case),
      seed: number(fields.seed),
      stratum: text(fields.stratum),
      size: text(fields.size),
      kind: text(fields.kind),
      redraws: number(fields.redraws),
      tasks: number(fields.tasks),
      resources: number(fields.resources),
      horizonMinutes: number(fields.horizonMinutes),
      features: list(fields.features).map(text),
      candidates: number(fields.candidates),
      planSha256: text(fields.planSha256),
    };
  });
}

export function readAnswers(directory: URL, file: "solutions" | "oracle"): readonly Answer[] {
  return readRaw(directory, RAW_FILES[file], (value) => {
    const fields = record(value);
    return {
      case: text(fields.case),
      solver: oneOf(SOLVERS, fields.solver),
      claim: oneOf(CLAIMS, fields.claim),
      provenTiers: number(fields.provenTiers),
      tiers: orNull(fields.tiers, readTiers),
      places: orNull(fields.places, readPlaces),
      effort: Object.fromEntries(Object.entries(record(fields.effort)).map(([name, spent]) => [name, number(spent)])),
      violations: list(fields.violations).map(text),
      measured: orNull(fields.measured, readTiers),
    };
  });
}

export function readTimings(directory: URL): readonly TimingRecord[] {
  return readRaw(directory, RAW_FILES.timing, (value) => {
    const fields = record(value);
    return {
      case: text(fields.case),
      repetition: number(fields.repetition),
      milliseconds: number(fields.milliseconds),
      nodes: number(fields.nodes),
      claim: text(fields.claim),
    };
  });
}

export function readTiers(value: unknown): Tiers {
  const [keptValue, changed, shift, finish, ...rest] = list(value).map(number);
  if (keptValue === undefined || changed === undefined || shift === undefined || finish === undefined || rest.length) {
    throw new Error(`Expected four tiers, got ${JSON.stringify(value)}.`);
  }
  return [keptValue, changed, shift, finish];
}

export function readPlaces(value: unknown): Places {
  return Object.fromEntries(
    Object.entries(record(value)).map(([taskId, place]) => {
      const [start, bundleId] = list(place);
      return [taskId, [number(start), text(bundleId)] as const];
    }),
  );
}

function readRaw<T>(directory: URL, file: string, read: (value: unknown) => T): readonly T[] {
  const path = new URL(file, directory);
  return existsSync(path) ? readLines(readFileSync(path, "utf8"), read) : [];
}
