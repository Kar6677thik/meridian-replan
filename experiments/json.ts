// Small readers for the experiment's own files and for what the oracle prints. All of it starts as unknown.

export type Fields = Readonly<Record<string, unknown>>;

export function record(value: unknown): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw unreadable("an object", value);
  return Object.fromEntries(Object.entries(value));
}

export function list(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw unreadable("a list", value);
  return value;
}

export function text(value: unknown): string {
  if (typeof value !== "string") throw unreadable("text", value);
  return value;
}

export function number(value: unknown): number {
  if (typeof value !== "number") throw unreadable("a number", value);
  return value;
}

export function oneOf<T extends string>(options: readonly T[], value: unknown): T {
  const found = options.find((option) => option === value);
  if (found === undefined) throw unreadable(`one of ${options.join(", ")}`, value);
  return found;
}

export function orNull<T>(value: unknown, read: (value: unknown) => T): T | null {
  return value === null ? null : read(value);
}

/** One value per line. A last line without its end was cut off, and the file is refused. */
export function readLines<T>(content: string, read: (value: unknown) => T): readonly T[] {
  if (content !== "" && !content.endsWith("\n")) throw new Error("The last line is incomplete.");
  return content
    .split("\n")
    .slice(0, -1)
    .map((line) => read(JSON.parse(line)));
}

export function toLines(values: readonly unknown[]): string {
  return values.map((value) => `${JSON.stringify(value)}\n`).join("");
}

function unreadable(expected: string, value: unknown): Error {
  return new Error(`Expected ${expected}, got ${JSON.stringify(value)}.`);
}
