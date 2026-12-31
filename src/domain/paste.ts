import {
  isWholeNumberIn,
  MAX_HORIZON_MINUTES,
  MAX_RESOURCES,
  MAX_TASKS,
  type Minute,
  type Plan,
  type Resource,
  type Task,
} from "./plan.ts";
import { type PlanProblem, validatePlan } from "./validate.ts";

/**
 * Far above twelve real rows. Even if every character needed the longest JSON
 * escape, the plan would stay below the size limit of a snapshot, so whatever
 * can be pasted can also be stored, exported and imported.
 */
export const MAX_PASTE_CHARS = 20_000;

const COLUMN_SEPARATOR = "|";
const PREDECESSOR_SEPARATOR = ";";
const MIN_COLUMNS = 3;
const MAX_COLUMNS = 4;

export type PasteProblem =
  | PlanProblem
  | "paste_too_long"
  | "nothing_pasted"
  | "wrong_column_count"
  | "reserved_character"
  | "duplicate_title"
  | "invalid_minutes"
  | "blank_resource";

export interface PasteError {
  readonly code: PasteProblem;
  /** Counted from 1 as pasted, blank lines included; null when no single line is at fault. */
  readonly line: number | null;
  readonly message: string;
}

export interface PasteSession {
  readonly planId: string;
  readonly now: Minute;
  readonly deadline: Minute;
}

export type PasteResult =
  { readonly ok: true; readonly plan: Plan } | { readonly ok: false; readonly errors: readonly PasteError[] };

interface Row {
  readonly line: number;
  readonly title: string;
  readonly minutes: string;
  readonly resource: string;
  readonly after: readonly string[];
}

/**
 * Turns rows of `title | minutes | resource | after` into a first plan, or
 * reports every line that needs fixing. Nothing is placed on the timeline:
 * a pasted row is work to do, not a commitment to a time.
 */
export function parsePaste(text: string, session: PasteSession): PasteResult {
  if (text.length > MAX_PASTE_CHARS) {
    const message = `Pasted text holds at most ${MAX_PASTE_CHARS} characters; this is ${text.length}.`;
    return { ok: false, errors: [{ code: "paste_too_long", line: null, message }] };
  }
  const errors: PasteError[] = [];
  const { rows, unreadTitles } = readRows(text, errors);
  if (rows.length === 0 && errors.length === 0) {
    return { ok: false, errors: [{ code: "nothing_pasted", line: null, message: "There are no rows to read." }] };
  }

  const resources = readResources(rows, errors);
  const rowsByTitle = indexTitles(rows, errors);
  const tasks = rows.map((row, index): Task => {
    if (!/^\d+$/.test(row.minutes) || !isWholeNumberIn(Number(row.minutes), 1, MAX_HORIZON_MINUTES)) {
      errors.push({
        code: "invalid_minutes",
        line: row.line,
        message: `Minutes must be a whole number from 1 to ${MAX_HORIZON_MINUTES}, not "${row.minutes}".`,
      });
    }
    return {
      id: taskId(index),
      title: row.title,
      durationMinutes: Number(row.minutes),
      predecessorIds: readPredecessors(row, rowsByTitle, unreadTitles, errors),
      bundles: [{ id: "b1", resourceIds: [resources.get(matchKey(row.resource))?.id ?? ""] }],
      mandatory: true,
      value: null,
      assignment: null,
      status: "planned",
    };
  });
  if (errors.length > 0) return { ok: false, errors: inLineOrder(errors) };

  const plan: Plan = {
    id: session.planId,
    revision: 0,
    now: session.now,
    deadline: session.deadline,
    resources: [...resources.values()],
    tasks,
  };
  const problems = validatePlan(plan).map(({ code, message, taskId: id }): PasteError => {
    const row = rows[tasks.findIndex((task) => task.id === id)];
    return { code, line: row?.line ?? null, message };
  });
  return problems.length === 0 ? { ok: true, plan } : { ok: false, errors: inLineOrder(problems) };
}

interface ReadRows {
  readonly rows: readonly Row[];
  /** Rows that were refused. Waiting for one is not a second mistake, so it is not reported. */
  readonly unreadTitles: ReadonlySet<string>;
}

/** Keeps every row that has the right shape, so one bad line does not hide errors on the others. */
function readRows(text: string, errors: PasteError[]): ReadRows {
  const rows: Row[] = [];
  const unreadTitles = new Set<string>();
  let count = 0;
  for (const [index, raw] of text.split(/\r\n|\r|\n/).entries()) {
    if (raw.trim() === "") continue;
    const line = index + 1;
    const cells = raw.split(COLUMN_SEPARATOR).map((cell) => cell.trim());
    const [title = "", minutes = "", resource = "", after = ""] = cells;
    count += 1;
    if (count > MAX_TASKS) {
      if (count === MAX_TASKS + 1) {
        errors.push({ code: "too_many_tasks", line, message: `A plan holds at most ${MAX_TASKS} tasks.` });
      }
      unreadTitles.add(matchKey(title));
      continue;
    }
    if (cells.length < MIN_COLUMNS || cells.length > MAX_COLUMNS) {
      errors.push({
        code: "wrong_column_count",
        line,
        message: `Expected "title | minutes | resource | after", but found ${cells.length} column(s).`,
      });
      unreadTitles.add(matchKey(title));
      continue;
    }
    if (title === "") errors.push({ code: "blank_name", line, message: "The title is missing." });
    if (title.includes(PREDECESSOR_SEPARATOR)) {
      errors.push({
        code: "reserved_character",
        line,
        message: `A title cannot contain "${PREDECESSOR_SEPARATOR}", which separates names in the "after" column.`,
      });
    }
    if (resource === "") errors.push({ code: "blank_resource", line, message: "The resource is missing." });
    const names = after === "" ? [] : after.split(PREDECESSOR_SEPARATOR).map((name) => name.trim());
    rows.push({ line, title, minutes, resource, after: names });
  }
  return { rows, unreadTitles };
}

function readResources(rows: readonly Row[], errors: PasteError[]): ReadonlyMap<string, Resource> {
  const resources = new Map<string, Resource>();
  for (const { line, resource } of rows) {
    const key = matchKey(resource);
    if (key === "" || resources.has(key)) continue;
    if (resources.size === MAX_RESOURCES) {
      errors.push({
        code: "too_many_resources",
        line,
        message: `"${resource}" would be one resource too many; a plan holds at most ${MAX_RESOURCES}.`,
      });
      break;
    }
    resources.set(key, { id: `r${resources.size + 1}`, name: resource, blocked: [] });
  }
  return resources;
}

function indexTitles(rows: readonly Row[], errors: PasteError[]): ReadonlyMap<string, number> {
  const indexes = new Map<string, number>();
  rows.forEach(({ line, title }, index) => {
    const key = matchKey(title);
    if (key === "") return;
    const first = rows[indexes.get(key) ?? -1];
    if (first !== undefined) {
      errors.push({
        code: "duplicate_title",
        line,
        message: `"${title}" is already the title of line ${first.line}. Titles must differ so "after" is clear.`,
      });
      return;
    }
    indexes.set(key, index);
  });
  return indexes;
}

function readPredecessors(
  row: Row,
  rowsByTitle: ReadonlyMap<string, number>,
  unreadTitles: ReadonlySet<string>,
  errors: PasteError[],
): readonly string[] {
  const ids: string[] = [];
  for (const name of row.after) {
    const index = rowsByTitle.get(matchKey(name));
    if (index === undefined) {
      if (unreadTitles.has(matchKey(name))) continue;
      errors.push({
        code: "unknown_predecessor",
        line: row.line,
        message: `No row is titled "${name}". Separate several names with "${PREDECESSOR_SEPARATOR}".`,
      });
      continue;
    }
    const id = taskId(index);
    if (ids.includes(id)) {
      errors.push({ code: "duplicate_predecessor", line: row.line, message: `"${name}" is listed more than once.` });
      continue;
    }
    ids.push(id);
  }
  return ids;
}

/** Zero-padded, so that ordering by id is also ordering by row. */
function taskId(index: number): string {
  return `t${String(index + 1).padStart(2, "0")}`;
}

/** People retype names loosely: "Maya" and " maya" must not become two people. */
function matchKey(name: string): string {
  return name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** The sort is stable, so errors on one line keep the order in which they were found. */
function inLineOrder(errors: readonly PasteError[]): readonly PasteError[] {
  return errors.toSorted((a, b) => (a.line ?? 0) - (b.line ?? 0));
}
