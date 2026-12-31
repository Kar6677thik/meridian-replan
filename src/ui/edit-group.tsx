import { type ReactNode, useState } from "react";
import type { EditResult } from "../application/edit-result.ts";
import type { Plan } from "../domain/plan.ts";

export type Edit = (plan: Plan) => EditResult;

/** Applies an edit to the draft without a word, and returns why it was refused, if it was. */
export type Change = (edit: Edit) => string | null;

/** Like `Change`, and tells the organizer what happened. `describe` gets the plan after the edit. */
export type Act = (edit: Edit, describe: (plan: Plan) => string) => string | null;

export interface EditGroupProps {
  readonly legend: string;
  readonly act: Act;
  readonly children: (act: Act) => ReactNode;
}

/** A group of buttons and boxes. The reason for a refusal stays next to them until something works. */
export function EditGroup({ legend, act, children }: EditGroupProps) {
  const [refusal, setRefusal] = useState<string | null>(null);
  const actHere: Act = (edit, describe) => {
    const refused = act(edit, describe);
    setRefusal(refused);
    return refused;
  };
  return (
    <fieldset className="group">
      <legend>{legend}</legend>
      {children(actHere)}
      {refusal !== null && <p className="field-error">{refusal}</p>}
    </fieldset>
  );
}
