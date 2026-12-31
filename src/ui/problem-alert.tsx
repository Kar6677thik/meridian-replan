import { type ReactNode, useEffect, useRef } from "react";
import type { Problem } from "./describe-refusal.ts";

export interface ProblemAlertProps {
  readonly problem: Problem;
  /** Buttons that lead out of the problem. */
  readonly children?: ReactNode;
}

/** Says what went wrong and takes the focus, because the button that caused it may be far down the page. */
export function ProblemAlert({ problem, children }: ProblemAlertProps) {
  const alert = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every new problem has to be seen, even in the same words
  useEffect(() => {
    alert.current?.focus();
  }, [problem]);
  return (
    <div role="alert" ref={alert} tabIndex={-1}>
      <p>{problem.summary}</p>
      <ul>
        {problem.details.map((detail, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list is replaced as a whole, and two lines may match
          <li key={index}>{detail}</li>
        ))}
      </ul>
      {children}
    </div>
  );
}
