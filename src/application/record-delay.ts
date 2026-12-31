import { type DelayOutcome, type DelayReport, reportDelay } from "../domain/delay.ts";
import type { Plan } from "../domain/plan.ts";
import type { PlanStore } from "./plan-store.ts";
import { type EditOutcome, saveEdit } from "./saved-plan.ts";

export type RecordDelayOutcome = EditOutcome | Exclude<DelayOutcome, { readonly ok: true }>;

/**
 * Saves a delay as the plan's next revision, before any repair is looked for.
 * What happened stays recorded whether or not a repair is accepted later, and
 * every proposal then starts from a stored version.
 */
export async function recordDelay(store: PlanStore, plan: Plan, report: DelayReport): Promise<RecordDelayOutcome> {
  const reported = reportDelay(plan, report);
  return reported.ok ? saveEdit(store, reported.plan) : reported;
}
