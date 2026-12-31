/** Whole minutes since local midnight at the start of the session's first day. */
export type Minute = number;

export const MAX_TASKS = 12;
export const MAX_RESOURCES = 8;
export const MAX_HORIZON_MINUTES = 240;
export const MINUTES_PER_DAY = 1440;
/** A session may cross one midnight, so `now` stays within two days. */
export const MAX_NOW: Minute = 2 * MINUTES_PER_DAY - 1;
/** No session reaches further, so a later start is a mistake. It also keeps every sum of shifts exact. */
export const MAX_START: Minute = MAX_NOW + MAX_HORIZON_MINUTES;
/** Keeps every sum of values exact, and well inside a 64-bit solver's range. */
export const MAX_VALUE = 1_000_000;

/** Half-open: `start` is occupied, `end` is free. */
export interface Interval {
  readonly start: Minute;
  readonly end: Minute;
}

export interface Resource {
  readonly id: string;
  readonly name: string;
  readonly blocked: readonly Interval[];
}

/** One way to staff a task. Every named resource is occupied for the whole task. */
export interface Bundle {
  readonly id: string;
  readonly resourceIds: readonly string[];
}

export interface Assignment {
  readonly start: Minute;
  readonly bundleId: string;
}

export const TASK_STATUSES = ["planned", "pinned", "running", "finished"] as const;
/**
 * `pinned` fixes where a task goes if it is kept; it does not make it mandatory.
 * `running` and `finished` are recorded facts: mandatory, and never moved.
 */
export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface Task {
  readonly id: string;
  readonly title: string;
  /** For a running task, the current estimate of its total; for a finished one, the actual total. */
  readonly durationMinutes: number;
  readonly predecessorIds: readonly string[];
  readonly bundles: readonly Bundle[];
  readonly mandatory: boolean;
  /** What keeping an optional task is worth; null exactly when the task is mandatory. */
  readonly value: number | null;
  /** The last accepted placement; null when new or left out. */
  readonly assignment: Assignment | null;
  readonly status: TaskStatus;
}

export interface Plan {
  readonly id: string;
  readonly revision: number;
  readonly now: Minute;
  readonly deadline: Minute;
  readonly resources: readonly Resource[];
  readonly tasks: readonly Task[];
}

export function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

export function isWholeNumberIn(value: number, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}
