import type { ReactNode } from "react";
import {
  canSearchLonger,
  type DeadlineComparison,
  type DeadlineSide,
  type RepairPreviews,
  type RepairProposal,
} from "../application/repair-preview.ts";
import { clockTime } from "./describe-plan.ts";
import {
  count,
  describeChanges,
  describeElapsed,
  describeGain,
  describeOmissions,
  describeSecond,
  describeStatus,
  describeValue,
} from "./describe-repair.ts";

interface ResultActions {
  /** The proposal that the timeline draws now. */
  readonly shown: RepairProposal | null;
  readonly onShow: (proposal: RepairProposal | null) => void;
  readonly onApply: (proposal: RepairProposal) => void;
  /** Null when more steps could not change anything. */
  readonly searchLonger: ReactNode;
}

/** Up to two repairs side by side. None of them is saved by being shown. */
export function PreviewResults({ previews, ...actions }: ResultActions & { readonly previews: RepairPreviews }) {
  const { budget, elapsedMs, plan, proposals, repair } = previews;
  const second = describeSecond(previews);
  return (
    <>
      <h3>Suggested repairs</h3>
      <div className="cards">
        {proposals.map((proposal, index) => (
          <ProposalCard
            key={JSON.stringify(proposal.condition)}
            name={`Repair ${index + 1}`}
            showLabel={`Show repair ${index + 1} on the timeline`}
            applyLabel={`Apply repair ${index + 1}`}
            proposal={proposal}
            {...actions}
          />
        ))}
        {proposals.length === 0 && (
          <Card name="No repair" status={describeStatus(repair.status, plan)}>
            <p>{repair.explanation.summary}</p>
          </Card>
        )}
      </div>
      {second !== null && <p>{second}</p>}
      <Effort steps={`${repair.nodesVisited} of at most ${budget}, for the best repair`} elapsedMs={elapsedMs} />
      {canSearchLonger(previews) && actions.searchLonger}
    </>
  );
}

/** The saved deadline next to one that is five minutes later, on the same facts and the same budget. */
export function ComparisonResults({
  comparison,
  ...actions
}: ResultActions & { readonly comparison: DeadlineComparison }) {
  const { budget, current, elapsedMs, extended, isProvisional } = comparison;
  return (
    <>
      <h3 id="gain-heading">What five more minutes buy</h3>
      {isProvisional ? (
        <p className="provisional">
          <strong>Provisional.</strong> At least one side is not proven, so this difference may still change.
        </p>
      ) : (
        <p>Both sides are proven.</p>
      )}
      <ul aria-labelledby="gain-heading">
        {describeGain(comparison).map((words) => (
          <li key={words}>{words}</li>
        ))}
      </ul>
      <div className="cards">
        <SideCard side={current} name={`Deadline ${clockTime(current.plan.deadline)}, as saved`} {...actions} />
        <SideCard
          side={extended}
          name={`Deadline ${clockTime(extended.plan.deadline)}, five minutes more`}
          {...actions}
        />
      </div>
      <Effort
        steps={`${current.repair.nodesVisited} and ${extended.repair.nodesVisited}, of at most ${budget} for each deadline`}
        elapsedMs={elapsedMs}
      />
      {isProvisional && actions.searchLonger}
    </>
  );
}

function SideCard({ side, name, ...actions }: ResultActions & { readonly side: DeadlineSide; readonly name: string }) {
  const { plan, proposal, repair } = side;
  if (proposal === null) {
    return (
      <Card name={name} status={describeStatus(repair.status, plan)}>
        <p>{repair.explanation.summary}</p>
      </Card>
    );
  }
  const deadline = clockTime(plan.deadline);
  return (
    <ProposalCard
      name={name}
      showLabel={`Show the plan for ${deadline} on the timeline`}
      // The dots say that a question follows.
      applyLabel={`Apply with deadline ${deadline}${proposal.newDeadline === null ? "" : "…"}`}
      proposal={proposal}
      {...actions}
    />
  );
}

interface ProposalCardProps extends ResultActions {
  readonly name: string;
  readonly showLabel: string;
  readonly applyLabel: string;
  readonly proposal: RepairProposal;
}

function ProposalCard({ name, showLabel, applyLabel, proposal, shown, onShow, onApply }: ProposalCardProps) {
  const { condition, newDeadline, objective, plan, status, summary } = proposal;
  const changes = describeChanges(proposal);
  const omissions = describeOmissions(proposal);
  const placed = proposal.changes.filter(({ kind }) => kind === "placed").length;
  const isShown = shown === proposal;
  return (
    <Card name={name} status={describeStatus(status, plan, condition)}>
      <p>{summary}</p>
      <dl className="facts">
        <dt>Optional value kept</dt>
        <dd>{describeValue(proposal)}</dd>
        <dt>Tasks moved</dt>
        <dd>
          {objective.changedCount === 0
            ? "none"
            : `${objective.changedCount}, by ${count(objective.totalShiftMinutes, "minute")} in total`}
        </dd>
        {placed > 0 && (
          <>
            <dt>Tasks given a time</dt>
            <dd>{placed}</dd>
          </>
        )}
        <dt>Everything ends at</dt>
        <dd>{clockTime(objective.finish)}</dd>
      </dl>
      <h5>Changes</h5>
      {changes.length === 0 ? (
        <p>No task gets another place.</p>
      ) : (
        <ul className="changes">
          {changes.map(({ taskId, title, before, after, reason }) => (
            <li key={taskId}>
              <span className="task-name">{title}</span>
              <span>Now: {before}</span>
              <span>Then: {after}</span>
              {reason !== null && <span className="reason">{reason}</span>}
            </li>
          ))}
        </ul>
      )}
      <h5>Left out</h5>
      {omissions.length === 0 ? (
        <p>Nothing is left out.</p>
      ) : (
        <ul className="changes">
          {omissions.map(({ taskId, title, worth, loses, reason }) => (
            <li key={taskId}>
              <span className="task-name">
                {title}, worth {worth}
              </span>
              {loses !== null && <span>{loses}</span>}
              <span className="reason">{reason}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="buttons">
        <button type="button" aria-pressed={isShown} onClick={() => onShow(isShown ? null : proposal)}>
          {showLabel}
        </button>
        {proposal.changes.length === 0 && newDeadline === null ? (
          <p>There is nothing to apply.</p>
        ) : (
          <button type="button" onClick={() => onApply(proposal)}>
            {applyLabel}
          </button>
        )}
      </div>
    </Card>
  );
}

interface CardProps {
  readonly name: string;
  readonly status: string;
  readonly children: ReactNode;
}

function Card({ name, status, children }: CardProps) {
  return (
    <section className="card" aria-label={name}>
      <h4>{name}</h4>
      <p className="claim">{status}</p>
      {children}
    </section>
  );
}

/** Steps decide what is found, and time does not, so the two are kept apart. */
function Effort({ steps, elapsedMs }: { readonly steps: string; readonly elapsedMs: number }) {
  return (
    <dl className="facts">
      <dt>Steps searched</dt>
      <dd>{steps}</dd>
      <dt>Time taken</dt>
      <dd>{describeElapsed(elapsedMs)}</dd>
    </dl>
  );
}
