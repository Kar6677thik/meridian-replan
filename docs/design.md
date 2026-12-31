# Design

The brief is [SPEC.md](SPEC.md). This document turns it into concrete contracts. Only the parts marked **built** exist; everything else is a plan. Numbers are limits or targets, not measurements.

## Requirements

One organizer pastes a hackathon plan, reports a delay, and compares a repair with five extra minutes. A suggestion must never look like a commitment.

| Requirement | Number | State |
|---|---|---|
| Tasks per plan | 12 | built |
| Resources per plan | 8 | built |
| Time from `now` to the deadline | 240 whole minutes | built |
| Imported file size | 262,144 characters | built |
| Pasted text size | 20,000 characters | built |
| Search budget per attempt | 50,000 expansions, configurable | built |
| Input to preview, p95 | 200 ms, a target and never a proof cutoff | not measured |
| Solver working set | 128 MiB target | not measured |
| Remote calls after first load | 0 | built, and checked in every offline test |

### Non-goals

Accounts, shared editing, a hosted solver, time zones, calendar sync, QR deltas and audio. A plan covers one session.

## Data flow

```mermaid
flowchart LR
  paste[Pasted rows] --> parse[parsePaste]
  file[Plan file] --> decode[decodeSnapshot]
  parse --> validate[validatePlan]
  decode --> validate
  validate -->|named diagnostics| ui[React UI]
  validate -->|valid plan| save[Save next revision]
  save --> db[(IndexedDB)]
  db --> ui
  ui -->|requestId, baseRevision, plan, maxExpansions| worker[Web Worker: search]
  worker -->|same ids, status, plan or none| check[Independent check]
  check --> preview[Preview]
  preview -->|accept, if the revision still matches| save
  save -->|encodeSnapshot| file
```

`src/domain` imports nothing outside itself. `src/application` imports only the domain, and `src/storage` and `src/ui` may import both. `src/worker` may import the domain and the application, and `src/offline` only the application. Only `src/ui/main.tsx`, the composition root, may also import a store; it picks the real store, clock and id source. A test checks the imports. The domain and application layers compile without DOM or Node types, storage, worker and UI with DOM types, and tests with both.

## Plan contract, schema version 1 (built)

`src/domain/plan.ts` defines the types and `fixtures/hackathon.plan.json` is a complete example. A file is `{ "format": "meridian-plan", "schemaVersion": 1, "plan": … }`.

| Field | Meaning |
|---|---|
| `id`, `revision` | The plan and its version. Every accepted edit adds one to the revision. |
| `now`, `deadline` | Whole minutes since local midnight at the start of the session's first day. 1440 is the next midnight. |
| `resources[]` | `id`, `name`, and `blocked` intervals. One unit each. |
| `tasks[]` | `id`, `title`, `durationMinutes`, `predecessorIds`, `bundles`, `mandatory`, `value`, `assignment`, `status`. |
| `bundles[]` | Alternatives. A task occupies every resource of its chosen bundle for its whole duration. |
| `assignment` | The last accepted `{ start, bundleId }`, or null when the task is new or left out. A start is a whole minute from 0 to 3119. |

Intervals are half-open, so one task may start on the minute another ends.

### Choices the brief leaves open

The owner has approved these for version 1.

1. **`pinned` is a status.** The statuses are `planned`, `pinned`, `running` and `finished`. The brief asks for pins but lists no field for them.
2. **A pin fixes the place, not the decision to keep the task.** A pinned optional task may still be left out. Running and finished tasks are always kept.
3. **`value` is null exactly when a task is mandatory.** The objective counts optional work only, so a value on a mandatory task would look meaningful and do nothing. The largest value is 1,000,000.
4. **Blocked time binds future work only.** Work that really ran through a blocked interval is a fact and is accepted. A pin on blocked time is refused.
5. **Started tasks must agree with `now`.** A running task whose estimate has run out is refused, because its resource would look free. The organizer marks it finished or extends it.
6. **Unknown fields are refused**, because dropping them would lose data on the next export.
7. **A pin that is legal alone but cannot be met**, such as one ending after the deadline, is not an import error. Five more minutes may make it feasible, so the solver decides.

A dependency whose successor has already started counts as satisfied. [Legal schedules](#legal-schedules-built) lists this and the other rules a repair follows.

## Paste contract (built)

One row per line: `title | minutes | resource | after`. The last column may be missing.

- `after` holds titles separated by `;`, so a title may contain a comma. A title may not contain `;`.
- Titles and resources match regardless of case and extra spaces. Titles must be unique.
- All bad lines are reported together, numbered as pasted. A row that waits for an unreadable line is not blamed for it.
- Text over 20,000 characters is refused as `paste_too_long`, without a line, before anything is read. At the longest JSON escape, that many characters still fit in a plan file, so a pasted plan can always be exported and imported again.
- Pasted tasks are mandatory, have one resource and have no place. Optional values, alternatives and pins are edits.

M1 does not place tasks by itself. The organizer pins them, and unplaced tasks appear in the next-decision list. Automatic placement starts with the greedy seed in M2.

## Storage contract (built)

Storage holds one plan. `src/application/plan-store.ts` defines the port:

| Call | Outcome |
|---|---|
| `load()` | the plan exactly as saved, null when there is none, or `storage_failed` |
| `save(plan, base)` | saved, `stale_revision` with the version that is stored, or `storage_failed` |
| `save(plan, base, undo)` | the same; `undo` keeps, replaces or forgets the plan that an undo goes back to |
| `loadBeforeRepair()` | the plan that the last accepted repair replaced, null when there is none, or `storage_failed` |

The last two belong to `RepairStore`, which extends `PlanStore` and is needed only to apply and undo repairs.

`base` is `{ planId, revision }`, or null when nothing should be stored yet. Comparing the base and writing are one atomic step, so of two saves from the same base only one succeeds. A store shares no objects with its callers and refuses a plan it could not read back. `tests/application/plan-store.contract.ts` lists the cases every store must pass. The list belongs to no test runner, so Node runs it against the in-memory store and Playwright runs the same list against IndexedDB, with two pages of one browser as the two tabs.

### IndexedDB adapter

`src/storage/indexeddb-plan-store.ts` keeps the plan as snapshot text in one record: database `meridian`, version 1, object store `plans`, key `current`. A second record, `before-repair`, holds what the last accepted repair replaced.

- **One transaction per save.** It reads the record, compares its id and revision with the base, and writes. The browser runs overlapping read-write transactions one after another, across tabs too, so two saves cannot both see the old version.
- **Saved means committed.** The outcome is reported when the transaction completes, not when the write request succeeds, because a full disk may only show at the commit. Transactions ask for strict durability.
- **Every storage failure is an outcome.** Denied, full, aborted and blocked storage, and a database from a newer release, return `storage_failed` with the browser's reason. Anything that is not a `DOMException` is a defect and is thrown.
- **An unreadable record is kept.** It gets the same checks as an imported file, and a save never overwrites it, because a newer release may have written it. Only the organizer can discard it, as described under [Storage protection](#storage-protection-built).
- **No connection stays open.** Each call opens and closes its own, so an idle tab cannot block a later release from upgrading the database.

### Use cases

The use cases in `src/application/saved-plan.ts` return named outcomes:

| Use case | What it saves | Refusals, besides `storage_failed` |
|---|---|---|
| `createPlan` | Pasted rows, as revision 0 | `invalid_paste`, `replacement_not_confirmed` |
| `importPlan` | A plan file, with its own revision | `invalid_snapshot`, `replacement_not_confirmed` |
| `saveEdit` | A changed copy, as the next revision | `invalid_plan`, `stale_revision` |
| `exportPlan` | Nothing; it returns the stored plan as text | `nothing_saved` |
| `exportEdit` | Nothing; it returns an unsaved edit as text, under the revision its save would have had | `invalid_plan` |

To replace a saved plan, the caller passes the version the organizer agreed to lose. If the stored plan has changed since, it is refused and the organizer is asked again. A copy of the plan it replaces takes at least the next revision. [ADR 0002](adr/0002-save-against-a-plan-version.md) gives the reasons and the one gap that remains.

## Application shell (built)

`src/ui` shows one screen. Without a saved plan it has a paste box and a file input. With one it shows the [editor](#editing-built), then the saved plan as text with its id, revision and times, an export button and the file input.

- `now` is the wall clock when the rows are saved, and the organizer gives the minutes left until the deadline. The brief leaves this open.
- Every save first goes out without consent. If the store holds a plan, the refusal names it, and a dialog repeats that name before anything is lost. The question is about what is stored, not about what this tab last showed.
- Pasted and imported text only ever becomes text nodes. A file is read up to just past the size limit, whatever its size.
- After a refused paste or a failed save the rows stay in the box.

## Editing (built)

Edits collect in a draft, which is a changed copy of the saved plan that keeps its id and revision. "Save changes" passes it to `saveEdit` and creates exactly one revision, however many edits it holds. "Discard changes" drops it, and after a save refused as stale it also loads the newer plan. [ADR 0005](adr/0005-edits-collect-in-a-draft.md) gives the reasons.

### Edit functions

Each function takes a plan and returns a new one or a refusal with a code and a sentence. They are pure and never change the plan they are given.

| Module in `src/application` | Functions |
|---|---|
| `edit-tasks.ts` | `addTask`, `removeTask`, `renameTask`, `setDuration`, `setOptional`, `setMandatory`, `addDependency`, `removeDependency`, `addBundle`, `renameBundle`, `removeBundle` |
| `edit-places.ts` | `placeTask`, `moveTask`, `switchBundle`, `clearPlace`, `pinTask`, `unpinTask`, `recordRunning`, `recordFinished`, `markNotStarted` |
| `edit-session.ts` | `updateNow`, `setDeadline`, `addResource`, `renameResource`, `removeResource`, `blockTime`, `unblockTime` |

An edit is refused when it makes no sense by itself: a blank title, a dependency loop, a start outside the session, moving a pinned task, or two pins at once on one resource. What an edit means for other tasks is accepted and listed as a decision, because a swap needs a moment of overlap and the current time moves on whether the plan is ready or not. `saveEdit` checks the whole plan again.

- A pinned task does not move until it is unpinned. Running and finished tasks do not move at all. The organizer can record different times or take a mistaken start back.
- A bundle has no name in schema version 1 besides its id, so renaming one changes the id, in the task's assignment too.
- A new or changed name holds at most 200 characters.
- Removing a task removes the dependencies on it, and the message names who waited. A resource in use cannot be removed.

### Next decisions

`nextDecisions` in `src/application/next-decisions.ts` lists what needs the organizer, in this order:

1. what keeps the plan from being saved, from `validatePlan`
2. required tasks without a time, including optional ones that required work waits for
3. places that break a rule, from the independent `checkSchedule`, soonest first: overlaps, wrong order, blocked time, deadline overruns, overdue work and pins whose time has passed
4. optional tasks without a time

A problem that both checks see is listed once. Every entry is a button that moves the focus to its task, or to the current time when no single task is at fault.

### Timeline

There is one row per resource, and a last row for tasks without a time. The axis runs from `now` to the deadline. It grows by up to four hours each way for recorded, overdue or overrunning work. `now`, the deadline, blocked time and any midnight inside the axis are marked and labelled. Work that overlaps is drawn in lanes, so nothing is hidden. A task that needs several resources is drawn in each of their rows but is one button.

The tasks are one tab stop. These keys work while a task has the focus. Every edit is also a button in the panel below, so nothing depends on the keys or on a pointer.

| Key | Effect |
|---|---|
| `↑` `↓`, `Home` `End` | Previous or next task as drawn, first or last task |
| `←` `→` | One minute earlier or later. A task without a time is put at the current time |
| `Shift` + `←` `→` | Five minutes earlier or later, stopping at `now` and at the deadline |
| `B` | Next alternative at the same time |
| `P` | Pin or unpin |
| `Delete`, `Backspace` | Take its time away |
| `Enter` | Go to the task's edit panel |

A live region says what each edit did, or why it was refused. The focus stays on a task that moves to another row.

### Saved and unsaved

- A changed task has a dashed border and no fill, and says "not saved" in its text and in its accessible name. The save bar stays in view and names the revision that is still saved. The saved plan below shows only what is stored.
- A field changes the draft while it is typed in. Refused text stays in the field with the reason. As long as such a field is on screen nothing can be saved, because the plan would hold an older value than the one the organizer sees.
- A task becomes optional once its worth is entered. There is no default worth.
- Time fields hold clock times without a day. They mean the occurrence closest to `now`. For the current time itself, a clock up to four hours behind is a correction, and anything else has moved on.
- Leaving the page with unsaved changes makes the browser ask first. Unsaved changes do not survive a reload.

## Offline copy (built)

The production build contains `sw.js`, a service worker that keeps a copy of the application. [ADR 0004](adr/0004-offline-copy-and-updates.md) gives the reasons.

| Part | Where |
|---|---|
| List of files with hashes, taken from the finished build | `scripts/build/offline-shell.ts` |
| Which request gets which cached file, and cache names | `src/offline/shell-cache.ts` |
| Installing, answering, deleting old caches | `src/offline/service-worker.ts` |
| Registering, and following the state for the screen | `src/offline/service-worker-app.ts` |

- **First visit.** The browser stores every file of the build. The footer says "Ready to work offline" when that is done. No reload is needed.
- **Later visits.** The copy answers, online and offline. Any address below the application gets the page.
- **Update.** A browser finds a new release when a page is opened or reloaded, and stores it next to the old one. The footer then offers "Reload to update". Nothing else switches releases while a tab is open, and the click is refused while a second tab runs the application.
- **Not available.** The footer says so, with the reason. The development server never registers a service worker.

## Storage protection (built)

`watchStore` in `src/application/watched-store.ts` wraps the plan store and watches every load and save. No use case has to report anything.

- **Lasting storage.** After the first save that succeeds, the browser is asked not to evict the data, and the footer shows the answer. The save does not wait for it, because some browsers ask the organizer.
- **A plan that did not reach storage** is offered as a file above the plan, with the reason, until a save succeeds. This covers a full disk, denied or blocked storage, and storage that the browser has emptied.
- **A record that cannot be read** can be downloaded as it is and discarded. The question names the plan as far as the record tells. The store deletes the record only if it is still the same one and still unreadable, in one transaction, so a plan saved by another tab in the meantime is safe.

## Third-party notices (built)

The build lists the packages whose code is in the bundle, workers included, and writes their names, versions and licence texts to `third-party-notices.txt`. The footer links to it, and it is part of the offline copy. The texts are read from the installed packages. The build fails if a bundled package has no licence text or if a module belongs to no known package. The list includes the bundler, because it adds a few lines of its own.

## Worker contract (built)

`src/worker` runs the search in one dedicated Web Worker. `RepairSearch` in `src/application/repair-search.ts` is the port: `search(plan, maxExpansions)`, `resume(continuation, maxExpansions)` and `cancel()`. `src/ui/main.tsx` constructs the client, and the worker itself starts with the first search.

| Message | Fields |
|---|---|
| to the worker: `search` | `requestId`, `baseRevision`, `plan`, `maxExpansions` |
| to the worker: `resume` | `requestId`, `baseRevision`, `pausedRequestId`, `maxExpansions` |
| to the worker: `cancel` | `requestId` |
| from the worker: `answer` | both ids, `status`, `schedule` or null, `objective` or null, `nodesVisited`, `explanation`, `canResume` |
| from the worker: `nothing_to_resume`, `failed` | both ids; `failed` adds a `message` |

- **Both sides check every message.** The plan goes through the same reader as an imported file. A reply needs exactly the known fields, and its claims have to agree: `INFEASIBLE` with a paused search, or `OPTIMAL` without a schedule, is refused as unreadable.
- **One request is current.** The client drops any reply whose request id or revision is not. A new request cancels the one before.
- **The worker keeps paused searches**, at most four and only for the newest plan version. `resume` names one, so neither the plan nor the finished work is sent again. If the worker no longer has it, the client asks for the same total budget from the beginning. The answer is the same, because the search is deterministic.
- **Time is measured around the exchange** with an injected clock and returned as `elapsedMs` next to the result. It decides nothing.
- **A crash, a worker that cannot start, a `failed` reply and an unreadable reply** all give `worker_failed`. That worker is ended, and the next search starts a new one.

### Cancelling

The client forgets the request first and tells the worker second. Whatever arrives afterwards belongs to no current request, so a late reply cannot be delivered even if it was already on its way. The caller gets `cancelled`, without a status or a suggestion.

The worker searches in turns of 250 expansions and lets waiting messages in between them, so it hears the cancel and stops. Splitting a budget does not change the answer, as [Budget and continuation](#budget-and-continuation) shows. The alternative is to end the worker and start another. That stops at once, but it also throws away the paused searches of the other proposals, and the new worker has to load first.

### Objective (built)

Legal schedules are compared in this order, against the last accepted baseline, which is the plan's own `assignment` fields:

1. most optional value kept
2. fewest kept tasks whose bundle or start changed, each counted once
3. smallest sum of absolute start shifts
4. earliest finish: the end of the last kept task, or `now` if that is later
5. the ids of all kept tasks, then all their starts, then all their bundle ids, in id order and compared by code unit

Tasks with no baseline place are ignored in 2 and 3, and omitted tasks are listed. Tier 5 separates any two different schedules, so every plan has at most one best schedule, and the order of tasks in the file does not matter.

One consequence shapes the search. Tiers 2 and 3 reward keeping a start even when an earlier one is free, so trying only the earliest start for each task can miss the optimum. A fixed list of "interesting" starts is also easy to get wrong. A 20-minute task that has to end before a pin at 1035 belongs at 1015, which is not `now`, nor a baseline start, nor the end of anything. [The search](#search-built-as-pure-functions) therefore uses no such list.

## Legal schedules (built)

A candidate schedule lists every task of the plan once, with `{ start, bundleId }` or as left out. It is legal when all of these hold. [ADR 0003](adr/0003-what-makes-a-schedule-legal.md) gives the reasons for the choices the brief leaves open.

1. **Kept tasks.** Mandatory, running and finished tasks are kept. A running or finished task is kept even if it is marked optional.
2. **Dependencies.** A kept task that has not started has all its predecessors kept, and starts when or after each of them ends. By repetition this covers all ancestors.
3. **A started successor waits for nothing.** If a running or finished task has a predecessor, that dependency counts as satisfied. The predecessor may then end later, or be left out if it is optional.
4. **Fixed places.** Running, finished and pinned tasks that are kept sit exactly at their assignment.
5. **No work in the past.** Planned and pinned tasks start at `now` or later. A pin whose start has passed cannot be met: an optional one is left out, and a mandatory one makes the plan infeasible until someone moves it or marks the task as started.
6. **The deadline binds everything that is kept**, facts included. A running task whose estimate ends after the deadline makes the plan infeasible. So does a mandatory pin that ends after it. The estimate may be wrong, but a plan that relies on that must not look legal.
7. **Resources.** The bundle is one of the task's own. No two kept tasks use the same resource in the same minute, and planned or pinned work never uses a resource in a blocked minute.

`checkSchedule` in `src/domain/check-schedule.ts` returns every broken rule with a name. It walks minute by minute and shares only the plan and schedule types with the search.

## Search (built as pure functions)

`repairPlan(plan, maxExpansions)` in `src/domain/search.ts` returns the status, the schedule or null, the objective, `nodesVisited`, an explanation and, unless the answer is proven, a paused search. It has no clock, randomness or I/O. [The worker](#worker-contract-built) runs it in turns.

### How it explores

A branch is a set of schedules. For each task it holds the options that are still open, and it may hold extra orders of the form "this task ends before that one starts". An option is a bundle, a window of starts, and a side of the baseline: `held` (exactly the baseline), `earlier`, `later`, or `free` for a task that has no baseline. A task with no options is left out.

1. Start with one branch that holds every start from `now` to the deadline for every bundle.
2. Take a branch and put every task at its own best place, ignoring the others: the baseline if it is open, otherwise the end of the window nearest to it, or the earliest start for a `free` task.
3. If nothing conflicts, that is the best schedule of the branch. Remember it.
4. Otherwise take the conflict that comes first in time and divide the branch so that no part allows it: into the options of one of the two tasks and leaving it out, into the two orders, or into starts up to a minute and starts after it.
5. Narrow each part, drop it if its bound cannot beat the best schedule so far, and continue with the most promising one.

Tasks that are in no conflict are never branched on. That is what "local repairs first" means here. Wider moves happen when a repair pushes into another task.

A deterministic greedy pass gives the first schedule to beat. It places required work first, then optional tasks by falling value, each on the free place nearest to its baseline. If it gets stuck, the search starts without one, and nothing is concluded from that.

### Why a finished search is a proof

**Every legal schedule is in the first branch.** The options of a task do not overlap, and together they cover every bundle and every whole minute at which the task could legally start. No start is left out for being unlikely.

**Dividing a branch loses nothing.** Each kind of division is complete, and its parts are disjoint: a kept task uses exactly one option or is left out; two tasks on one resource have one order or the other; a whole minute is at most `t` or at least `t + 1`. Each part has fewer options, a decided task, a shorter window or one more ordered pair. All of these are finite, so the search ends.

**Narrowing removes only illegal starts.** Read every window as "if this task is kept".

- *Earliest start.* A kept task has its predecessors kept, so it starts no earlier than the earliest end of each. This is the forward critical path.
- *Latest start.* If a successor is certainly kept, the task is too, and must end by the successor's latest start. This is the backward critical path. A successor that may still be left out limits nothing.
- *Closed times.* Blocked time and started work are fixed. A start whose interval touches one is illegal, so a window's end can jump over it.
- *Certain work.* A certainly kept task with starts from `a` to `b` and duration `d` always occupies the minutes from `b` up to `a + d`, if there are any. They are closed to every other task on a resource that all its options use.
- *Leaving out.* A task with an empty window or an omitted predecessor cannot be kept. If it has to be, the branch holds no legal schedule.

**The bound is never worse than any schedule in the branch.** Compare a schedule from the branch with the placement of step 2, tier by tier.

1. The placement keeps every task that is not already left out. Values are positive, so the schedule keeps less value, or exactly the same tasks.
2. With the same tasks, each contributes at least its own minimum number of changes. If the totals are equal, every task whose baseline is open is on it.
3. Inside one option the shift only grows or only falls with the start, so its minimum is at one end of the window and nowhere else. If the totals are equal, every task with a baseline is at its best place.
4. What is left are `free` tasks, which start no earlier than their window opens. So neither the finish nor any start can be smaller.

If a task has several options and none is `held`, the bound takes the minimum of each tier over them separately, which can only make it more optimistic. Step 3 follows: a placement without conflicts is legal, so it reaches its own bound.

**Overload.** Take a resource and a stretch of time. Tasks that use the resource in all their options and whose windows lie inside the stretch have to fit into its open minutes. If they need `e` minutes more than there are, tasks worth at least the cheapest `e` minutes must go. Allowing part of a task to be cut makes that value smaller or equal, and values are whole numbers, so it can be rounded up. If the optional tasks in the stretch are shorter than `e` together, the branch holds no legal schedule. While something still has to go, tiers 2 to 4 count only tasks that are certainly kept, and the bound claims nothing about tier 5. The same count over the tasks that start at or after some minute gives an earliest finish.

### Budget and continuation

One expansion is one branch taken up in step 2. When `maxExpansions` are used, branches that cannot beat the best schedule are dropped. If none remain, the answer is proven after all. Otherwise the status is `FEASIBLE` or `UNKNOWN`, and `paused` holds the remaining branches and the best schedule as plain data.

`continueRepair(paused, maxExpansions)` goes on from there. The search only stops between expansions, so budgets of 20,000 and 30,000 in a row give the same result and the same `nodesVisited` as one of 50,000. Starting again with a larger budget would also be correct, but would repeat the work.

### Limits

- The bounds see one resource at a time and do not add up changes that a conflict will force later, so a crowded plan with many equal choices can use up the budget.
- When a task has to move earlier and push its successor later, the search steps through the minutes between them one at a time.
- Every start is at most 3119, the last possible `now` plus the longest horizon. `validatePlan` checks this for planned tasks too, so sums of shifts stay small and exact.
- With 50,000 expansions the search ended without a proof in 17 of the 1,000 cases of the [experiment](#checking-the-search-built), all of them drawn plans of 9 to 12 tasks. In 10 of these CP-SAT found something better.

## Checking the search (built)

The brief asks for zero invalid suggestions, zero false proofs and exact agreement with CP-SAT. [ADR 0008](adr/0008-an-oracle-that-proves-one-tier-at-a-time.md) gives the reasons for this design, and [experiments/README.md](../experiments/README.md) the commands.

### The oracle

`oracle/meridian_oracle/solve.py` states the [rules](#legal-schedules-built) and the first four tiers of the [objective](#objective-built) as a CP-SAT model. It shares no code with the TypeScript.

| Rule | In the model |
|---|---|
| Kept tasks | One yes-or-no variable per task, forced to yes for mandatory and started work |
| Dependencies | A kept task that has not started implies that each predecessor is kept, and starts after its end. Started tasks have no such constraint |
| Fixed places, no past, deadline | The range of the start variable. If it is empty, the task cannot be kept |
| Bundles | One variable per alternative; exactly one is chosen if the task is kept |
| Resources | One optional interval per task and bundle, and no overlap per resource |
| Blocked time | A second no-overlap constraint per resource with future work and blocked times only, because facts may lie on blocked time |

The tiers are solved one after another: most value kept, fewest changes, smallest shift, earliest finish. Each proven optimum is a constraint for the next. `OPTIMAL` needs a proof for all four, and `INFEASIBLE` comes only from CP-SAT's own proof. CP-SAT has one worker, a fixed seed and 60 units of deterministic time per tier.

`npm run oracle:check` tests the oracle by itself: worked examples, both fixtures of the brief, and 400 tiny plans over all eight kinds of difficulty against exhaustive enumeration.

### The experiment

- **Cases.** 250 for each stratum: contention, tight deadline, pins and optional work. Of every ten, two are tiny, three have 5 to 8 tasks and five have 9 to 12. Half are drawn at random. The other half are plans that fitted, partly done, with late work recorded by `reportDelay`.
- **Strata are measured.** A case counts for its stratum only if the plan shows that difficulty: 80% of a resource's open time asked for, a place that ends in the last 5% before the deadline or after it, a pin, or a third of the open tasks optional. Other draws are thrown away before any solver sees them, and `cases.jsonl` counts them.
- **The generator was adjusted before the run**, on other seeds, because at first too many plans had no legal schedule at all, which is easy to prove. It has not been changed since.
- **Solvers.** The right shift, the search with 50,000 expansions, and CP-SAT get every case. Enumeration gets every case with at most 2,000,000 combinations of places.
- **Judging.** `experiments/judge.ts` compares the answers. Only a schedule that `checkSchedule` accepts can refute a proof. Its tests plant false proofs, wrong objectives and broken schedules and expect each to be found.
- **Time.** Only the search is timed, in Node, three times over all cases. This is not the brief's time from input to preview.

Raw data, the manifest and a report are in `results/<run-id>/`. `analysis/report.ts` writes the report from the raw files alone, and `npm run check` fails if the two differ.

## Repairs and their use cases (built)

All of these return named outcomes. A proposal is never saved by being shown.

| Use case | What it does | Refusals, besides `storage_failed` and `stale_revision` |
|---|---|---|
| `recordDelay` | Saves a delay as fact, as the next revision | `invalid_report`, `pins_in_the_way`, `invalid_plan` |
| `previewRepairs`, `continuePreview` | Up to two proposals | `cancelled`, `worker_failed`, `defective_suggestion` |
| `compareDeadlines`, `continueComparison` | The deadline D next to D+5 | the same, and `deadline_too_far` |
| `applyRepair` | Saves one proposal as the next revision | `deadline_not_confirmed`, `defective_suggestion`, `invalid_plan` |
| `previewUndo` | Works out what an undo would change, and saves nothing | `nothing_to_undo`, `invalid_plan` |
| `undoRepair` | Takes the last accepted repair back | `nothing_to_undo`, `invalid_plan` |

**Every suggestion is checked** in the application layer before a caller sees it. `checkSchedule` has to accept the schedule, and the objective has to be the one that the schedule really has. Otherwise the outcome is `defective_suggestion` with the violations, and the suggestion itself is withheld. `applyRepair` checks the schedule once more.

### Reporting a delay

A report has the current time, the running tasks that are late and by how many minutes, and the pins the organizer releases. `reportDelay` moves `now` and adds the minutes to the duration of the late tasks. No start and no finished task changes. The report is saved before any repair is searched, so the fact survives whatever is decided next.

- It is refused, with every reason, if time went back or passed the deadline, if a task is not running, or if a running task would be over at the new time without being finished.
- If late work reaches a pinned task on the same resource, both cannot be true. The outcome `pins_in_the_way` names each pin, the running task and the resource. The organizer can repeat the report with those pins in `releasedPinIds`. They then become planned work with the same place as their baseline. No pin is released without that.
- Any other pin can be released in the same way, such as one whose start has passed.

### The second proposal

The first proposal is the best repair. The second is the best repair that meets one condition the first does not. The conditions are tried in this order until one can be met:

1. keep a task that the first leaves out, by falling value
2. leave a task exactly where it was that the first moves, by falling shift

Ties go to the lower id. These are the two things a person would object to: "you cut my task" and "you moved my task". Two repairs that differ by a few minutes in some other task are not offered as a choice.

A condition is searched as a changed copy of the plan, in which the task is mandatory and, in the second case, pinned. The legal schedules of that copy are exactly those of the plan that meet the condition, so its proof is a proof about them. `OPTIMAL` on such a proposal therefore means "the best that keeps this task". The proposal carries the condition, and its summary says so.

- All attempts at a second proposal share one more budget of the same size.
- `second` says how it ended: `found`, `none_exists` (proven), `none_found` (not proven), or `nothing_to_trade` when the first changes nothing.
- If the first search was not finished, a condition can lead to something better than its result. The better one is listed first.
- `continuePreview` resumes the first search. The second is searched again with the total budget, because its condition depends on the first.

Each proposal lists every task whose place changes with its old and new start and bundle, whether it loses a pin, the omitted tasks, the value kept and the status.

### Five more minutes

`compareDeadlines` searches the plan with deadline D and a copy with D+5, with the same budget for each. The comparison is provisional unless both sides are `OPTIMAL` or `INFEASIBLE`.

The later deadline is only a question. The proposal for it has `newDeadline`, and `applyRepair` refuses it with `deadline_not_confirmed` unless the caller passes that same minute as the deadline the organizer agreed to. Accepting it then changes the stored deadline, because the plan would otherwise be saved with work that ends after its own deadline.

### Applying and undoing

`applyRepair` saves in one transaction through the version check. A proposal is bound to the id and revision it was computed from, so after any other save it is refused and nothing is written. The accepted places become the new baseline. A task that is left out loses its place and its pin.

The same transaction keeps the plan that was replaced in a second record, `before-repair`. `undoRepair` takes places, pins, omissions and the deadline from it, and the current time, started work and all other edits from the current plan. An invalid result is refused with diagnostics. A valid one is saved, together with a list of the conflicts that its old places have now. [ADR 0006](adr/0006-undo-goes-back-to-one-stored-plan.md) gives the reasons.

A proposal does not expire by itself. If the organizer thinks about it for some minutes, its first starts may have passed on the wall clock although the stored `now` has not moved. Reporting the time first makes the old proposal stale.

## Repairs on screen (built)

The repair panel sits between the save bar and the timeline. It has four actions: "We are late", "Find a repair", "Compare with five more minutes" and, when there is one, "Undo the last repair…". The next-decision list starts with "Find a repair for N problems below" when a saved plan has a deadline overrun, an overlap, a pin that has passed or another broken rule.

### What each status says

| Status | Words on screen |
|---|---|
| `OPTIMAL` | Proven best |
| `OPTIMAL` under a condition | Proven best that keeps "…", or: that leaves "…" where it was |
| `FEASIBLE` | Best found so far, not proven |
| `INFEASIBLE` | Proven impossible |
| `UNKNOWN` | Ran out of search budget before finding any plan |

The words come from one table in `src/ui/describe-repair.ts`. Only `INFEASIBLE` may say that something is impossible. A comparison says "Provisional." until both sides are proven.

### Drafts and suggestions

Repairs, delays and undo are offered only when nothing is unsaved. An edit ends the search and the suggestion, and taking the edit back does not bring them back. [ADR 0007](adr/0007-repairs-start-from-the-saved-plan.md) gives the reasons.

### Flows

- **We are late.** The form asks for the time and for the running tasks that are late, 15 minutes unless changed. If only one task is running it is ticked already. No tick means that only time has passed. The time is filled in from the clock if it falls inside the session, and from the plan otherwise. Refusals appear at their field. Once the report is saved as a revision, the search starts.
- **Pins in the way.** Nothing is recorded yet. The form names each pin with the running task and the resource, and has one button per pin to release it and go on.
- **Two repairs.** Each card shows the status, the value kept, every move with its old and new place and the reason, and what is left out with its value. The steps searched and the time taken are listed apart from the result. The cards stand side by side, or below each other on a narrow screen.
- **On the timeline.** One proposal at a time is drawn as dotted blocks in lanes of their own, marked "suggested". They are not buttons. The saved blocks stay where they are.
- **While searching.** "Cancel" ends the search and leaves no suggestion, not even the one it went on from. "Search longer" goes on from an unproven answer with as many more steps as "Steps per search" says, 50,000 unless changed.
- **Five more minutes.** Both deadlines stand side by side, with a list of what the later one buys. Its button reads "Apply with deadline 17:40…" and opens a question that names the saved and the new deadline. Only its answer moves the deadline.
- **Undo.** The question lists every place, pin and deadline that changes, what was chosen after the repair and gets lost, and the problems that the earlier places have now. "Keep the plan as it is" has the focus.
- **A search that cannot run.** The panel says that repairs are not available and why. Everything else, recording a delay included, goes on working.

After each step the focus moves to its result, and a live region says what happened.

### Provisional choices

These hold until the owner confirms or changes them.

1. An undo replaces choices made after the repair, such as a new pin or a later deadline, but only after the question has listed exactly what gets lost.
2. An undo does not restore a pin that was released while reporting the delay. The question says so. It names the pins that were released since the page was opened, and otherwise says it in general, because the plan format has no place to remember them.
3. A start recorded by mistake can be taken back after a question. That corrects a record. A repair never moves work that has started.
4. Renaming an alternative changes its id, because version 1 has no other name for it.
5. Unsaved edits are lost on a reload. The browser asks before the page is left.

### Limits

"No second repair was found so far" can be permanent. If the condition cannot be met because of a pin on an optional task, the search may not prove it, and "Search longer" stays on offer although more steps do not help.
## Failure modes

| Failure | Behaviour | State |
|---|---|---|
| Malformed rows | Every line error is reported and no plan is returned | built |
| Corrupt, oversized or newer file | A named refusal and no plan, so there is nothing to overwrite with | built |
| Cycle, unknown reference, overlapping pins | A named diagnostic with a path and task | built |
| Storage full or denied while saving | Keep what was entered on screen, say it is not saved, change nothing, and offer the unsaved plan as a file | built |
| Storage denied while loading | Say so, offer another try, never overwrite | built |
| The saved plan is damaged or from a newer release | Say so, never overwrite; offer to download the record and, after a question that names it, to discard it | built |
| Storage evicted by the browser | An open tab keeps the plan on screen and offers it as a file. A tab opened later starts empty, so an exported file is the only copy | built; the browser is asked not to do it |
| No network, or the server is gone | The stored copy of the application opens and works | built |
| A new release is damaged or half deployed | It is not installed, and the old one goes on working | built |
| No service worker | The application works and says that it is not available offline | built |
| A second tab saves first | The version check refuses the older save and changes nothing. The page says so, keeps the edits on screen, and offers to export them or to load the newer plan. It never tries again by itself | built; recording a delay, applying a repair and undoing one are refused in the same way |
| A pin or a planned start has passed | It stays where it is and is listed as a decision | built |
| A running task outlives its estimate | The draft cannot be saved until the task is extended or recorded as finished; the list says so | built |
| The page is closed with unsaved changes | The browser asks first | built |
| Budget runs out | `FEASIBLE` or `UNKNOWN`, never `INFEASIBLE`, and the search can continue | built |
| Worker crashes or is cancelled | No suggestion; the accepted plan is untouched | built |
| The search returns a bad plan | The independent check rejects it and reports a defect | built |
| Late work reaches a pinned task | The report names the pins in the way and is saved only once the organizer releases them, one button per pin | built |
| An undo would contradict recorded work | Nothing is saved, and the panel says why instead of offering it | built |
| The browser cannot start a worker | The panel says that repairs are not available; planning, recording a delay and saving go on | built |
| An edit is made during a search | The search is cancelled and its answer is dropped | built |

## Capacity

A plan of 12 tasks is a few KiB, so storage is not a constraint. Search is: 12 tasks with 240 possible starts each rules out plain enumeration, which is why every attempt has a budget and a status that says whether it finished.

## Tools

| Package | Use | State |
|---|---|---|
| `react`, `react-dom` 19.3.1 (MIT) | UI; they and their dependency `scheduler` (MIT) are all the packages that ship, plus a few lines that the bundler `rolldown` (MIT) adds | installed |
| `vite` 8.4.6, `@vitejs/plugin-react` 6.4.0 (MIT) | Build and local server | installed |
| `typescript` 7.1.2 (Apache-2.0) | Type checks | installed |
| `@types/node` 22.20.8, `@types/react` 19.3.4, `@types/react-dom` 19.3.0 (MIT) | Types for the tests and the UI | installed |
| `@biomejs/biome` 2.6.12 (MIT or Apache-2.0) | Lint and format | installed |
| `@playwright/test` 1.66.1 (Apache-2.0) | Tests in a real browser | installed |
| `ortools` 9.15.6755 (Apache-2.0), Python 3.12 | Independent oracle, named in the brief; tests and experiments only | installed by `npm run oracle:setup` |
| `ruff` 0.17.8, `mypy` 2.5.0 (MIT) | Lint, format and types of `oracle/` | installed by `npm run oracle:setup` |

Everything these packages bring along is under MIT, Apache-2.0, BSD-3-Clause, ISC or MPL-2.0. The MPL package is `lightningcss`, which Vite uses while building and which does not ship. CI fails when another licence appears in the lockfile.

The Python packages never ship. `oracle/uv.lock` pins them all. The licences of these packages and of what they bring along are Apache-2.0, MIT, BSD-3-Clause, PSF-2.0 and, for `pathspec`, MPL-2.0; NumPy adds the 0BSD, Zlib and CC0 of code it includes. CI does not check these.

Tests outside the browser use Node's own runner and coverage. Biome leaves out Markdown and `fixtures/`, whose files have to match the exporter byte for byte.

Playwright uses the Chromium at `MERIDIAN_CHROMIUM` if that is set, and otherwise the one that `npx playwright install chromium` fetches. Chromium needs a clock that agrees between CPUs. On a virtual machine where it does not, Chromium processes crash and pages fail at random; pinning the run to one CPU, as in `taskset -c 0 npm run check`, avoids that.
