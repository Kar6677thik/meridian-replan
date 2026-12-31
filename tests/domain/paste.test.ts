import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { MAX_PASTE_CHARS, type PasteSession, parsePaste } from "../../src/domain/paste.ts";
import { decodeSnapshot, encodeSnapshot } from "../../src/domain/snapshot.ts";

const session: PasteSession = { planId: "hackathon-demo", now: 990, deadline: 1080 };

const errorsOf = (text: string, changes: Partial<PasteSession> = {}): [string, number | null][] => {
  const result = parsePaste(text, { ...session, ...changes });
  return result.ok ? [] : result.errors.map(({ code, line }) => [code, line]);
};
const planOf = (text: string) => {
  const result = parsePaste(text, session);
  assert.ok(result.ok, JSON.stringify(result));
  return result.plan;
};

describe("parsePaste", () => {
  it("turns the hackathon rows into the expected first revision", () => {
    const rows = readFileSync(new URL("../../fixtures/hackathon.txt", import.meta.url), "utf8");
    const expected = readFileSync(new URL("../../fixtures/hackathon.plan.json", import.meta.url), "utf8");
    assert.equal(encodeSnapshot(planOf(rows)), expected);
  });

  it("places nothing on the timeline", () => {
    const [first] = planOf("A | 5 | Maya").tasks;
    assert.equal(first?.assignment, null);
    assert.equal(first?.status, "planned");
  });

  it("accepts blank lines, Windows line endings and names retyped loosely", () => {
    const plan = planOf("\r\n Fix  login |5| Maya \r\n\r\nShip | 5 |  maya | fix LOGIN\r\n");
    assert.deepEqual(
      plan.resources.map(({ name }) => name),
      ["Maya"],
    );
    assert.deepEqual(plan.tasks[1]?.predecessorIds, ["t01"]);
  });

  it("lets a row wait for a later row, and for a title with a comma in it", () => {
    const plan = planOf("Ship | 5 | Maya | Build, test; Sign off\nBuild, test | 5 | Maya\nSign off | 5 | Lena");
    assert.deepEqual(plan.tasks[0]?.predecessorIds, ["t02", "t03"]);
  });

  it("reports every bad line at once, numbered as pasted", () => {
    const text = ["", "A | ten | Maya", "B | 5", "C | 5 | ", "a | 5 | Maya", "D | 5 | Maya | Nope", " | 5 | Maya"].join(
      "\n",
    );
    assert.deepEqual(errorsOf(text), [
      ["invalid_minutes", 2],
      ["wrong_column_count", 3],
      ["blank_resource", 4],
      ["duplicate_title", 5],
      ["unknown_predecessor", 6],
      ["blank_name", 7],
    ]);
  });

  it("does not blame a row for waiting on a line that could not be read", () => {
    assert.deepEqual(errorsOf("A | 5\nB | 5 | Maya | A"), [["wrong_column_count", 1]]);
  });

  it("accepts only plain whole minutes in range", () => {
    for (const minutes of ["0", "241", "1.5", "-5", "1e1", "0x10", "", "5 min"]) {
      assert.deepEqual(errorsOf(`A | ${minutes} | Maya`), [["invalid_minutes", 1]], minutes);
    }
    assert.deepEqual(errorsOf("A | 1 | Maya\nB | 240 | Maya"), []);
  });

  it("rejects ambiguous and repeated names in the after column", () => {
    assert.deepEqual(errorsOf("A; B | 5 | Maya"), [["reserved_character", 1]]);
    assert.deepEqual(errorsOf("A | 5 | Maya\nB | 5 | Maya | A; a"), [["duplicate_predecessor", 2]]);
    assert.deepEqual(errorsOf("A | 5 | Maya\nB | 5 | Maya | A;"), [["unknown_predecessor", 2]]);
    assert.deepEqual(errorsOf("A | 5 | Maya | B | extra"), [["wrong_column_count", 1]]);
  });

  it("points at a line inside a dependency cycle", () => {
    assert.deepEqual(errorsOf("A | 5 | Maya\n\nB | 5 | Maya | C\nC | 5 | Maya | B"), [["dependency_cycle", 3]]);
  });

  it("reports going over the limits once, at the first line over", () => {
    const rows = (count: number, resource: (i: number) => string) =>
      Array.from({ length: count }, (_, i) => `Task ${i} | 5 | ${resource(i)}`).join("\n");
    assert.deepEqual(errorsOf(rows(12, () => "Maya")), []);
    assert.deepEqual(errorsOf(rows(20, () => "Maya")), [["too_many_tasks", 13]]);
    assert.deepEqual(errorsOf(rows(8, (i) => `P${i}`)), []);
    assert.deepEqual(errorsOf(rows(11, (i) => `P${i}`)), [["too_many_resources", 9]]);
  });

  it("refuses text over the size limit without reading it", () => {
    const longest = (fill: string) => {
      const row = " | 5 | Maya";
      return fill.repeat(MAX_PASTE_CHARS - row.length) + row;
    };
    assert.deepEqual(errorsOf(longest("x")), []);
    assert.deepEqual(errorsOf(`${longest("x")} `), [["paste_too_long", null]]);
    // The size is checked first, so not even a blank or broken text gets another error.
    assert.deepEqual(errorsOf(" ".repeat(MAX_PASTE_CHARS + 1)), [["paste_too_long", null]]);
  });

  it("makes no plan that is too large to import again", () => {
    // U+0001 needs the longest JSON escape, six characters.
    const row = " | 5 | Maya";
    const plan = planOf("\u0001".repeat(MAX_PASTE_CHARS - row.length) + row);
    assert.deepEqual(decodeSnapshot(encodeSnapshot(plan)), { ok: true, plan });
  });

  it("reports empty input and a bad session without a line", () => {
    assert.deepEqual(errorsOf(" \n\t\n"), [["nothing_pasted", null]]);
    assert.deepEqual(errorsOf("A | 5 | Maya", { deadline: 900 }), [["deadline_before_now", null]]);
  });
});
