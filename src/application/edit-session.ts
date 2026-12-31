import type { Interval, Minute, Plan, Resource } from "../domain/plan.ts";
import { acceptUnless, type EditRefused, type EditResult, freeId, readName, refuse } from "./edit-result.ts";

/**
 * Records what time it is. Work that this puts in the past is not an error of
 * the edit: the next decisions say what to do about it.
 */
export function updateNow(plan: Plan, now: Minute): EditResult {
  return acceptUnless({ ...plan, now }, ["invalid_time"]);
}

export function setDeadline(plan: Plan, deadline: Minute): EditResult {
  return acceptUnless({ ...plan, deadline }, ["invalid_time", "deadline_before_now", "horizon_too_long"]);
}

export function addResource(plan: Plan, name: string): EditResult {
  const read = readName(name);
  if (typeof read !== "string") return read;
  const resource: Resource = { id: freeId("r", plan.resources), name: read, blocked: [] };
  return acceptUnless({ ...plan, resources: [...plan.resources, resource] }, ["too_many_resources", "blank_name"]);
}

export function renameResource(plan: Plan, resourceId: string, name: string): EditResult {
  const read = readName(name);
  if (typeof read !== "string") return read;
  const changed = changeResource(plan, resourceId, (resource) => ({ ...resource, name: read }));
  return changed.ok ? acceptUnless(changed.plan, ["blank_name"]) : changed;
}

/** Removes a resource that no task can use. Tasks are not changed silently to make that true. */
export function removeResource(plan: Plan, resourceId: string): EditResult {
  const users = plan.tasks.filter((task) => task.bundles.some(({ resourceIds }) => resourceIds.includes(resourceId)));
  if (users.length > 0) {
    const titles = users.map(({ title }) => `"${title}"`).join(", ");
    return refuse("resource_in_use", `Still an alternative of ${titles}. Remove it there first.`);
  }
  const resources = plan.resources.filter(({ id }) => id !== resourceId);
  return resources.length === plan.resources.length ? unknownResource() : { ok: true, plan: { ...plan, resources } };
}

/** Marks a time at which a resource is not available. */
export function blockTime(plan: Plan, resourceId: string, interval: Interval): EditResult {
  const changed = changeResource(plan, resourceId, (resource) =>
    resource.blocked.some((other) => sameInterval(other, interval))
      ? refuse("already_blocked", `"${resource.name}" is already unavailable at exactly this time.`)
      : { ...resource, blocked: [...resource.blocked, { start: interval.start, end: interval.end }] },
  );
  return changed.ok ? acceptUnless(changed.plan, ["invalid_blocked_interval"]) : changed;
}

export function unblockTime(plan: Plan, resourceId: string, interval: Interval): EditResult {
  return changeResource(plan, resourceId, (resource) => ({
    ...resource,
    blocked: resource.blocked.filter((other) => !sameInterval(other, interval)),
  }));
}

function changeResource(
  plan: Plan,
  resourceId: string,
  change: (resource: Resource) => Resource | EditRefused,
): EditResult {
  const resource = plan.resources.find(({ id }) => id === resourceId);
  if (resource === undefined) return unknownResource();
  const changed = change(resource);
  if ("code" in changed) return changed;
  const resources = plan.resources.map((other) => (other === resource ? changed : other));
  return { ok: true, plan: { ...plan, resources } };
}

function unknownResource(): EditRefused {
  return refuse("unknown_resource", "This resource is no longer in the plan.");
}

function sameInterval(a: Interval, b: Interval): boolean {
  return a.start === b.start && a.end === b.end;
}
