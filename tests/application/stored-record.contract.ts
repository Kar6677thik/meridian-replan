import assert from "node:assert/strict";
import type { PlanStore } from "../../src/application/plan-store.ts";
import type { UnreadableRecords } from "../../src/application/stored-record.ts";
import { encodeSnapshot } from "../../src/domain/snapshot.ts";
import { plan } from "../support.ts";

export type RecordStore = PlanStore & UnreadableRecords;

/** Opens two handles, as two tabs would, on one storage that holds this text, or nothing. */
export type OpenWithRecord = (record: string | null) => Promise<readonly [RecordStore, RecordStore]>;

const NEWER_FORMAT = JSON.stringify({ format: "meridian-plan", schemaVersion: 2, plan: {} });
const READABLE = encodeSnapshot(plan({ revision: 41 }));

/** What every store that can hold an unreadable record must do, run by both test runners like the plan store's list. */
export const STORED_RECORD_CONTRACT: readonly {
  readonly name: string;
  readonly run: (open: OpenWithRecord) => Promise<void>;
}[] = [
  {
    name: "shows an unreadable record exactly as stored, and leaves it there",
    async run(open) {
      for (const text of [NEWER_FORMAT, "", "{ half a pl", READABLE.replace('"now"', '"when"')]) {
        const [store, other] = await open(text);
        assert.equal((await store.load()).ok, false, text);
        assert.deepEqual(await store.inspect(), { ok: true, record: { text } });
        assert.deepEqual(await other.inspect(), { ok: true, record: { text } });
      }
    },
  },
  {
    name: "shows nothing to discard when storage is empty or holds a readable plan",
    async run(open) {
      for (const text of [null, READABLE]) {
        const [store] = await open(text);
        assert.deepEqual(await store.inspect(), { ok: true, record: null });
      }
    },
  },
  {
    name: "discards the record it showed, so that a plan can be saved again",
    async run(open) {
      const [store, other] = await open(NEWER_FORMAT);
      assert.equal((await store.save(plan(), null)).ok, false);
      assert.deepEqual(await store.discard({ text: NEWER_FORMAT }), { ok: true });
      assert.deepEqual(await other.load(), { ok: true, plan: null });
      assert.deepEqual(await other.save(plan(), null), { ok: true });
    },
  },
  {
    name: "discards nothing but the record that was agreed to",
    async run(open) {
      const changed = { ok: false, code: "record_changed" };
      for (const agreed of [{ text: `${NEWER_FORMAT} ` }, { text: null }]) {
        const [store] = await open(NEWER_FORMAT);
        assert.deepEqual(await store.discard(agreed), changed);
        assert.deepEqual(await store.inspect(), { ok: true, record: { text: NEWER_FORMAT } });
      }
    },
  },
  {
    name: "never discards a readable plan, whatever was agreed to",
    async run(open) {
      for (const agreed of [{ text: NEWER_FORMAT }, { text: READABLE }, { text: null }]) {
        const [store] = await open(READABLE);
        assert.deepEqual(await store.discard(agreed), { ok: false, code: "record_changed" });
        assert.deepEqual(await store.load(), { ok: true, plan: plan({ revision: 41 }) });
      }
    },
  },
  {
    name: "discards once when two tabs agree at the same time",
    async run(open) {
      const [store, other] = await open(NEWER_FORMAT);
      const agreed = { text: NEWER_FORMAT };
      const outcomes = await Promise.all([store.discard(agreed), other.discard(agreed)]);
      assert.deepEqual(outcomes.map(({ ok }) => ok).sort(), [false, true]);
      assert.deepEqual(await store.load(), { ok: true, plan: null });
    },
  },
];
