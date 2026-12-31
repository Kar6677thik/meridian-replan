import {
  type LoadOutcome,
  type PlanVersion,
  type StorageFailure,
  type StoreOutcome,
  type UndoEffect,
  versionOf,
} from "../application/plan-store.ts";
import type { DiscardOutcome, UnreadableRecord } from "../application/stored-record.ts";
import type { Plan } from "../domain/plan.ts";
import { decodeSnapshot, encodeSnapshot } from "../domain/snapshot.ts";

/** Reads what a store holds. Stored text gets the same checks as an imported file, since either can be damaged. */
export function readStored(text: string | null): LoadOutcome {
  if (text === null) return { ok: true, plan: null };
  const decoded = decodeSnapshot(text);
  if (decoded.ok) return decoded;
  const reasons = decoded.errors.map(({ message }) => message).join(" ");
  return storageFailed(`The stored plan cannot be read. ${reasons}`);
}

/** The text to store for a plan, or a refusal if it could not be read back later. */
export function writeStored(plan: Plan): { readonly ok: true; readonly text: string } | StorageFailure {
  const text = encodeSnapshot(plan);
  const readBack = decodeSnapshot(text);
  if (readBack.ok) return { ok: true, text };
  const reasons = readBack.errors.map(({ message }) => message).join(" ");
  return storageFailed(`The plan could not be read back, so it was not stored. ${reasons}`);
}

/**
 * Whether the stored text is the version that a save started from. The caller
 * must read, compare and write in one atomic step. Text that cannot be read
 * never matches: a newer release may have written it, so it is not overwritten.
 */
export function compareBase(storedText: string | null, base: PlanVersion | null): StoreOutcome {
  const current = readStored(storedText);
  if (!current.ok) return current;
  const stored = current.plan === null ? null : versionOf(current.plan);
  if (stored?.planId !== base?.planId || stored?.revision !== base?.revision) {
    return { ok: false, code: "stale_revision", stored };
  }
  return { ok: true };
}

export function storageFailed(message: string): StorageFailure {
  return { ok: false, code: "storage_failed", message };
}

/** The record if it is there and is no plan this release can read. Absent and readable records both give null. */
export function unreadableRecord(raw: unknown): UnreadableRecord | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") return { text: null };
  return readStored(raw).ok ? null : { text: raw };
}

/**
 * Whether the stored record is still the unreadable one that the organizer
 * agreed to lose. As with `compareBase`, the caller reads, compares and deletes in one step.
 */
export function compareUnreadable(raw: unknown, agreed: UnreadableRecord): DiscardOutcome {
  const current = unreadableRecord(raw);
  if (current === null || current.text !== agreed.text) return { ok: false, code: "record_changed" };
  return { ok: true };
}

/** The effect a save really has on the remembered plan, whichever one was asked for. */
export function undoEffectOf(plan: Plan, base: PlanVersion | null, asked: UndoEffect = "keep"): UndoEffect {
  return base?.planId === plan.id ? asked : "forget";
}
