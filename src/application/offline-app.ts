import type { Observable } from "./observable.ts";

export type OfflineState =
  /** The first copy of the application is still being stored. */
  | { readonly kind: "preparing" }
  /** This release is stored, and the application opens without a network. */
  | { readonly kind: "ready" }
  /** As "ready", and a newer release is stored too. It waits for the organizer. */
  | { readonly kind: "update_ready"; readonly otherTabsOpen: boolean }
  /** The application works, but only while its server can be reached. */
  | { readonly kind: "unavailable"; readonly reason: string };

/** The stored copy of the application itself, as opposed to the plan. */
export interface OfflineApp {
  readonly state: Observable<OfflineState>;
  /**
   * Switches to the waiting release and reloads the page. Call it only when the
   * organizer asks. If other tabs are open it changes nothing but the state.
   */
  readonly applyUpdate: () => void;
}
