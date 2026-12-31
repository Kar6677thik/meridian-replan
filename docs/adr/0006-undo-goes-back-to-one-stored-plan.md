# ADR 0006: Undo goes back to one stored plan

Status: proposed. 27 December 2026.

## Context

An organizer accepts a repair and then sees that it was a mistake. The brief asks for an undo that restores preferences, keeps elapsed time and recorded work, and revalidates. By then a task may have started, the clock has moved on, or the page has been reloaded.

The plan format cannot hold what a repair replaced: version 1 is fixed and refuses unknown fields. A repair also loses information that cannot be derived again. A task that is left out has no place, so its pin goes too.

## Decision

- **The store remembers one plan**, the one that the last accepted repair replaced, as a second record of ordinary snapshot text next to the current plan. It is written in the transaction that saves the repair, so there is never a repair without its undo or an undo without its repair.
- **`RepairStore` extends `PlanStore`** with two things: a third argument of `save` that says whether to keep, replace or forget the remembered plan, and `loadBeforeRepair()`. Edits and views depend on `PlanStore` only.
- **Edits keep it, an undo uses it up, and a save under another plan id forgets it.** There is one level and no redo.
- **Undo merges; it does not go back in time.** Places, pins, omissions and the deadline come from the remembered plan. The current time, running and finished tasks with their recorded times, and every other edit come from the current plan. The result is saved as a new revision through the usual version check.
- **Undo refuses what cannot be true and reports what cannot be carried out.** If the merged plan is invalid, for example because an earlier pin overlaps work that has started since, nothing is saved and the diagnostics are returned. If it is valid but its places clash, it is saved, and the clashes are returned next to it.

The last point is needed because a repair usually answers a plan that no longer worked. Going back to that plan always brings its conflicts back. Refusing them would refuse almost every undo; hiding them would present the old plan as a good one.

## Alternatives

- **Keep the undo in memory.** It is simpler, but a reload or a closed tab loses it, and those are likely in the last 90 minutes.
- **Add a field to the plan.** It would need schema version 2, and every exported file would carry a second plan.
- **Store every revision.** It allows any number of steps back, but needs a limit, a cleanup and a history view that nobody asked for.
- **Store only the changes.** It saves a few KiB and needs a second format with its own checks.
- **Restore the earlier plan as it was.** It would rewind the clock and turn finished work back into planned work, which is false.

## Consequences

- Everything the organizer chose for unstarted tasks after the repair, such as a new pin or a new deadline, is also replaced by the earlier choice. The UI should list what an undo changes.
- An import of an older copy of the same plan keeps the remembered plan, because the id is the same. An undo after it is still checked, but may surprise.
- Two plans are stored instead of one, which is a few KiB more.
- Releasing a pin while reporting a delay is saved with the delay, before the repair, so undoing the repair does not pin the task again.

## Revisit when

Organizers need more than one step back, or shared editing makes "the last repair" ambiguous.
