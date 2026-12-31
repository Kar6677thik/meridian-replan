# ADR 0007: Repairs start from the saved plan

Status: proposed. 28 December 2026.

## Context

The screen shows up to three versions of a plan at once: the saved one, a draft with unsaved edits ([ADR 0005](0005-edits-collect-in-a-draft.md)), and a suggested repair. The brief asks that nobody mistakes a suggestion for a commitment. A search takes a moment, so the organizer can edit while it runs. A proposal can only be applied to the exact revision it was computed from.

So we have to say what happens to a draft when a repair is wanted, and to a repair when an edit is made.

## Decision

- **Delays, repairs and undo need a plan without unsaved edits.** While there are any, the repair panel offers no button and says: save or discard your changes first.
- **An edit ends the search and the suggestion.** The running search is cancelled, and the suggestion leaves the panel and the timeline. Taking the edit back does not bring them back, because by then nobody has looked at the two together. The organizer asks again.
- **A suggestion belongs to one plan object on screen.** Showing any other revision, or another plan, drops it in the same way. Nothing has to remember to clean up.
- **A delay is saved by itself, before the search starts.** It is a fact and stays true if the search fails, is cancelled or finds nothing.
- **A repair refused as stale leaves the screen.** It could only be refused again. The message offers to load the saved plan and to look for a new repair of it in one step.

## Alternatives

- **Search on the draft.** It saves one click. But the repair would be computed from a version that has no revision of its own, and applying it would save the edits and the repair as one step, so an undo could not separate them.
- **Save the draft silently before a search.** Then asking a question would commit something.
- **Keep the suggestion and mark it as outdated.** Three versions of a plan would stay on the timeline, one of them useless. With little time left, that is one too many.
- **Lock the editor while a suggestion is open.** The organizer would have to dismiss a suggestion before recording that a task has finished.

## Consequences

- Trying an edit costs the suggestion. Finding it again takes another search, and the search is deterministic, so the same plan with the same number of steps gives the same answer.
- Dashed blocks (unsaved) and dotted blocks (suggested) are never on the timeline together.
- The number of steps per search is kept while the page is open and starts at the default after a reload.

## Revisit when

Organizers want to try a repair on top of edits they are not sure about, or searches take long enough that repeating one hurts.
