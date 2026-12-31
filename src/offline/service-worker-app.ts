import { createObservable } from "../application/observable.ts";
import type { OfflineApp, OfflineState } from "../application/offline-app.ts";
import { ACTIVATE_UPDATE, OTHER_TABS_OPEN } from "./update-messages.ts";

export function createUnavailableOfflineApp(reason: string): OfflineApp {
  return { state: createObservable<OfflineState>({ kind: "unavailable", reason }), applyUpdate: () => {} };
}

/**
 * Registers the service worker and follows it. A browser that refuses it is not
 * an error: the application runs from its server, and the state says so.
 */
export function createServiceWorkerApp(
  container: ServiceWorkerContainer,
  scriptUrl: string,
  reload: () => void,
): OfflineApp {
  const state = createObservable<OfflineState>({ kind: "preparing" });
  let registration: ServiceWorkerRegistration | null = null;
  let controlled = container.controller !== null;
  let consented = false;
  /** True once another release answers for this page, whose code is then the old one until it reloads. */
  let outdated = false;

  const refresh = (): void => {
    if (outdated) state.set({ kind: "update_ready", otherTabsOpen: false });
    else if (registration !== null) state.set(stateOf(registration));
  };
  const follow = (worker: ServiceWorker | null): void => worker?.addEventListener("statechange", refresh);

  container.register(scriptUrl).then(
    (registered) => {
      registration = registered;
      for (const worker of [registered.installing, registered.waiting, registered.active]) follow(worker);
      registered.addEventListener("updatefound", () => {
        follow(registered.installing);
        refresh();
      });
      refresh();
    },
    (error: unknown) => state.set({ kind: "unavailable", reason: `The browser refused to store it. ${error}` }),
  );

  container.addEventListener("controllerchange", () => {
    // The first worker claims a page that it did not serve. That changes no files.
    outdated = controlled || consented;
    controlled = true;
    refresh();
    // Without consent the page only offers the reload. The organizer can also cancel it to keep unsaved edits.
    if (consented) reload();
  });

  return {
    state,
    applyUpdate() {
      if (outdated) {
        reload();
        return;
      }
      const waiting = registration?.waiting ?? null;
      if (waiting === null) {
        refresh();
        return;
      }
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = ({ data }) => {
        port1.close();
        if (data !== OTHER_TABS_OPEN) return;
        consented = false;
        state.set({ kind: "update_ready", otherTabsOpen: true });
      };
      consented = true;
      waiting.postMessage(ACTIVATE_UPDATE, [port2]);
    },
  };
}

function stateOf({ installing, waiting, active }: ServiceWorkerRegistration): OfflineState {
  if (active !== null) {
    return waiting === null ? { kind: "ready" } : { kind: "update_ready", otherTabsOpen: false };
  }
  if (installing !== null || waiting !== null) return { kind: "preparing" };
  return { kind: "unavailable", reason: "Its files could not all be stored in this browser." };
}
