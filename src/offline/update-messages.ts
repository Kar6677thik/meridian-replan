// What a page and a waiting service worker say to each other. The two may come
// from different releases, so these words must keep their meaning.

/** The page: the organizer agreed to switch to the waiting release. */
export const ACTIVATE_UPDATE = "activate-update";

/** The worker: it did not switch, because that would change the files under another open tab. */
export const OTHER_TABS_OPEN = "other-tabs-open";
