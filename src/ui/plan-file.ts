import { MAX_SNAPSHOT_CHARS } from "../domain/snapshot.ts";

const PLAN_FILE_NAME = "meridian-plan.json";
/** UTF-8 spends at most three bytes on each UTF-16 unit of the decoded text. */
const MAX_BYTES_PER_CHAR = 3;

/**
 * Reads a chosen file, or returns null when the browser cannot. It stops just
 * past the size limit, so a huge file costs no memory and is still long enough
 * for the decoder to refuse it.
 */
export async function readPlanFile(file: File): Promise<string | null> {
  try {
    return await file.slice(0, (MAX_SNAPSHOT_CHARS + 1) * MAX_BYTES_PER_CHAR).text();
  } catch (error) {
    // The file was moved, deleted or made unreadable after it was chosen.
    if (error instanceof DOMException) return null;
    throw error;
  }
}

/** Offers the text as a download. The URL holds a few KiB and is freed with the page. */
export function downloadPlanFile(text: string, fileName = PLAN_FILE_NAME): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  link.download = fileName;
  link.click();
}
