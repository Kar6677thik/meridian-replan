import { type ReactNode, useEffect, useId, useRef } from "react";

export interface ConfirmDialogProps {
  readonly question: string;
  /** What the button that changes nothing says. It comes first, so it has the focus. */
  readonly keep: string;
  readonly confirm: string;
  readonly onKeep: () => void;
  readonly onConfirm: () => void;
  /** What will be lost or changed, by name. */
  readonly children: ReactNode;
}

/** Asks before something that is not easily put back. Escape means keep. */
export function ConfirmDialog({ question, keep, confirm, onKeep, onConfirm, children }: ConfirmDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const prefix = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${prefix}-question`}
      aria-describedby={`${prefix}-consequence`}
      onCancel={onKeep}
    >
      <h2 id={`${prefix}-question`}>{question}</h2>
      <div id={`${prefix}-consequence`}>{children}</div>
      <button type="button" onClick={onKeep}>
        {keep}
      </button>
      <button type="button" onClick={onConfirm}>
        {confirm}
      </button>
    </dialog>
  );
}
