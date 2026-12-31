import { type FormEvent, useState } from "react";
import { MAX_HORIZON_MINUTES } from "../domain/plan.ts";

/** The brief is about the last 90 minutes. */
const DEFAULT_MINUTES_LEFT = "90";
const VISIBLE_ROWS = 8;

export interface PasteFormProps {
  /** `minutesLeft` is NaN when the field holds no number; the plan rules then name the problem. */
  readonly onSubmit: (rows: string, minutesLeft: number) => void;
}

/** Keeps what was typed in its own state, so a refused save never costs the organizer their rows. */
export function PasteForm({ onSubmit }: PasteFormProps) {
  const [rows, setRows] = useState("");
  const [minutesLeft, setMinutesLeft] = useState(DEFAULT_MINUTES_LEFT);

  function submit(event: FormEvent): void {
    event.preventDefault();
    onSubmit(rows, minutesLeft.trim() === "" ? Number.NaN : Number(minutesLeft));
  }

  return (
    <form onSubmit={submit}>
      <h2>Paste a plan</h2>
      <p id="rows-help">
        One task per line: <code>title | minutes | resource | after</code>. Separate several names in the last column
        with <code>;</code> or leave it out.
      </p>
      <label htmlFor="rows">Tasks</label>
      <textarea
        id="rows"
        aria-describedby="rows-help"
        rows={VISIBLE_ROWS}
        spellCheck={false}
        value={rows}
        onChange={(event) => setRows(event.target.value)}
      />
      <label htmlFor="minutes-left">Minutes until the deadline</label>
      <input
        id="minutes-left"
        type="number"
        min={1}
        max={MAX_HORIZON_MINUTES}
        required
        value={minutesLeft}
        onChange={(event) => setMinutesLeft(event.target.value)}
      />
      <button type="submit">Save plan</button>
    </form>
  );
}
