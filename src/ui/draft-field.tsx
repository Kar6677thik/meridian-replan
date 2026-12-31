import { useId, useState } from "react";

export interface DraftFieldProps {
  readonly label: string;
  readonly type: "text" | "number" | "time";
  /** What the draft holds now. */
  readonly value: string;
  /** Applies the text to the draft, or returns why it cannot. The draft then keeps its last good value. */
  readonly commit: (text: string) => string | null;
  /** What is wrong with the field before anything is typed, if anything is. */
  readonly problem?: string | null;
  readonly disabled?: boolean;
  /** Only for a field that something else moves the focus to. */
  readonly id?: string;
}

interface Typed {
  readonly text: string;
  readonly error: string | null;
}

/**
 * An input that changes the draft while the organizer types. Refused text stays
 * on screen, marked and explained, and `aria-invalid` keeps the draft from being
 * saved until it is dealt with.
 */
export function DraftField({ label, type, value, commit, problem = null, disabled = false, id }: DraftFieldProps) {
  const ownId = useId();
  const [typed, setTyped] = useState<Typed | null>(null);
  const inputId = id ?? ownId;
  const errorId = `${ownId}-error`;
  // A field that cannot be used cannot be corrected either, so it only shows the draft.
  const current = disabled ? null : typed;
  const error = current === null ? problem : current.error;

  return (
    <div className="field">
      <label htmlFor={inputId}>{label}</label>
      <input
        id={inputId}
        type={type}
        value={current?.text ?? value}
        disabled={disabled}
        aria-invalid={error !== null}
        aria-describedby={errorId}
        onChange={(event) => {
          const text = event.target.value;
          setTyped({ text, error: commit(text) });
        }}
        onBlur={() => {
          // From here on the draft speaks for itself, so later changes from elsewhere show up.
          if (typed?.error === null) setTyped(null);
        }}
      />
      <FieldError id={errorId} message={error} />
    </div>
  );
}

/** Always on the page, because screen readers only announce changes to a region they already know. */
export function FieldError({ id, message }: { readonly id?: string; readonly message: string | null }) {
  return (
    <p id={id} className="field-error" aria-live="polite">
      {message}
    </p>
  );
}
