# ADR 0002: Save against a plan version

Status: accepted. 26 December 2026.

## Context

Two tabs can hold the same plan. The one that saves second must be refused, or it erases the first one's work without anyone noticing. The brief asks for a revision check.

A revision number alone has a gap. Pasted plans start at revision 0 and imported plans bring their own number, so after a replacement a different plan can sit under the number an old tab still holds. That tab's save would pass the check and erase the new plan.

## Decision

- Storage holds one plan. A save names its base, `{ planId, revision }`, or null for "nothing is stored". The store compares the base and writes in one atomic step, and a mismatch is refused with the version that is stored.
- An edit saves as base revision + 1.
- Consent to replace a plan is the version being given up, not a yes or no. If that plan changes while the organizer is deciding, the replacement is refused and they are asked again.
- A replacement keeps its own revision, with one exception. A copy of the plan it replaces takes at least the next revision, so going back to revision 3 from revision 5 saves revision 6.

## Alternatives

- **Compare only the revision.** It is simpler, but has the gap above.
- **A counter kept by the store and raised on every write.** It closes every gap, including the one below, but adds a second number next to the revision that the brief defines.
- **Always keep the imported revision.** Restoring revision 3 and editing it would create a second, different revision 4, which a tab still holding the first one could overwrite.
- **Locks between tabs.** They prevent the conflict instead of detecting it, but a forgotten tab could then block the organizer.

## Consequences

- Each new plan needs an id that has not been used before. The caller supplies it, because the domain and application layers have no randomness.
- Importing into empty storage restores the exact revision. Importing an old copy over the same plan does not.
- One gap remains. If plan A is replaced by B and then an old copy of A is imported over B, A's revisions can repeat, and a tab left open on A since before both steps could overwrite the new A.

## Revisit when

More than one plan can be stored, or the remaining gap turns up in use. The store counter is the likely answer to both.
