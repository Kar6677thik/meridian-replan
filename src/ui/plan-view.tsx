import type { Plan } from "../domain/plan.ts";
import { clockTime, describeTask } from "./describe-plan.ts";

/** The saved plan as plain text. Titles and names are untrusted, so they are only ever text nodes. */
export function PlanView({ plan }: { readonly plan: Plan }) {
  return (
    <section aria-labelledby="plan-heading">
      <h2 id="plan-heading">Saved plan</h2>
      <dl>
        <dt>Plan</dt>
        <dd>{plan.id}</dd>
        <dt>Revision</dt>
        <dd>{plan.revision}</dd>
        <dt>Planned at</dt>
        <dd>{clockTime(plan.now)}</dd>
        <dt>Deadline</dt>
        <dd>{clockTime(plan.deadline)}</dd>
      </dl>
      <h3 id="tasks-heading">Tasks</h3>
      <ol aria-labelledby="tasks-heading">
        {plan.tasks.map((task) => (
          <li key={task.id}>
            <strong>{task.title}</strong>
            <br />
            {describeTask(task, plan).join(", ")}
          </li>
        ))}
      </ol>
    </section>
  );
}
