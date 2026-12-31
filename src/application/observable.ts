/** A value that a screen can follow. `current` returns the same object until the value changes. */
export interface Observable<Value> {
  readonly current: () => Value;
  /** Calls the listener after every change, until the returned function is called. */
  readonly subscribe: (listener: () => void) => () => void;
}

export interface MutableObservable<Value> extends Observable<Value> {
  readonly set: (value: Value) => void;
}

export function createObservable<Value>(initial: Value): MutableObservable<Value> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    current: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next) {
      value = next;
      for (const listener of [...listeners]) listener();
    },
  };
}
