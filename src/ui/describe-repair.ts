import type { DeadlineComparison, RepairPreviews, RepairProposal } from "../application/repair-preview.ts";
import type { FoundRepair } from "../application/repair-search.ts";
import type { Assignment, Plan, Task } from "../domain/plan.ts";
import type { RepairCondition } from "../domain/proposal.ts";
import { describePlace } from "./describe-plan.ts";
import type { RepairWork, StoppedOutcome } from "./repair-work.ts";

const MS_PER_SECOND = 1000;

/** What each status may claim. Running out of budget must never read as impossible. */
const STATUS_LABELS: Readonly<Record<FoundRepair["status"], string>> = {
  OPTIMAL: "Proven best",
  FEASIBLE: "Best found so far, not proven",
  INFEASIBLE: "Proven impossible",
  UNKNOWN: "Ran out of search budget before finding any plan",
};

/** The claim in a few words. A proof under a condition is only a proof about plans that meet it. */
export function describeStatus(
  status: FoundRepair["status"],
  plan: Plan,
  condition: RepairCondition | null = null,
): string {
  const label = STATUS_LABELS[status];
  if (condition === null || status !== "OPTIMAL") return label;
  return `${label} that ${describeCondition(condition, plan)}`;
}

/** What the second repair was asked to do, as in "a repair that …". */
export function describeCondition({ kind, taskId }: RepairCondition, plan: Plan): string {
  const title = titleOf(plan, taskId);
  return kind === "keeps" ? `keeps "${title}"` : `leaves "${title}" where it was`;
}

export interface ChangeWords {
  readonly taskId: string;
  readonly title: string;
  readonly before: string;
  readonly after: string;
  readonly reason: string | null;
}

/** The kept tasks that get another place, with their exact old and new one. */
export function describeChanges({ plan, changes }: RepairProposal): readonly ChangeWords[] {
  return changes
    .filter(({ kind }) => kind !== "left_out")
    .map(({ taskId, title, from, to, reason }) => ({
      taskId,
      title,
      before: placeAt(plan, taskId, from),
      after: placeAt(plan, taskId, to),
      reason,
    }));
}

export interface OmissionWords {
  readonly taskId: string;
  readonly title: string;
  readonly worth: number;
  /** What the task gives up: its place, and its pin if it had one. */
  readonly loses: string | null;
  readonly reason: string;
}

/** Every task that would be left out, whether or not it has a place now. */
export function describeOmissions({ plan, changes, omitted }: RepairProposal): readonly OmissionWords[] {
  return omitted.map(({ taskId, message }) => {
    const change = changes.find((candidate) => candidate.taskId === taskId);
    const place = change === undefined ? null : `Loses its time, ${placeAt(plan, taskId, change.from)}`;
    return {
      taskId,
      title: titleOf(plan, taskId),
      worth: plan.tasks.find(({ id }) => id === taskId)?.value ?? 0,
      loses: place === null ? null : `${place}${change?.losesPin === true ? ", and its pin" : ""}.`,
      reason: message,
    };
  });
}

export function describeValue({ plan, objective }: RepairProposal): string {
  const total = plan.tasks.reduce((sum, { value }) => sum + (value ?? 0), 0);
  return total === 0 ? "no task is optional" : `${objective.keptValue} of ${total}`;
}

/** Why there is only one repair, or nothing when there are two or none. */
export function describeSecond({ proposals, second }: RepairPreviews): string | null {
  if (proposals.length === 0) return null;
  switch (second) {
    case "found":
      return null;
    case "none_exists":
      return "There is no second repair. No legal plan keeps a task that this one leaves out, or leaves a task in place that this one moves. That is proven.";
    case "none_found":
      return "No second repair was found so far. That is not proven, so one may exist.";
    case "nothing_to_trade":
      return "This changes nothing and leaves nothing out, so there is no second repair to offer.";
  }
}

/** One sentence for the live region. */
export function describePreviews({ plan, repair, proposals }: RepairPreviews): string {
  if (proposals.length === 0) return `There is no repair to show. ${describeStatus(repair.status, plan)}.`;
  const words = proposals.map(
    ({ status, condition }, index) => `Repair ${index + 1}: ${describeStatus(status, plan, condition)}.`,
  );
  return `${proposals.length === 1 ? "One repair" : "Two repairs"} found. ${words.join(" ")} Nothing is saved until you apply one.`;
}

/** What the panel says about its work. It goes into a live region, so it has to be enough by itself. */
export function describeWork(work: RepairWork | null): string {
  switch (work?.kind) {
    case undefined:
      return "";
    case "searching":
      return work.question.kind === "repairs"
        ? `Looking for a repair, for up to ${count(work.maxExpansions, "step")}…`
        : `Comparing the two deadlines, for up to ${count(work.maxExpansions, "step")} each…`;
    case "repairs":
      return describePreviews(work.previews);
    case "deadlines":
      return `Compared.${work.comparison.isProvisional ? " The comparison is provisional." : ""} Nothing is saved until you apply one side.`;
    case "stopped":
      return describeStopped(work.outcome);
  }
}

function describeStopped(outcome: StoppedOutcome): string {
  switch (outcome.code) {
    case "cancelled":
      return "The search was cancelled. There is no suggestion.";
    case "worker_failed":
      return `Repairs are not available, because the search could not run. The saved plan is unchanged. ${outcome.message}`;
    case "defective_suggestion":
      return [
        "The search suggested something that breaks the rules of the plan, so it is not shown. The saved plan is unchanged.",
        ...outcome.violations.map(({ message }) => message),
      ].join(" ");
    case "deadline_too_far":
      return ["Five more minutes cannot be compared.", ...outcome.errors.map(({ message }) => message)].join(" ");
  }
}

/** What five more minutes buy, as facts about the two results and never as a promise. */
export function describeGain({ current, extended }: DeadlineComparison): readonly string[] {
  const [now, later] = [current.proposal, extended.proposal];
  if (now === null && later === null) {
    const isProven = current.repair.status === "INFEASIBLE" && extended.repair.status === "INFEASIBLE";
    return [
      isProven
        ? "Five more minutes do not help: no legal plan exists with either deadline."
        : "No plan was found with either deadline so far.",
    ];
  }
  if (later === null) {
    return ["No plan was found with the later deadline so far, although every plan for the earlier one fits it too."];
  }
  if (now === null) {
    return current.repair.status === "INFEASIBLE"
      ? ["A plan that works: none exists without the five minutes, and with them there is one."]
      : ["With the five minutes a plan was found. Without them none was found so far, but one may exist."];
  }
  return compareProposals(now, later);
}

function compareProposals(now: RepairProposal, later: RepairProposal): readonly string[] {
  const words: string[] = [];
  const value = later.objective.keptValue - now.objective.keptValue;
  if (value !== 0) {
    words.push(
      `${Math.abs(value)} ${value > 0 ? "more" : "less"} optional value: ${later.objective.keptValue} instead of ${now.objective.keptValue}.`,
    );
  }
  const onlyIn = (one: RepairProposal, other: RepairProposal): readonly string[] =>
    other.objective.omittedTaskIds
      .filter((id) => !one.objective.omittedTaskIds.includes(id))
      .map((id) => `"${titleOf(one.plan, id)}"`);
  const [gained, lost] = [onlyIn(later, now), onlyIn(now, later)];
  if (gained.length > 0) words.push(`Keeps ${gained.join(", ")}, which the earlier deadline leaves out.`);
  if (lost.length > 0) words.push(`Leaves out ${lost.join(", ")}, which the earlier deadline keeps.`);
  const moves = later.objective.changedCount - now.objective.changedCount;
  if (moves !== 0) {
    words.push(
      `${moves < 0 ? "Avoids" : "Costs"} ${count(Math.abs(moves), "move")}: ${later.objective.changedCount} instead of ${now.objective.changedCount}.`,
    );
  }
  const shift = later.objective.totalShiftMinutes - now.objective.totalShiftMinutes;
  if (shift !== 0) {
    words.push(
      `Moves tasks by ${count(Math.abs(shift), "minute")} ${shift < 0 ? "less" : "more"} in total: ${later.objective.totalShiftMinutes} instead of ${now.objective.totalShiftMinutes}.`,
    );
  }
  return words.length === 0 ? ["Nothing: both deadlines keep the same tasks with the same number of moves."] : words;
}

/** Time for people. It is shown next to a result and never explains one. */
export function describeElapsed(milliseconds: number): string {
  if (milliseconds < 1) return "less than 1 ms";
  const rounded = Math.round(milliseconds);
  return rounded < MS_PER_SECOND ? `${rounded} ms` : `${(milliseconds / MS_PER_SECOND).toFixed(1)} s`;
}

export function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`;
}

function placeAt(plan: Plan, taskId: string, assignment: Assignment | null): string {
  const task = plan.tasks.find(({ id }) => id === taskId);
  if (task === undefined) return "";
  // Moved work has no pin, and a pin that is lost is named separately.
  const placed: Task = { ...task, assignment, status: "planned" };
  return describePlace(placed, plan);
}

function titleOf(plan: Plan, taskId: string): string {
  return plan.tasks.find(({ id }) => id === taskId)?.title ?? taskId;
}
