import { useCallback, useEffect, useState } from "react";
import type { UnreadableRecord, UnreadableRecords } from "../application/stored-record.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { describeRecord } from "./describe-record.ts";
import { downloadPlanFile } from "./plan-file.ts";

const RECORD_FILE_NAME = "meridian-unreadable-plan.txt";

export interface UnreadablePlanProps {
  readonly records: UnreadableRecords;
  /** Called when what is stored may have changed, so that it has to be loaded again. */
  readonly onChanged: () => void;
}

/**
 * The way past a saved plan that cannot be read: download it, or discard it
 * after a question that names it. Shows nothing when storage itself fails,
 * because then nobody knows whether there is anything to discard.
 */
export function UnreadablePlan({ records, onChanged }: UnreadablePlanProps) {
  const [record, setRecord] = useState<UnreadableRecord | null>(null);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const inspect = useCallback(async () => {
    const outcome = await records.inspect();
    setRecord(outcome.ok ? outcome.record : null);
  }, [records]);

  useEffect(() => {
    void inspect();
  }, [inspect]);

  async function discard(agreed: UnreadableRecord): Promise<void> {
    setAsking(false);
    const outcome = await records.discard(agreed);
    if (outcome.ok) return onChanged();
    if (outcome.code === "storage_failed") return setProblem(`Nothing was discarded. ${outcome.message}`);
    setProblem("Nothing was discarded, because the saved plan has changed since. Look at it again.");
    await inspect();
    onChanged();
  }

  if (record === null) return null;
  const { text } = record;
  return (
    <>
      <p>Stored here: {describeRecord(record)}.</p>
      {problem !== null && <p>{problem}</p>}
      {text === null ? (
        <p>It is not text, so it cannot be downloaded.</p>
      ) : (
        <button type="button" onClick={() => downloadPlanFile(text, RECORD_FILE_NAME)}>
          Download what is stored
        </button>
      )}
      <button type="button" onClick={() => setAsking(true)}>
        Discard saved plan…
      </button>
      {asking && (
        <ConfirmDialog
          question="Discard the saved plan?"
          keep="Keep it"
          confirm="Discard it"
          onKeep={() => setAsking(false)}
          onConfirm={() => void discard(record)}
        >
          <p>
            This deletes {describeRecord(record)}. It cannot be undone. Keep it and download it first if you may need
            it.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}
