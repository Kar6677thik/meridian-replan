# ADR 0003: What makes a schedule legal

Status: accepted for the dependency of a started task; proposed for the rest. 26 December 2026.

## Context

The search and the independent checker need one definition of a legal schedule. The brief fixes most of it: unit resources, half-open intervals, whole bundles, all ancestors selected, history never moved. It leaves open what happens when recorded facts break a rule. People start work early, estimates run past the deadline, and a pinned start passes without anyone pressing "start".

If the two parts of the code disagree on such a case, a good repair is refused or a bad one is shown. If the definition is too lenient, the organizer sees a plan that cannot happen.

## Decision

[Legal schedules](../design.md#legal-schedules-built) has the full list. These are the choices:

1. **A dependency is satisfied once its successor has started.** The successor is running or finished, so nothing can make it wait. The predecessor may end later, and may be left out if it is optional. Tasks after the successor still wait for the successor.
2. **The deadline also binds facts.** A running task that is expected to end after it makes the plan infeasible, and the explanation names that task.
3. **A pin is future work.** It cannot start before `now`. If its start has passed, an optional task is left out and a mandatory one makes the plan infeasible.
4. **Running and finished tasks are kept even if they are marked optional.** The mark says what the organizer once thought, and the status says what happened.
5. **A schedule lists every task**, so leaving one out is always visible.

## Alternatives

- **Hold a started task to its dependencies.** Every plan in which someone started early would be infeasible, and no repair could fix it.
- **Drop only the timing for a started task, and still require the predecessor.** This would keep optional work only because something that no longer needs it was once meant to wait.
- **Let a running task pass the deadline**, because it cannot be stopped anyway. The result would be called legal although it misses the one limit the organizer set.
- **Let a pin stay in the past.** The timeline would show work at a time when nobody did it, and the resource would look free afterwards.

## Consequences

- Recording a fact can make a plan infeasible. The explanation has to say which fact, and what to change.
- A mandatory pin becomes impossible one minute after its start unless the organizer marks it as started, moves it or removes the pin. The UI should warn before that.
- If running work grows into a pinned task on the same resource, the plan is already refused as `fixed_overlap` before any repair. "15 minutes late" in M3 has to handle that, for example by offering to release the pin.

## Revisit when

Organizers often reach an infeasible plan only because a pinned start passed, or a tool other than the search has to judge schedules.
