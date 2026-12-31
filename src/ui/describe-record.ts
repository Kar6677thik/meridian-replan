import type { UnreadableRecord } from "../application/stored-record.ts";
import { MAX_SNAPSHOT_CHARS, SNAPSHOT_FORMAT } from "../domain/snapshot.ts";

/** Longer names say no more in a question, and a damaged record may hold anything. */
const MAX_NAME_CHARS = 60;

/** Names an unreadable record as well as it can, so that nobody agrees to lose something unnamed. */
export function describeRecord({ text }: UnreadableRecord): string {
  if (text === null) return "a record that is not text";
  const size = `${text.length} characters`;
  const file = text.length > MAX_SNAPSHOT_CHARS ? null : parse(text);
  if (fieldOf(file, "format") !== SNAPSHOT_FORMAT) return `a record of ${size} that is not a Meridian plan`;
  const plan = fieldOf(file, "plan");
  const [id, revision, schema] = [fieldOf(plan, "id"), fieldOf(plan, "revision"), fieldOf(file, "schemaVersion")];
  const words = [typeof id === "string" && id !== "" ? `plan ${shorten(id)}` : "a plan without a name"];
  if (typeof revision === "number") words.push(`revision ${revision}`);
  if (typeof schema === "number") words.push(`in file format ${schema}`);
  return [...words, size].join(", ");
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function fieldOf(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
}

function shorten(name: string): string {
  return name.length > MAX_NAME_CHARS ? `${name.slice(0, MAX_NAME_CHARS)}…` : name;
}
