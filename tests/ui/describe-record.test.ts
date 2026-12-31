import assert from "node:assert/strict";
import { it } from "node:test";
import { MAX_SNAPSHOT_CHARS } from "../../src/domain/snapshot.ts";
import { describeRecord } from "../../src/ui/describe-record.ts";

const record = (value: unknown): string => JSON.stringify(value);

it("names what an unreadable record still says about itself", () => {
  const newer = record({ format: "meridian-plan", schemaVersion: 2, plan: { id: "friday", revision: 7 } });
  const cases: readonly (readonly [string | null, string])[] = [
    [newer, `plan friday, revision 7, in file format 2, ${newer.length} characters`],
    [record({ format: "meridian-plan" }), "a plan without a name, 26 characters"],
    [record({ format: "meridian-plan", plan: { id: 7, revision: "x" } }), "a plan without a name, 57 characters"],
    ["{ half", "a record of 6 characters that is not a Meridian plan"],
    ["null", "a record of 4 characters that is not a Meridian plan"],
    [record({ format: "other", plan: { id: "x" } }), "a record of 36 characters that is not a Meridian plan"],
    [null, "a record that is not text"],
  ];
  for (const [text, expected] of cases) assert.equal(describeRecord({ text }), expected);
});

it("cuts a long name and does not parse a huge record", () => {
  const long = record({ format: "meridian-plan", plan: { id: "x".repeat(500) } });
  assert.match(describeRecord({ text: long }), /^plan x{60}…, \d+ characters$/);
  const huge = record({ format: "meridian-plan", plan: { id: "x".repeat(MAX_SNAPSHOT_CHARS) } });
  assert.match(describeRecord({ text: huge }), /that is not a Meridian plan$/);
});
