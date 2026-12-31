# ADR 0001: Bounded solver termination

Status: proposed, for M2. 26 December 2026.

## Context

The solver runs in a browser tab on whatever device the organizer has. Scheduling with alternatives and optional work is NP-hard, so some plans will not finish in the time a person will wait. The organizer may drop someone's work because of the answer, so "we stopped looking" and "it cannot be done" must never read the same.

## Decision

Every attempt has a budget counted in node expansions, 50,000 by default and configurable. It ends in one of four statuses:

| Status | Plan | Claim |
|---|---|---|
| `OPTIMAL` | yes | No better plan exists. Every branch was searched or cut by a sound bound. |
| `FEASIBLE` | yes | This plan is legal. A better one may exist. |
| `INFEASIBLE` | no | No legal plan exists. Every branch was searched or cut by a sound bound. |
| `UNKNOWN` | no | The budget ran out before any plan was found. |

- Running out of budget gives only `FEASIBLE` or `UNKNOWN`. The organizer can then continue the search.
- Cancelling gives no status and no suggestion.
- Elapsed time is reported next to the result and never decides it.
- An independent checker, sharing no code with the search, validates each plan before it is shown.
- Comparing deadline D with D+5 is provisional unless both sides are `OPTIMAL` or `INFEASIBLE`.

## Alternatives

- **A time limit.** It matches what people feel, but the same plan could give different answers on two devices, which makes failures hard to reproduce.
- **No limit.** It always ends in a proof, but possibly long after the deadline.
- **A heuristic only.** It is simpler and fast, but can never say that a cut is necessary.
- **CP-SAT in the browser or on a server.** It is stronger, but adds a large download or a network dependency. It stays in the tests as an oracle.

## Consequences

- Results are reproducible from the plan and the budget.
- The same budget takes longer on a slow phone, so elapsed time has to be measured on one.
- The UI must word four outcomes clearly.
- Each bound needs an argument for its soundness, and a comparison with the oracle.

## Revisit when

In the 1,000-case experiment, more than 10% of cases end without a proof at the default budget, or p95 input to preview is above 200 ms. Both thresholds are provisional.

## References

- [CP-SAT solver statuses](https://developers.google.com/optimization/cp/cp_solver)
- [Job shop scheduling](https://developers.google.com/optimization/scheduling/job_shop)
