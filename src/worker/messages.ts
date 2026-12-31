import type { ImpossibleTask } from "../domain/critical-path.ts";
import type { Explanation, TaskChange, TaskOmission } from "../domain/explain.ts";
import type { Objective, Placement } from "../domain/objective.ts";
import type { Assignment, Plan } from "../domain/plan.ts";
import type { ScheduledTask } from "../domain/schedule.ts";
import { decodeSnapshot, SNAPSHOT_FORMAT, SNAPSHOT_SCHEMA_VERSION } from "../domain/snapshot.ts";

// Both sides treat what they receive as untrusted: a page and its worker can come
// from two releases, and a message that is only half understood must not be used.

interface Ids {
  readonly requestId: string;
  /** The revision of the plan that the search is about. */
  readonly baseRevision: number;
}

export interface SearchMessage extends Ids {
  readonly kind: "search";
  readonly plan: Plan;
  readonly maxExpansions: number;
}

/** Goes on with a paused search that the worker still holds, so the plan is not sent again. */
export interface ResumeMessage extends Ids {
  readonly kind: "resume";
  readonly pausedRequestId: string;
  readonly maxExpansions: number;
}

export interface CancelMessage {
  readonly kind: "cancel";
  readonly requestId: string;
}

export type RequestMessage = SearchMessage | ResumeMessage | CancelMessage;

interface Answer extends Ids {
  readonly kind: "answer";
  readonly nodesVisited: number;
  readonly explanation: Explanation;
  /** Whether the worker holds a paused search under this request id. False exactly when the answer is proven. */
  readonly canResume: boolean;
}

export type AnswerMessage = Answer &
  (
    | {
        readonly status: "OPTIMAL" | "FEASIBLE";
        readonly schedule: readonly ScheduledTask[];
        readonly objective: Objective;
      }
    | { readonly status: "INFEASIBLE" | "UNKNOWN"; readonly schedule: null; readonly objective: null }
  );

/** The worker no longer holds the paused search that it was asked to go on with. */
export interface NothingToResumeMessage extends Ids {
  readonly kind: "nothing_to_resume";
}

/** The search itself broke. It has no answer, which is not the same as `UNKNOWN`. */
export interface FailedMessage extends Ids {
  readonly kind: "failed";
  readonly message: string;
}

export type ReplyMessage = AnswerMessage | NothingToResumeMessage | FailedMessage;

type Guard<T> = (value: unknown) => value is T;
type Guards<T> = { readonly [Name in keyof T]-?: Guard<T[Name]> } & Readonly<Record<string, Guard<unknown>>>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isText: Guard<string> = (value) => typeof value === "string";
const isWhole: Guard<number> = (value): value is number => Number.isSafeInteger(value);
const isCount: Guard<number> = (value): value is number => isWhole(value) && value >= 0;
const isNull: Guard<null> = (value) => value === null;

function isOneOf<const T extends string>(...allowed: readonly T[]): Guard<T> {
  return (value): value is T => allowed.some((candidate) => candidate === value);
}

function isNullOr<T>(guard: Guard<T>): Guard<T | null> {
  return (value): value is T | null => value === null || guard(value);
}

function isListOf<T>(guard: Guard<T>): Guard<readonly T[]> {
  return (value): value is readonly T[] => Array.isArray(value) && value.every((entry) => guard(entry));
}

/** Exactly these fields, no more and no fewer. A field added to the type and not here does not compile. */
function isShape<T>(guards: Guards<T>): Guard<T> {
  const entries = Object.entries<Guard<unknown>>(guards);
  return (value): value is T =>
    isRecord(value) &&
    Object.keys(value).length === entries.length &&
    entries.every(([name, guard]) => Object.hasOwn(value, name) && guard(value[name]));
}

const isAssignment = isShape<Assignment>({ start: isWhole, bundleId: isText });
const isSchedule = isListOf(isShape<ScheduledTask>({ taskId: isText, assignment: isNullOr(isAssignment) }));
const isObjective = isShape<Objective>({
  keptValue: isCount,
  changedCount: isCount,
  totalShiftMinutes: isCount,
  finish: isWhole,
  placements: isListOf(isShape<Placement>({ taskId: isText, start: isWhole, bundleId: isText })),
  omittedTaskIds: isListOf(isText),
});
const isExplanation = isShape<Explanation>({
  summary: isText,
  changed: isListOf(
    isShape<TaskChange>({
      taskId: isText,
      from: isAssignment,
      to: isAssignment,
      reason: isOneOf(
        "start_has_passed",
        "ends_after_deadline",
        "resource_blocked",
        "waits_for_predecessor",
        "successor_needs_it",
        "resource_taken",
        "no_reason_found",
      ),
      otherTaskId: isNullOr(isText),
      message: isText,
    }),
  ),
  omitted: isListOf(
    isShape<TaskOmission>({
      taskId: isText,
      reason: isOneOf("impossible", "predecessor_omitted", "no_room", "no_room_found_yet"),
      otherTaskId: isNullOr(isText),
      message: isText,
    }),
  ),
  blockers: isListOf(
    isShape<ImpossibleTask>({
      taskId: isText,
      reason: isOneOf(
        "ends_after_deadline",
        "chain_too_long",
        "pin_in_the_past",
        "pin_before_predecessor_ends",
        "predecessor_impossible",
      ),
      otherTaskId: isNullOr(isText),
      message: isText,
    }),
  ),
});

const ids = { requestId: isText, baseRevision: isCount };
const answer = { ...ids, kind: isOneOf("answer"), nodesVisited: isCount, explanation: isExplanation };
const planned = { ...answer, schedule: isSchedule, objective: isObjective };
const unplanned = { ...answer, schedule: isNull, objective: isNull };
type Planned<Status> = Exclude<AnswerMessage, { readonly schedule: null }> & { readonly status: Status };
type Unplanned<Status> = Extract<AnswerMessage, { readonly schedule: null }> & { readonly status: Status };

const isProof: Guard<boolean> = (value) => value === false;
const isPause: Guard<boolean> = (value) => value === true;

/** One shape per status, so that no reply can claim a proof and offer to go on, or claim a plan and send none. */
const REPLIES: readonly Guard<ReplyMessage>[] = [
  isShape<Planned<"OPTIMAL">>({ ...planned, status: isOneOf("OPTIMAL"), canResume: isProof }),
  isShape<Planned<"FEASIBLE">>({ ...planned, status: isOneOf("FEASIBLE"), canResume: isPause }),
  isShape<Unplanned<"INFEASIBLE">>({ ...unplanned, status: isOneOf("INFEASIBLE"), canResume: isProof }),
  isShape<Unplanned<"UNKNOWN">>({ ...unplanned, status: isOneOf("UNKNOWN"), canResume: isPause }),
  isShape<NothingToResumeMessage>({ ...ids, kind: isOneOf("nothing_to_resume") }),
  isShape<FailedMessage>({ ...ids, kind: isOneOf("failed"), message: isText }),
];

/** Null when it is not a reply that this release understands completely. */
export function readReply(data: unknown): ReplyMessage | null {
  for (const isReply of REPLIES) if (isReply(data)) return data;
  return null;
}

/** Whose reply this claims to be, read before the rest so that an outdated one is ignored whatever it holds. */
export function readIds(data: unknown): Ids | null {
  if (!isRecord(data)) return null;
  const { requestId, baseRevision } = data;
  return isText(requestId) && isCount(baseRevision) ? { requestId, baseRevision } : null;
}

const isSearch = isShape<Omit<SearchMessage, "plan"> & { readonly plan: unknown }>({
  ...ids,
  kind: isOneOf("search"),
  plan: (value): value is unknown => value !== undefined,
  maxExpansions: isCount,
});
const isResume = isShape<ResumeMessage>({
  ...ids,
  kind: isOneOf("resume"),
  pausedRequestId: isText,
  maxExpansions: isCount,
});
const isCancel = isShape<CancelMessage>({ kind: isOneOf("cancel"), requestId: isText });

/** Null when it is not a request that this release understands completely, a valid plan included. */
export function readRequest(data: unknown): RequestMessage | null {
  if (isCancel(data) || isResume(data)) return data;
  if (!isSearch(data)) return null;
  const plan = readPlan(data.plan);
  return plan === null || plan.revision !== data.baseRevision ? null : { ...data, plan };
}

/** Puts the plan through the same checks as an imported file, which also bounds its size. */
function readPlan(value: unknown): Plan | null {
  let text: string;
  try {
    text = JSON.stringify({ format: SNAPSHOT_FORMAT, schemaVersion: SNAPSHOT_SCHEMA_VERSION, plan: value });
  } catch {
    // A loop or a bigint, neither of which a plan has.
    return null;
  }
  const decoded = decodeSnapshot(text);
  return decoded.ok ? decoded.plan : null;
}
