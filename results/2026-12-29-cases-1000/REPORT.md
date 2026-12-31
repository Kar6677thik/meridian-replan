# Experiment `2026-12-29-cases-1000`

`node analysis/report.ts` writes this file from the raw files next to it. Do not edit it by hand.

All 1000 cases were run.

- Cases: 1000, from master seed 20261228. `cases.jsonl` has the seed and the hash of every plan.
- Budgets: 50000 expansions for the search; enumeration for cases with at most 2000000 combinations of places; 60 units of deterministic time and 300 s per tier for CP-SAT, with one worker.
- Code: no commit existed. `manifest.json` names every source file by its hash; the hash over all of them is `06902e51ec20546a95e4b832d122515cba23d9db5c392e7b743008db125906b2`.
- Machine: AMD EPYC, 4 logical CPUs, 7964 MiB; Debian GNU/Linux 13 (trixie), kernel 6.18.60-instabox, x64. A virtual machine shared with other work. Its clock is only fine-grained on CPU 0, as clockByCpu shows, so every step was pinned to it.
- Software: Node 22.23.3, Python 3.12.15, OR-Tools 9.15.6755.

## Requirements

| Requirement | Found | Result |
| --- | ---: | ---: |
| No schedule of any solver breaks a rule (`checkSchedule`) | 0 of 1989 schedules | met |
| No solver reports an objective its schedule does not have | 0 of 1989 schedules | met |
| No proof of the search is refuted by a legal schedule of another solver | 0 of 983 proofs | met |
| Search and CP-SAT agree on all four tiers when both have a proof | 0 of 983 cases differ | met |
| Search and enumeration agree on all four tiers when both have a proof | 0 of 199 cases differ | met |
| There, they also pick the same schedule among equals (tier 5) | 0 of 199 cases differ | met |
| CP-SAT and enumeration agree on all four tiers when both have a proof | 0 of 199 cases differ | met |
| No proof of CP-SAT is refuted by a legal schedule of another solver | 0 of 1000 proofs, partial ones included | met |

CP-SAT does not model tier 5, the tie-break by ids, starts and bundles. Only enumeration checks it.

## Cases

| Stratum | Cases | tiny | medium | full | drawn | delayed | also shown by others |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| contention | 250 | 50 | 75 | 125 | 125 | 125 | 252 |
| tight deadline | 250 | 50 | 75 | 125 | 125 | 125 | 302 |
| pins | 250 | 50 | 75 | 125 | 125 | 125 | 308 |
| optional work | 250 | 50 | 75 | 125 | 125 | 125 | 596 |

Tiny plans have 2 to 4 tasks, medium ones 5 to 8 and full ones 9 to 12. In a drawn case the old places are random. A delayed case is a plan that fitted, after `reportDelay` recorded late work. A case always shows the difficulty of its stratum, measured from the plan, and may show others.

Other features: blocked time in 352, dependencies in 879, started work in 675, alternatives in 522.

The generator threw away 3012 draws that were not a valid case of their stratum, at most 38 for one case. This happened before any solver ran and looked only at the plan.

## Proofs and unknowns

| Solver | Cases | OPTIMAL | INFEASIBLE | FEASIBLE | UNKNOWN | proven |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Right shift | 1000 | 0 | 0 | 436 | 564 | 0.0% |
| Enumeration | 199 | 125 | 74 | 0 | 0 | 100.0% |
| Bounded search | 1000 | 697 | 286 | 17 | 0 | 98.3% |
| CP-SAT | 1000 | 714 | 286 | 0 | 0 | 100.0% |

`FEASIBLE` is a legal schedule without a proof. `UNKNOWN` is no schedule and no proof. The right shift never claims a proof.

The search ended without a proof in 17 of 1000 cases (1.7%). ADR 0001 is to be revisited above 10%, so that condition is not met.

CP-SAT finished its proof in every case.

Where both have a proof, and where only one has:

| Group | Cases | both | share | only CP-SAT | only search | neither |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| all | 1000 | 983 | 98.3% | 17 | 0 | 0 |
| contention | 250 | 241 | 96.4% | 9 | 0 | 0 |
| tight deadline | 250 | 247 | 98.8% | 3 | 0 | 0 |
| pins | 250 | 250 | 100.0% | 0 | 0 | 0 |
| optional work | 250 | 245 | 98.0% | 5 | 0 | 0 |
| tiny | 200 | 200 | 100.0% | 0 | 0 | 0 |
| medium | 300 | 300 | 100.0% | 0 | 0 | 0 |
| full | 500 | 483 | 96.6% | 17 | 0 | 0 |
| drawn | 500 | 483 | 96.6% | 17 | 0 | 0 |
| delayed | 500 | 500 | 100.0% | 0 | 0 | 0 |

## Gaps to the proven best

A best schedule is proven for 714 cases, by CP-SAT, the search or enumeration. For 286 more it is proven that none exists. The other 0 have no known best and are not in this table.

| Solver | Cases | no schedule | as good as the best | worse in kept value | worse in changed tasks | worse in shift in minutes | worse in finish |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Right shift | 714 | 278 | 211 | 139 (6 / 23 / 35) | 57 (1 / 6 / 6) | 21 (8 / 30 / 46) | 8 (5 / 24 / 24) |
| Search, all | 714 | 0 | 704 | 1 (1 / 1 / 1) | 4 (1 / 1 / 1) | 5 (105 / 135 / 135) | 0 |
| Search, only without its own proof | 17 | 0 | 7 | 1 (1 / 1 / 1) | 4 (1 / 1 / 1) | 5 (105 / 135 / 135) | 0 |

Each case counts once, in the first tier where it falls short. The brackets hold the median, the 95th percentile and the largest shortfall in that tier.

The search fell short in: c0077, c0141, c0229, c0478, c0668, c0701, c0753, c0784, c0826, c0872.

## Search time

Time of one `repairPlan` call in Node, pinned to one CPU (0), in milliseconds. Every repetition ran all 1000 cases in the same order, in processes of its own that first solved 60 other cases. **This is not the time from input to preview in a browser**, for which the brief sets a target of 200 ms. That time was not measured.

| Cases | Samples per repetition | Quantile | run 1 | run 2 | run 3 | median | spread |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| all | 1000 | p50 | 0.19 | 0.18 | 0.19 | 0.19 | 0.18 to 0.19 |
| all | 1000 | p95 | 274 | 269 | 260 | 269 | 260 to 274 |
| all | 1000 | p99 | 3535 | 3442 | 3527 | 3527 | 3442 to 3535 |
| all | 1000 | largest | 4745 | 4549 | 4757 | 4745 | 4549 to 4757 |
| with a proof | 983 | p50 | 0.19 | 0.18 | 0.19 | 0.19 | 0.18 to 0.19 |
| with a proof | 983 | p95 | 95 | 94 | 94 | 94 | 94 to 95 |
| with a proof | 983 | p99 | 1641 | 1618 | 1627 | 1627 | 1618 to 1641 |
| with a proof | 983 | largest | 3326 | 3247 | 3298 | 3298 | 3247 to 3326 |
| budget used up | 17 | p50 | 3841 | 3658 | 3896 | 3841 | 3658 to 3896 |
| budget used up | 17 | p95 | 4745 | 4549 | 4757 | 4745 | 4549 to 4757 |
| budget used up | 17 | p99 | 4745 | 4549 | 4757 | 4745 | 4549 to 4757 |
| budget used up | 17 | largest | 4745 | 4549 | 4757 | 4745 | 4549 to 4757 |

Calls longer than 200 ms: 56, 56, 56 of 1000 per repetition. At the 95th percentile the search alone already takes longer than the target allows for the whole way from input to preview, on this machine and with this mix of cases.

Every timed call gave the same status and the same number of expansions as the recorded solution.

The clock was read as fast as possible for a second before each of the 3 timed processes. Its smallest step was 0.04 to 0.04 µs, its median step 0.05 to 0.05 µs, its largest 1788.841 to 2025.321 µs (this includes being interrupted by other work), and it went backwards 0 to 0 times.

The same probe on every CPU, taken once when the run started (steps in µs):

| CPU | smallest step | median step | largest step | steps backwards |
| --- | ---: | ---: | ---: | ---: |
| 0 | 0.04 | 0.05 | 3267.662 | 0 |
| 1 | 3999.999 | 4000 | 315999.995 | 0 |
| 2 | 4000 | 20000 | 99999.998 | 0 |
| 3 | 4000 | 19999.999 | 79999.999 | 0 |

Peak resident memory of these processes, Node itself included: 176 to 185 MiB. The 128 MiB target is about the solver in a browser worker, which was not measured.

## Exclusions and errors

- Enumeration did not run on 801 cases, because they have more than 2000000 combinations of places. The smallest of them has 2395425.
- Right shift: ran on every case.
- Bounded search: ran on every case.
- CP-SAT: ran on every case.
- No command failed.

## Limitations

- The cases are synthetic. How often real plans look like them is not known.
- One machine and one CPU. Other work on it can lengthen any time above.
- The start of a delayed case fits because a simple first-fit rule built it; real accepted plans may be packed differently.
- CP-SAT and the search were given different budgets, so their unknowns must not be compared as speed.
- An agreement between the search and CP-SAT covers the rules as docs/design.md states them. If a rule there is wrong, both are.
