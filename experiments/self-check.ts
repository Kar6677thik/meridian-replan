// Checks the oracle itself, without the search: CP-SAT against exhaustive enumeration on tiny seeded plans.
import type { Plan } from "../src/domain/plan.ts";
import { randomPlan, STRATA, strataOf, TINY } from "../tests/random-plans.ts";
import { seededRandom } from "../tests/support.ts";
import { type Answer, askEnumeration, inspect } from "./answers.ts";
import { judge } from "./judge.ts";
import { askOracle, requireOraclePython } from "./oracle.ts";

const SEED = 20261229;
const PLANS_PER_STRATUM = 50;

const random = seededRandom(SEED);
const plans = STRATA.flatMap((stratum) =>
  Array.from(
    { length: PLANS_PER_STRATUM },
    (_, i) => [`${stratum} ${i + 1}`, randomPlan(random, TINY, stratum)] as const,
  ),
);
const byId = new Map<string, Plan>(plans);
const shown = new Map<string, number>();
const claims = new Map<string, number>();
const count = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
let failures = 0;

for await (const { case: id, claimed } of askOracle(requireOraclePython(), plans)) {
  const plan = byId.get(id);
  if (plan === undefined) throw new Error(`There is no plan ${id}.`);
  const answers: readonly Answer[] = [
    inspect(id, plan, "cp_sat", claimed),
    inspect(id, plan, "enumeration", askEnumeration(plan)),
  ];
  count(claims, claimed.claim);
  for (const stratum of strataOf(plan)) count(shown, stratum);
  const { invalid, misreported, contradictions, disagreements } = judge(answers);
  const isProven = claimed.claim === "OPTIMAL" || claimed.claim === "INFEASIBLE";
  if (isProven && [invalid, misreported, contradictions, disagreements].every(({ length }) => length === 0)) continue;
  failures += 1;
  console.error(JSON.stringify({ id, plan, answers }));
}

const describe = (counts: ReadonlyMap<string, number>) => [...counts].map(([key, n]) => `${key} ${n}`).join(", ");
console.log(`oracle self-check: ${plans.length} tiny plans, seed ${SEED}, ${failures} without exact agreement`);
console.log(`  CP-SAT said: ${describe(claims)}`);
console.log(`  difficulties shown: ${describe(shown)}`);
if (failures > 0) process.exitCode = 1;
