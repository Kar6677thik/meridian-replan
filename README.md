# Meridian

Rescue the last 90 minutes of a hackathon. Paste the plan, report a delay, and compare a repair with asking for five more minutes, all offline.

**Status: early.** You can paste a plan, place and pin tasks on a timeline with the keyboard or with buttons, record what happened, save in the browser, and export or import the plan as a file. A list says what needs a decision next. When something runs late, you record the delay, compare up to two repairs or five more minutes, apply one, and undo it if it was wrong. After the first visit the built application opens and works without a network.

## Problem

When something runs late near a deadline, one person has to decide what moves and what gets cut. The model is a small [job shop](https://developers.google.com/optimization/scheduling/job_shop) with alternatives, pins and optional work. Meridian aims to propose a repair, and to say plainly whether it is proven best or only the best found so far.

## Architecture

TypeScript, in layers that only import inwards. `src/domain` is pure, `src/application` holds the use cases and the storage port, `src/storage` implements that port with IndexedDB and in memory, `src/worker` runs the repair search in a Web Worker, `src/offline` keeps a copy of the application in the browser, and `src/ui` is a React application whose entry module connects them. [docs/design.md](docs/design.md) has the data flow, contracts and failure modes.

## Quick start

Needs Node 22.18 or later.

```sh
npm run setup                     # install pinned packages and the commit-message hook
npm run dev                       # serve the application on http://127.0.0.1:18200
```

Paste the rows of [fixtures/hackathon.txt](fixtures/hackathon.txt) and save. [fixtures/hackathon.plan.json](fixtures/hackathon.plan.json) shows the file format. The [demo](#demo) starts from a plan that is already under way.

To run every check, the browser tests need a Chromium:

```sh
npx playwright install chromium   # or set MERIDIAN_CHROMIUM to the path of an installed one
npm run check                     # guard, lint, types, tests, coverage per layer, experiment smoke test, build, browser tests
```

On a virtual machine whose clock differs between CPUs, Chromium crashes at random. Pin the whole run to one CPU there, with the installed browser if there is one:

```sh
MERIDIAN_CHROMIUM=/usr/bin/chromium taskset -c 0 npm run check
```

The checks compare the search with CP-SAT on a few dozen plans if the oracle is installed, and say so if they skip that. `npm run oracle:setup` installs it with [uv](https://docs.astral.sh/uv/) and Python 3.12.

The production build works offline after its first visit; the development server does not:

```sh
npm run build && npm run preview  # serve the build on http://127.0.0.1:18201
```

| Make target | Same as | What it does |
|---|---|---|
| `make help` | | Lists the targets |
| `make up` | `npm run dev` | Serves the application on loopback |
| `make check` | `npm run check` | Runs every check |
| `make oracle` | `npm run oracle:check` | Checks the CP-SAT oracle by itself; needs uv, and `npm run oracle:setup` once |
| `make bench` | `npm run bench` | Runs the [experiment](experiments/README.md) with 1,000 cases; needs the oracle and one pinned CPU |

## Demo

This takes about three minutes. A browser test makes the same steps, with the same file and the same numbers, on the production build.

1. Serve the build with `npm run build && npm run preview`, open http://127.0.0.1:18201, and wait until the footer says "Ready to work offline". From here on the network can be off.
2. Import [fixtures/running-late.plan.json](fixtures/running-late.plan.json). It is 16:40, the deadline is 18:15, and "Fix login" is running. "Print badges" and "Team photo" are optional, worth 5 and 4.
3. Press "We are late". Set "It is now" to 16:40, tick "Fix login", leave it at 15 minutes, and press "Record it and look for a repair". The delay is saved as revision 2 before anything is suggested.
4. Compare the two repairs. Both move three required tasks to later times. One gives up "Team photo", the other "Print badges". Dotted blocks on the timeline show the selected one. Nothing is saved yet.
5. Press "Compare with five more minutes". With 18:20 as the deadline both optional tasks fit, so the five minutes buy 4 more value. Both sides are proven.
6. Press "Apply with deadline 18:20…". The page asks before it moves the deadline. Confirm, and revision 3 is saved.
7. Reload the page. Revision 3 is still there. Press "Undo the last repair…", read what changes, and confirm. The earlier places and the deadline of 18:15 come back as revision 4. The delay stays, because it happened.

## Results

1,000 seeded synthetic cases, 250 each for contention, tight deadlines, pins and optional work. Half of them have 9 to 12 tasks. The [report](results/2026-12-29-cases-1000/REPORT.md) has every table, and the raw data and the manifest are next to it.

| Question | Answer |
|---|---|
| Schedules that break a rule, all solvers together | 0 of 1,989 |
| Proofs of the search that a legal schedule refutes | 0 of 983 |
| Cases that both the search and CP-SAT prove | 983 of 1,000; they agree on the objective in all 983 (697 best schedules, 286 proofs that none exists) |
| Tiny cases checked by exhaustive enumeration as well | 199; search and CP-SAT agree with it in all of them |
| Search stopped by its budget of 50,000 steps | 17, all of 9 to 12 tasks. It always had a legal schedule. In 7 it was the best one, in 10 it was not, once at the cost of optional value |
| Moving everything later by hand (right shift), where a schedule exists | none found in 278 of 714 cases, as good as the best in 211, worse in 225 |

Time of the search alone, in Node on one CPU of a shared virtual machine, three runs over all 1,000 cases, median of the runs and their spread:

| p50 | p95 | p99 | largest |
|---:|---:|---:|---:|
| 0.19 ms (0.18 to 0.19) | 269 ms (260 to 274) | 3,527 ms (3,442 to 3,535) | 4,745 ms (4,549 to 4,757) |

This is not the time from input to preview in a browser, which has not been measured. The target for that is 200 ms at p95. With this mix of cases and on this machine the search alone already takes longer.

To repeat it, see [experiments/README.md](experiments/README.md).

## Design decisions

- [ADR 0001: Bounded solver termination](docs/adr/0001-bounded-solver-termination.md)
- [ADR 0002: Save against a plan version](docs/adr/0002-save-against-a-plan-version.md)
- [ADR 0003: What makes a schedule legal](docs/adr/0003-what-makes-a-schedule-legal.md)
- [ADR 0004: Offline copy and updates](docs/adr/0004-offline-copy-and-updates.md)
- [ADR 0005: Edits collect in a draft](docs/adr/0005-edits-collect-in-a-draft.md)
- [ADR 0006: Undo goes back to one stored plan](docs/adr/0006-undo-goes-back-to-one-stored-plan.md)
- [ADR 0007: Repairs start from the saved plan](docs/adr/0007-repairs-start-from-the-saved-plan.md)
- [ADR 0008: An oracle that proves one tier at a time](docs/adr/0008-an-oracle-that-proves-one-tier-at-a-time.md)

## Limitations

- The results come from synthetic plans. A crowded plan of 9 to 12 tasks can use up the search budget and then has no proof.
- One organizer, one session, at most 12 tasks, 8 resources and four hours.
- Whole minutes in local time, with no time zones.
- One saved plan per browser. The page asks the browser to keep it, but the browser may refuse and delete it when space runs low, so export what matters.
- Edits are only kept once they are saved. The browser asks before a page with unsaved edits is left, but a crash loses them.
- Working offline needs a first visit over https or on loopback, and a browser with service workers. The page says when it is not available.

## Roadmap

See [docs/roadmap.md](docs/roadmap.md).
