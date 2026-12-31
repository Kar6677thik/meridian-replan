// Prints how fine and how steady the clock is on the CPU this process runs on, as one JSON line.
import { fileURLToPath } from "node:url";

export interface ClockProbe {
  readonly reads: number;
  readonly smallestStepMicroseconds: number;
  readonly medianStepMicroseconds: number;
  readonly largestStepMicroseconds: number;
  readonly backwardSteps: number;
}

const PROBE_MILLISECONDS = 1000;
/** A clock that stands still must not hold the probe for ever. */
const MAX_READS = 50_000_000;
const MICROSECONDS = 1000;
/** Enough for the median, and small beside the memory of the process, which is measured too. */
const KEPT_STEPS = 100_000;

/** Reads the clock as fast as possible for a second. The largest step includes being interrupted by other work. */
export function probeClock(): ClockProbe {
  const steps: number[] = [];
  let smallest = Number.POSITIVE_INFINITY;
  let largest = 0;
  let reads = 0;
  let backwardSteps = 0;
  const start = performance.now();
  let last = start;
  while (last - start < PROBE_MILLISECONDS && reads < MAX_READS) {
    const next = performance.now();
    reads += 1;
    if (next < last) backwardSteps += 1;
    if (next > last) {
      const step = (next - last) * MICROSECONDS;
      smallest = Math.min(smallest, step);
      largest = Math.max(largest, step);
      if (steps.length < KEPT_STEPS) steps.push(step);
    }
    last = next;
  }
  steps.sort((a, b) => a - b);
  const round = (value: number): number => Number(value.toFixed(3));
  return {
    reads,
    smallestStepMicroseconds: round(smallest),
    medianStepMicroseconds: round(steps[Math.floor(steps.length / 2)] ?? 0),
    largestStepMicroseconds: round(largest),
    backwardSteps,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(probeClock()));
