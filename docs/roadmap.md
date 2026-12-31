# Roadmap

Milestones are cumulative. [SPEC.md](SPEC.md) holds the full acceptance text.

## M0: Foundations

- [x] Engineering rules, attribution guard and commit-message hook
- [x] Brief, design, roadmap and first decision record
- [x] Owner confirms the plan contract ([choices](design.md#choices-the-brief-leaves-open))
- [x] Owner approves the [packages](design.md#tools)
- [x] CI workflow file that runs the same `npm run check` on Linux
- [ ] First green CI run, once the repository is pushed

## M1: Plan in three minutes

- [x] Paste rows with line-level errors
- [x] Plan validation with named diagnostics
- [x] Versioned snapshot text that round-trips and refuses other schemas
- [x] Storage port with a revision check, the use cases that save, import and export through it, and a contract suite, all run against an in-memory store
- [x] IndexedDB adapter that passes the same contract suite in a real browser
- [x] Application shell: paste, save, show the plan as text, and restore the exact revision after an online reload
- [x] Edit values and alternatives, pin, and save
- [x] Keyboard-operable timeline with day boundaries, and a next-decision list
- [x] Import and export in the UI, leaving saved data alone when an import is refused
- [x] Offline reload restores the exact revision, from the production build, with updates that wait for consent ([ADR 0004](adr/0004-offline-copy-and-updates.md))
- [x] Storage protection: ask for lasting storage, offer a plan that was not saved as a file, and discard an unreadable one only after a question
- [x] Licence texts of every bundled package, collected by the build
- [x] `make help`, `up`, `check` and `bench`, with the native commands documented

## M2: Repair

- [x] Settle what a dependency means when its successor started first ([ADR 0003](adr/0003-what-makes-a-schedule-legal.md))
- [x] Independent schedule checker, written before the search
- [x] Critical-path bounds, greedy seed and budgeted branch and bound as pure functions, with continuation and an explanation
- [x] Run the search in the Web Worker, with cancelling and continuation, and check every reply before a caller sees it
- [x] Exhaustive enumeration of seeded tiny plans as an oracle
- [x] CP-SAT oracle that proves each objective tier in turn ([ADR 0008](adr/0008-an-oracle-that-proves-one-tier-at-a-time.md))
- [x] Fixtures: a no-slack plan that forces an unrelated move, and the 60-minute task worth 10 against two 45-minute tasks worth 8 (keeps 16)

## M3: Buy five minutes

- [x] Logic: record a delay as fact, preview up to two repairs with exact changes, and name the pins that late work runs into
- [x] Logic: compare D with D+5 on the same budget, marked provisional unless both are proven
- [x] Logic: apply with a revision check in one transaction; undo keeps elapsed time and recorded work ([ADR 0006](adr/0006-undo-goes-back-to-one-stored-plan.md))
- [x] UI for all of the above: report a delay, compare, apply and undo ([ADR 0007](adr/0007-repairs-start-from-the-saved-plan.md))
- [x] Rehearse offline reload and a stale second tab through the UI, on the production build at desktop and phone size

## 1.0

- [x] The 1,000-case experiment with raw data, unknowns and gaps ([report](../results/2026-12-29-cases-1000/REPORT.md))
- [ ] p95 from input to preview, measured in a browser
- [x] Recovery drill as a browser test: export, clear all site data, import, identical plan and revision
- [ ] Clean setup, demo and acceptance evidence
