import {
  type Assignment,
  type Bundle,
  type Interval,
  type Plan,
  type Resource,
  TASK_STATUSES,
  type Task,
  type TaskStatus,
} from "./plan.ts";
import { type PlanProblem, validatePlan } from "./validate.ts";

export const SNAPSHOT_FORMAT = "meridian-plan";
export const SNAPSHOT_SCHEMA_VERSION = 1;
/** Far above any real plan (a few KiB), and small enough to parse without a pause. */
export const MAX_SNAPSHOT_CHARS = 256 * 1024;

export type SnapshotProblem =
  | PlanProblem
  | "too_large"
  | "not_json"
  | "not_a_plan_snapshot"
  | "unsupported_schema"
  | "wrong_type"
  | "missing_field"
  | "unknown_field";

export interface SnapshotError {
  readonly code: SnapshotProblem;
  readonly path: string;
  readonly message: string;
}

export type SnapshotResult =
  { readonly ok: true; readonly plan: Plan } | { readonly ok: false; readonly errors: readonly SnapshotError[] };

/** The same plan always gives the same text, whatever order its fields were built in. */
export function encodeSnapshot(plan: Plan): string {
  const snapshot = {
    format: SNAPSHOT_FORMAT,
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    plan: {
      id: plan.id,
      revision: plan.revision,
      now: plan.now,
      deadline: plan.deadline,
      resources: plan.resources.map(({ id, name, blocked }) => ({
        id,
        name,
        blocked: blocked.map(({ start, end }) => ({ start, end })),
      })),
      tasks: plan.tasks.map((task) => ({
        id: task.id,
        title: task.title,
        durationMinutes: task.durationMinutes,
        predecessorIds: task.predecessorIds,
        bundles: task.bundles.map(({ id, resourceIds }) => ({ id, resourceIds })),
        mandatory: task.mandatory,
        value: task.value,
        assignment:
          task.assignment === null ? null : { start: task.assignment.start, bundleId: task.assignment.bundleId },
        status: task.status,
      })),
    },
  };
  return `${JSON.stringify(snapshot, null, 2)}\n`;
}

/**
 * Reads untrusted text. It returns either a valid plan or the reasons there is
 * none, never a partial plan, so a caller has nothing to overwrite good data with.
 */
export function decodeSnapshot(text: string): SnapshotResult {
  if (text.length > MAX_SNAPSHOT_CHARS) {
    return refuse("too_large", "", `A plan file holds at most ${MAX_SNAPSHOT_CHARS} characters.`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return refuse("not_json", "", "This is not a JSON file.");
  }
  if (!isRecord(json) || json.format !== SNAPSHOT_FORMAT) {
    return refuse("not_a_plan_snapshot", "format", "This file is not an exported plan.");
  }
  // Checked before the body: a newer version may have any shape at all.
  if (json.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) {
    return refuse(
      "unsupported_schema",
      "schemaVersion",
      `This file uses schema version ${JSON.stringify(json.schemaVersion) ?? "(none)"}; only version ${SNAPSHOT_SCHEMA_VERSION} can be read.`,
    );
  }

  const reader = new Reader();
  const plan = readPlan(reader, reader.fields(json, "", ["format", "schemaVersion", "plan"])("plan"));
  if (reader.errors.length > 0) return { ok: false, errors: reader.errors };
  const problems = validatePlan(plan).map(({ code, path, message }) => ({ code, path: `plan.${path}`, message }));
  return problems.length === 0 ? { ok: true, plan } : { ok: false, errors: problems };
}

function refuse(code: SnapshotProblem, path: string, message: string): SnapshotResult {
  return { ok: false, errors: [{ code, path, message }] };
}

interface Field {
  readonly value: unknown;
  readonly path: string;
}

/**
 * Collects every shape error instead of stopping at the first. A wrong field
 * reads as a placeholder; that is safe because any error discards the plan.
 */
class Reader {
  readonly errors: SnapshotError[] = [];

  /** Unknown fields are refused, since dropping them would lose data on the next export. */
  fields(value: unknown, path: string, names: readonly string[]): (name: string) => Field {
    const at = (name: string): string => (path === "" ? name : `${path}.${name}`);
    if (!isRecord(value)) {
      this.wrongType(path, "an object", value);
      return (name) => ({ value: undefined, path: at(name) });
    }
    for (const name of names) {
      if (!Object.hasOwn(value, name)) {
        this.errors.push({ code: "missing_field", path: at(name), message: `The field "${name}" is missing.` });
      }
    }
    for (const name of Object.keys(value)) {
      if (!names.includes(name)) {
        this.errors.push({ code: "unknown_field", path: at(name), message: `The field "${name}" is not known.` });
      }
    }
    return (name) => ({ value: Object.hasOwn(value, name) ? value[name] : undefined, path: at(name) });
  }

  text({ value, path }: Field): string {
    if (typeof value === "string") return value;
    this.wrongType(path, "text", value);
    return "";
  }

  number({ value, path }: Field): number {
    if (typeof value === "number") return value;
    this.wrongType(path, "a number", value);
    return 0;
  }

  boolean({ value, path }: Field): boolean {
    if (typeof value === "boolean") return value;
    this.wrongType(path, "true or false", value);
    return false;
  }

  status({ value, path }: Field): TaskStatus {
    const status = TASK_STATUSES.find((candidate) => candidate === value);
    if (status !== undefined) return status;
    this.wrongType(path, `one of ${TASK_STATUSES.join(", ")}`, value);
    return "planned";
  }

  list<T>({ value, path }: Field, item: (field: Field) => T): readonly T[] {
    if (Array.isArray(value))
      return value.map((entry: unknown, index) => item({ value: entry, path: `${path}[${index}]` }));
    this.wrongType(path, "a list", value);
    return [];
  }

  nullable<T>(field: Field, read: (field: Field) => T): T | null {
    return field.value === null ? null : read(field);
  }

  /** An absent field is already reported as missing, so it is not reported twice. */
  private wrongType(path: string, expected: string, value: unknown): void {
    if (value === undefined) return;
    this.errors.push({ code: "wrong_type", path, message: `Expected ${expected}.` });
  }
}

function readPlan(reader: Reader, { value, path }: Field): Plan {
  const field = reader.fields(value, path, ["id", "revision", "now", "deadline", "resources", "tasks"]);
  return {
    id: reader.text(field("id")),
    revision: reader.number(field("revision")),
    now: reader.number(field("now")),
    deadline: reader.number(field("deadline")),
    resources: reader.list(field("resources"), (item) => readResource(reader, item)),
    tasks: reader.list(field("tasks"), (item) => readTask(reader, item)),
  };
}

function readResource(reader: Reader, { value, path }: Field): Resource {
  const field = reader.fields(value, path, ["id", "name", "blocked"]);
  return {
    id: reader.text(field("id")),
    name: reader.text(field("name")),
    blocked: reader.list(field("blocked"), (item) => readInterval(reader, item)),
  };
}

function readInterval(reader: Reader, { value, path }: Field): Interval {
  const field = reader.fields(value, path, ["start", "end"]);
  return { start: reader.number(field("start")), end: reader.number(field("end")) };
}

function readTask(reader: Reader, { value, path }: Field): Task {
  const field = reader.fields(value, path, [
    "id",
    "title",
    "durationMinutes",
    "predecessorIds",
    "bundles",
    "mandatory",
    "value",
    "assignment",
    "status",
  ]);
  return {
    id: reader.text(field("id")),
    title: reader.text(field("title")),
    durationMinutes: reader.number(field("durationMinutes")),
    predecessorIds: reader.list(field("predecessorIds"), (item) => reader.text(item)),
    bundles: reader.list(field("bundles"), (item) => readBundle(reader, item)),
    mandatory: reader.boolean(field("mandatory")),
    value: reader.nullable(field("value"), (item) => reader.number(item)),
    assignment: reader.nullable(field("assignment"), (item) => readAssignment(reader, item)),
    status: reader.status(field("status")),
  };
}

function readBundle(reader: Reader, { value, path }: Field): Bundle {
  const field = reader.fields(value, path, ["id", "resourceIds"]);
  return {
    id: reader.text(field("id")),
    resourceIds: reader.list(field("resourceIds"), (item) => reader.text(item)),
  };
}

function readAssignment(reader: Reader, { value, path }: Field): Assignment {
  const field = reader.fields(value, path, ["start", "bundleId"]);
  return { start: reader.number(field("start")), bundleId: reader.text(field("bundleId")) };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
