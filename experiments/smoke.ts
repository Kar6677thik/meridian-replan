// A small version of the experiment for `npm run check`: other seeds, every solver, the same judge.
import { readFileSync } from "node:fs";
import type { Plan } from "../src/domain/plan.ts";
import { DEFAULT_MAX_EXPANSIONS } from "../src/domain/search.ts";
import { decodeSnapshot } from "../src/domain/snapshot.ts";
import { type Answer, askEnumeration, askRightShift, askSearch, candidateCount, inspect } from "./answers.ts";
import { caseSpecs, drawCase } from "./cases.ts";
import { ENUMERATION_LIMIT } from "./definition.ts";
import { judge } from "./judge.ts";
import { askOracle, findOraclePython, MISSING_ORACLE } from "./oracle.ts";

const SEED = 7_000_000;
const CASES = 40;
const FIXTURES = ["two-beat-one", "no-slack"];

function readFixture(name: string): Plan {
  const result = decodeSnapshot(readFileSync(new URL(`../fixtures/${name}.plan.json`, import.meta.url), "utf8"));
  if (!result.ok) throw new Error(`${name}: ${JSON.stringify(result.errors)}`);
  return result.plan;
}

const python = findOraclePython();
if (python === null) {
  console.log(`experiment smoke test SKIPPED: ${MISSING_ORACLE}`);
} else {
  const plans = new Map<string, Plan>([
    ...FIXTURES.map((name) => [name, readFixture(name)] as const),
    ...caseSpecs(SEED, CASES).map((spec) => [spec.id, drawCase(spec).plan] as const),
  ]);
  let [failures, certified, open] = [0, 0, 0];
  for await (const { case: id, claimed } of askOracle(python, plans)) {
    const plan = plans.get(id);
    if (plan === undefined) throw new Error(`There is no plan ${id}.`);
    const search = inspect(id, plan, "search", askSearch(plan, DEFAULT_MAX_EXPANSIONS));
    const answers: readonly Answer[] = [
      inspect(id, plan, "cp_sat", claimed),
      search,
      inspect(id, plan, "right_shift", askRightShift(plan)),
      ...(candidateCount(plan) <= ENUMERATION_LIMIT ? [inspect(id, plan, "enumeration", askEnumeration(plan))] : []),
    ];
    if (claimed.provenTiers === search.provenTiers && search.provenTiers > 0) certified += 1;
    else open += 1;
    const { invalid, misreported, contradictions, disagreements } = judge(answers);
    if ([invalid, misreported, contradictions, disagreements].every(({ length }) => length === 0)) continue;
    failures += 1;
    console.error(JSON.stringify({ id, plan, answers }));
  }
  console.log(
    `experiment smoke test: ${plans.size} cases, ${certified} proven by both the search and CP-SAT, ` +
      `${open} not proven by both, ${failures} with a contradiction`,
  );
  if (failures > 0 || certified === 0) process.exitCode = 1;
}
