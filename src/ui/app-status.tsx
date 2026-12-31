import { useSyncExternalStore } from "react";
import type { Observable } from "../application/observable.ts";
import type { OfflineApp, OfflineState } from "../application/offline-app.ts";
import type { Protection, StorageState } from "../application/watched-store.ts";

export interface AppStatusProps {
  readonly offline: OfflineApp;
  readonly storage: Observable<StorageState>;
  /** Null outside the production build, which is what writes the notices. */
  readonly noticesUrl: string | null;
}

const PROTECTION_WORDS: Readonly<Record<Protection, string>> = {
  granted: "The browser agreed to keep the saved plan, even when space runs low.",
  refused: "The browser may delete the saved plan when space runs low. Export it to be safe.",
  unavailable: "This browser cannot promise to keep the saved plan. Export it to be safe.",
};

/** What the organizer should know about the application itself, kept apart from the plan. */
export function AppStatus({ offline, storage, noticesUrl }: AppStatusProps) {
  const offlineState = useSyncExternalStore(offline.state.subscribe, offline.state.current);
  const { protection } = useSyncExternalStore(storage.subscribe, storage.current);
  return (
    <footer className="app-status">
      <p>{describeOffline(offlineState)}</p>
      {offlineState.kind === "update_ready" && (
        <p>
          Update ready. Reloading loses anything you have not saved.{" "}
          <button type="button" onClick={offline.applyUpdate}>
            Reload to update
          </button>
          {offlineState.otherTabsOpen && " Meridian is open in another tab. Close that one first, then try again."}
        </p>
      )}
      {protection !== null && <p>{PROTECTION_WORDS[protection]}</p>}
      <details>
        <summary>About and licences</summary>
        <p>Meridian keeps your plan in this browser and sends it nowhere.</p>
        {noticesUrl !== null && (
          <p>
            It contains <a href={noticesUrl}>third-party software, under these licences</a>.
          </p>
        )}
      </details>
    </footer>
  );
}

function describeOffline(state: OfflineState): string {
  switch (state.kind) {
    case "preparing":
      return "Getting ready to work offline…";
    case "ready":
    case "update_ready":
      return "Ready to work offline.";
    case "unavailable":
      return `Not available offline. ${state.reason}`;
  }
}
