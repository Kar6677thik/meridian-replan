# ADR 0005: Edits collect in a draft

Status: proposed. 27 December 2026.

## Context

The organizer changes a plan in many small steps: a task five minutes later, another one pinned, a third made optional. The brief asks that nobody mistakes a suggestion for a commitment, and that every accepted edit advances the revision by one. Three questions follow. When does a step become a saved revision? What happens to a step that leaves the plan in conflict with itself for a moment? And what happens to steps that cannot be saved, because another tab was faster?

## Decision

- **One draft.** All edits, on the timeline and in the forms, change one copy of the saved plan in memory. "Save changes" stores it as one revision through `saveEdit`, and "Discard changes" drops it. The saved plan stays on screen beside it, and changed tasks look and read differently.
- **A draft knows its base.** It keeps the id and revision it started from. It ends by itself when the page shows any other version, so an old draft can never be applied to a newer plan.
- **Refuse the senseless, list the rest.** An edit is refused when it makes no sense by itself. Its effect on other tasks is accepted and appears in the next decisions. The plan rules are checked as a whole when the draft is saved.
- **A stale save is final.** The page names the revision that is saved now and offers two ways on: export the draft, or drop it and load the newer plan. It does not merge or try again.

## Alternatives

- **Save every step.** Nothing would ever be unsaved, but moving a task by fifteen minutes with the keyboard would create fifteen revisions, and another tab or a repair could see a plan that nobody meant.
- **A draft per task or per form.** Smaller saves, but two tasks that swap places depend on each other, and the organizer would have to remember which parts are saved.
- **Refuse every edit that breaks a rule.** The plan would always be valid, but swapping two tasks would need a free place for one of them, and updating the current time could be refused although time has passed.
- **Merge drafts from two tabs.** With one organizer the case is rare, and a wrong merge near the deadline costs more than doing a few edits again.
- **Keep the draft in storage.** It would survive a reload, but it would need its own version check and could come back on a plan it no longer fits. The browser asks before the page is left instead.

## Consequences

- A crash of the browser loses the draft, but never the saved plan.
- An exported draft has the revision after its base. Another plan may already have that revision, so importing it asks before it replaces anything.
- Text that a field refuses is not in the draft. The page therefore does not save while such a field is on screen.
- The draft may be invalid between two edits. Everything that reads it, such as the timeline and the next decisions, has to cope with that.

## Revisit when

Several people edit one plan, or organizers lose drafts in practice.
