import type { Assignment, Plan, Task } from "../src/domain/plan.ts";
import type { Schedule } from "../src/domain/schedule.ts";

// An exhaustive solver for tiny plans. It imports types only: every rule is written
// out again here, so that agreement with the search and the checker means something.

/** The five tiers as one list, each position smaller-is-better, ending in ids, starts and bundles. */
export interface OracleAnswer {
  readonly tiers: readonly [lostValue: number, changed: number, shift: number, finish: number];
  readonly schedule: Schedule;
}

interface Choice {
  readonly place: Assignment | null;
  readonly minutes: ReadonlySet<string>;
}

/** Tries every omission set, bundle and start minute. Null when no legal schedule exists. */
export function enumerateBest(plan: Plan): OracleAnswer | null {
  let best: OracleAnswer | null = null;
  const choices = plan.tasks.map((task) => choicesOf(plan, task).filter((choice) => isLegalAlone(plan, task, choice)));
  const chosen: Choice[] = [];
  const visit = (depth: number): void => {
    if (depth === plan.tasks.length) {
      const answer = measure(plan, chosen);
      if (best === null || isBetter(answer, best)) best = answer;
      return;
    }
    for (const choice of must(choices[depth])) {
      if (!chosen.every((other, i) => isLegalPair(must(plan.tasks[i]), other, must(plan.tasks[depth]), choice)))
        continue;
      chosen.push(choice);
      visit(depth + 1);
      chosen.pop();
    }
  };
  visit(0);
  return best;
}

/** The same rules applied to one complete candidate. */
export function isLegal(plan: Plan, schedule: Schedule): boolean {
  const chosen = plan.tasks.map((task) =>
    toChoice(task, must(schedule.find(({ taskId }) => taskId === task.id)).assignment),
  );
  return plan.tasks.every(
    (task, i) =>
      isLegalAlone(plan, task, must(chosen[i])) &&
      plan.tasks.every((other, j) => j >= i || isLegalPair(other, must(chosen[j]), task, must(chosen[i]))),
  );
}

/** Leaving out, or any bundle at any minute from a little before `now` to a little after the deadline. */
export function placesOf(plan: Plan, task: Task): (Assignment | null)[] {
  const places: (Assignment | null)[] = [null];
  const from = Math.min(plan.now, task.assignment?.start ?? plan.now) - 1;
  for (const { id } of task.bundles) {
    for (let start = from; start <= plan.deadline; start += 1) places.push({ start, bundleId: id });
  }
  return places;
}

function choicesOf(plan: Plan, task: Task): Choice[] {
  return placesOf(plan, task).map((place) => toChoice(task, place));
}

function toChoice(task: Task, place: Assignment | null): Choice {
  const minutes = new Set<string>();
  if (place !== null) {
    for (const id of must(task.bundles.find((bundle) => bundle.id === place.bundleId)).resourceIds) {
      for (let minute = place.start; minute < place.start + task.durationMinutes; minute += 1) {
        minutes.add(`${id}@${minute}`);
      }
    }
  }
  return { place, minutes };
}

const isHistory = (task: Task): boolean => ["running", "finished"].includes(task.status);

function isLegalAlone(plan: Plan, task: Task, { place, minutes }: Choice): boolean {
  if (place === null) return !task.mandatory && !isHistory(task);
  if (place.start + task.durationMinutes > plan.deadline) return false;
  if (task.status !== "planned") {
    if (place.start !== task.assignment?.start || place.bundleId !== task.assignment?.bundleId) return false;
  }
  if (isHistory(task)) return true;
  if (place.start < plan.now) return false;
  for (const { id, blocked } of plan.resources) {
    for (const { start, end } of blocked) {
      for (let minute = Math.max(start, plan.now); minute < Math.min(end, plan.deadline); minute += 1) {
        if (minutes.has(`${id}@${minute}`)) return false;
      }
    }
  }
  return true;
}

function isLegalPair(a: Task, choiceA: Choice, b: Task, choiceB: Choice): boolean {
  if (!respects(a, choiceA, b, choiceB) || !respects(b, choiceB, a, choiceA)) return false;
  for (const minute of choiceA.minutes) if (choiceB.minutes.has(minute)) return false;
  return true;
}

function respects(before: Task, { place: first }: Choice, after: Task, { place: second }: Choice): boolean {
  if (second === null || isHistory(after) || !after.predecessorIds.includes(before.id)) return true;
  return first !== null && first.start + before.durationMinutes <= second.start;
}

function measure(plan: Plan, chosen: readonly Choice[]): OracleAnswer {
  let lostValue = 0;
  let changed = 0;
  let shift = 0;
  let finish = plan.now;
  const schedule = plan.tasks.map((task, i) => {
    const { place } = must(chosen[i]);
    if (place === null) {
      lostValue += must(task.value);
    } else {
      finish = Math.max(finish, place.start + task.durationMinutes);
      const old = task.assignment;
      if (old !== null) {
        if (old.start !== place.start || old.bundleId !== place.bundleId) changed += 1;
        shift += Math.abs(old.start - place.start);
      }
    }
    return { taskId: task.id, assignment: place };
  });
  return { tiers: [lostValue, changed, shift, finish], schedule };
}

function isBetter(a: OracleAnswer, b: OracleAnswer): boolean {
  const keyOf = ({ tiers, schedule }: OracleAnswer): (string | number)[] => {
    const kept = schedule.filter(({ assignment }) => assignment !== null);
    kept.sort((x, y) => (x.taskId < y.taskId ? -1 : 1));
    return [
      ...tiers,
      ...kept.map(({ taskId }) => taskId),
      ...kept.map(({ assignment }) => must(assignment).start),
      ...kept.map(({ assignment }) => must(assignment).bundleId),
    ];
  };
  const keyA = keyOf(a);
  const keyB = keyOf(b);
  // Equal value kept means equally many positions, unless the ids already differ.
  for (let i = 0; i < Math.min(keyA.length, keyB.length); i += 1) {
    if (keyA[i] !== keyB[i]) return must(keyA[i]) < must(keyB[i]);
  }
  return false;
}

export function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("The test expected a value here.");
  return value;
}
