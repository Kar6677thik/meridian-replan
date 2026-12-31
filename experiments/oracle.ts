import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Plan } from "../src/domain/plan.ts";
import { encodeSnapshot } from "../src/domain/snapshot.ts";
import { type Claimed, TIER_COUNT } from "./answers.ts";
import { list, number, oneOf, orNull, record, text } from "./json.ts";
import { readPlaces, readTiers } from "./raw.ts";

/** CP-SAT's limits for one tier. The deterministic one counts work, so it does not depend on the machine. */
export const CP_SAT_LIMITS = { deterministicTimePerTier: 60, wallSecondsPerTier: 300, workers: 1, seed: 1 } as const;

const PROJECT = fileURLToPath(new URL("../oracle/", import.meta.url));

/** The interpreter of the oracle's environment, where uv puts it, or null if it is not installed. */
export function findOraclePython(): string | null {
  const environment = resolve(process.env.UV_PROJECT_ENVIRONMENT ?? join(PROJECT, ".venv"));
  const python = join(environment, "bin", "python");
  return existsSync(python) ? python : null;
}

export const MISSING_ORACLE =
  "the Python environment of the CP-SAT oracle is not installed; `uv sync --project oracle --frozen` installs it";

export function requireOraclePython(): string {
  const python = findOraclePython();
  if (python === null) throw new Error(`Cannot run: ${MISSING_ORACLE}.`);
  return python;
}

export function oracleVersions(python: string): { readonly python: string; readonly ortools: string } {
  const { status, stdout, stderr } = spawnSync(python, ["-m", "meridian_oracle", "--versions"], {
    cwd: PROJECT,
    encoding: "utf8",
  });
  if (status !== 0) throw new Error(`The oracle does not start: ${stderr}`);
  const versions = record(JSON.parse(stdout));
  return { python: text(versions.python), ortools: text(versions.ortools) };
}

/** Sends the plans to one oracle process, one after another, and yields each answer as it comes. */
export async function* askOracle(
  python: string,
  plans: Iterable<readonly [caseId: string, plan: Plan]>,
): AsyncGenerator<{ readonly case: string; readonly claimed: Claimed }> {
  const { deterministicTimePerTier, wallSecondsPerTier, seed } = CP_SAT_LIMITS;
  const limits = [
    ["--deterministic-time", deterministicTimePerTier],
    ["--wall-seconds", wallSecondsPerTier],
    ["--seed", seed],
  ];
  const child = spawn(python, ["-m", "meridian_oracle", ...limits.flat().map(String)], {
    cwd: PROJECT,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  try {
    for (const [caseId, plan] of plans) {
      child.stdin.write(`${JSON.stringify({ case: caseId, snapshot: JSON.parse(encodeSnapshot(plan)) })}\n`);
      const { done, value } = await lines.next();
      if (done) throw new Error(`The oracle stopped at case ${caseId}.`);
      const answer = record(JSON.parse(value));
      if (answer.case !== caseId) throw new Error(`The oracle answered ${text(answer.case)} instead of ${caseId}.`);
      yield { case: caseId, claimed: readClaim(answer) };
    }
  } finally {
    child.kill();
  }
}

function readClaim(answer: ReturnType<typeof record>): Claimed {
  const claim = oneOf(["OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN"], answer.claim);
  const statuses = list(answer.tierStatuses).map(text);
  const proven = statuses.filter((status) => status === "OPTIMAL").length;
  if (statuses.length !== TIER_COUNT || (claim === "OPTIMAL") !== (proven === TIER_COUNT)) {
    throw new Error(`The oracle claims ${claim} with tiers ${statuses.join(", ")}.`);
  }
  return {
    claim,
    provenTiers: claim === "INFEASIBLE" ? TIER_COUNT : proven,
    tiers: orNull(answer.tiers, readTiers),
    places: orNull(answer.places, readPlaces),
    effort: { deterministicTime: number(answer.deterministicTime), wallSeconds: number(answer.wallSeconds) },
  };
}
