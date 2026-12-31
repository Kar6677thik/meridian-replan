import type { Answer, Solver, Tiers } from "./answers.ts";

/** A claimed proof that a legal schedule of another solver refutes. */
export interface Contradiction {
  readonly prover: Solver;
  readonly refutedBy: Solver;
}

export interface Verdict {
  /** Solvers whose schedule breaks a rule. */
  readonly invalid: readonly Solver[];
  /** Solvers whose reported objective is not the one their schedule has. */
  readonly misreported: readonly Solver[];
  readonly contradictions: readonly Contradiction[];
  /** Pairs of finished proofs that differ, whoever is right. */
  readonly disagreements: readonly (readonly [Solver, Solver])[];
  /** The proven best objective, null if nobody proved one, "none" if no legal schedule exists. */
  readonly certified: Tiers | "none" | null;
}

export function isProven({ claim }: Answer): boolean {
  return claim === "OPTIMAL" || claim === "INFEASIBLE";
}

/** Negative when `a` is the better objective. The kept value counts up, the other tiers count down. */
export function compareTiers(a: Tiers, b: Tiers, tierCount: number = a.length): number {
  const [firstDifference = 0] = a
    .map((value, tier) => (tier === 0 ? (b[tier] ?? 0) - value : value - (b[tier] ?? 0)))
    .slice(0, tierCount)
    .filter((difference) => difference !== 0);
  return firstDifference;
}

/** The first tier in which an objective falls short of the best one, and by how much. Null when it is as good. */
export function gapTo(best: Tiers, reached: Tiers): { readonly tier: number; readonly amount: number } | null {
  const tier = best.findIndex((value, index) => value !== reached[index]);
  return tier === -1 ? null : { tier, amount: Math.abs((best[tier] ?? 0) - (reached[tier] ?? 0)) };
}

/** Holds the answers to one case against each other. Only a schedule that passed the check counts as evidence. */
export function judge(answers: readonly Answer[]): Verdict {
  const legal = answers.flatMap(({ solver, measured, violations }) =>
    measured !== null && violations.length === 0 ? [{ solver, measured }] : [],
  );
  const contradictions = answers.flatMap((prover) =>
    legal
      .filter(({ solver, measured }) => solver !== prover.solver && refutes(measured, prover))
      .map(({ solver }): Contradiction => ({ prover: prover.solver, refutedBy: solver })),
  );
  const proofs = answers.filter(isProven);
  const disagreements = proofs.flatMap((a, index) =>
    proofs.slice(index + 1).flatMap((b) => (isSameAnswer(a, b) ? [] : [[a.solver, b.solver] as const])),
  );
  return {
    invalid: answers.filter(({ violations }) => violations.length > 0).map(({ solver }) => solver),
    misreported: answers.filter(({ tiers, measured }) => !isSameTiers(tiers, measured)).map(({ solver }) => solver),
    contradictions,
    disagreements,
    certified: proofs[0] === undefined ? null : (proofs[0].tiers ?? "none"),
  };
}

/** Equal claims about the objective. The schedules may differ, because CP-SAT does not break ties. */
export function isSameAnswer(a: Answer, b: Answer): boolean {
  return a.claim === b.claim && isSameTiers(a.tiers, b.tiers);
}

function refutes(measured: Tiers, prover: Answer): boolean {
  if (prover.claim === "INFEASIBLE") return true;
  return prover.tiers !== null && compareTiers(measured, prover.tiers, prover.provenTiers) < 0;
}

function isSameTiers(a: Tiers | null, b: Tiers | null): boolean {
  if (a === null || b === null) return a === b;
  return a.every((value, tier) => value === b[tier]);
}
