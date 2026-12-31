# ADR 0008: An oracle that proves one tier at a time

Status: proposed. 29 December 2026.

## Context

The search claims proofs, and people drop work because of them. Exhaustive enumeration checks those claims only for plans of up to four tasks. The brief asks for a second opinion on realistic sizes, from CP-SAT, over 1,000 seeded cases, with every unknown reported.

A comparison proves little if both sides share a mistake, or if the cases that would embarrass the search are missing.

## Decision

1. **`oracle/` is written from the rules in [design.md](../design.md#legal-schedules-built)**, in Python, and shares no code with the search, the checker or the enumerator. Enumeration checks the oracle first, without the search.
2. **Each tier of the objective is a solve of its own.** The proven optimum becomes a constraint for the next tier. After a tier without a proof the oracle stops, because a lower tier means nothing then. It says how many tiers are proven.
3. **The limit counts CP-SAT's deterministic time**, with one worker and a fixed seed, so a rerun gives the same answers on any machine. A limit in seconds exists only against a hang.
4. **Tier 5 is left to enumeration.** It orders text, which CP-SAT cannot express simply, and it never changes what a person gives up.
5. **A schedule is evidence only after `checkSchedule` accepts it.** A proof is false when a legal schedule beats it, whichever solver found that schedule. The same rule judges CP-SAT.
6. **Cases are drawn from a seed and never removed.** The generator looks only at the plan, never at an answer.

## Alternatives

- **One weighted sum of all tiers.** One solve instead of four, but the weights have to exceed every lower tier, and a proof would no longer say which tier it covers.
- **A time limit in seconds.** Unknowns would then depend on what else the machine was doing.
- **Translating the checker into Python.** Quicker, and it would copy its mistakes.

## Consequences

- An error in the written rules is still an error in both.
- The oracle needs Python 3.12 and uv. Without them `npm run check` says that it skips the comparison.
- A change to the rules has to be made in four places: search, checker, enumerator and oracle. That is the price of their independence.

## Revisit when

CP-SAT leaves cases without a proof that the search needs judged, or the objective gets another tier.

## References

- [CP-SAT solver statuses](https://developers.google.com/optimization/cp/cp_solver)
- [Job shop scheduling](https://developers.google.com/optimization/scheduling/job_shop), for optional intervals and no-overlap constraints
