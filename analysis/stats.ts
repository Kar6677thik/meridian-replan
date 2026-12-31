/** The nearest-rank quantile: always one of the measured values, never an interpolation between two. */
export function quantile(values: readonly number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const found = sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)];
  if (found === undefined) throw new Error("There is no quantile of no values.");
  return found;
}

export function countBy<T>(items: readonly T[], keyOf: (item: T) => string): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(keyOf(item), (counts.get(keyOf(item)) ?? 0) + 1);
  return counts;
}

/** A share in percent with one decimal, cut off and not rounded up, so that it never looks better than it is. */
export function percent(part: number, whole: number): string {
  if (whole === 0) return "n/a";
  const PER_MILLE = 1000;
  const cut = Math.floor((part * PER_MILLE) / whole);
  return `${Math.floor(cut / 10)}.${cut % 10}%`;
}

export function table(header: readonly string[], rows: readonly (readonly (string | number)[])[]): string {
  const line = (cells: readonly (string | number)[]): string => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map((_, column) => (column === 0 ? "---" : "---:"))), ...rows.map(line)].join("\n");
}
