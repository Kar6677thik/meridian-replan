import assert from "node:assert/strict";
import { it } from "node:test";
import { createBrowserProtection } from "../../src/storage/browser-persistence.ts";

it("looks the answer up without asking, and asks only when told to", async () => {
  const calls: string[] = [];
  const protection = createBrowserProtection({
    persisted: async () => {
      calls.push("persisted");
      return false;
    },
    persist: async () => {
      calls.push("persist");
      return true;
    },
  });
  assert.equal(await protection.check(), "refused");
  assert.deepEqual(calls, ["persisted"]);
  assert.equal(await protection.request(), "granted");
  assert.deepEqual(calls, ["persisted", "persist"]);
});

it("promises nothing when the browser has no answer", async () => {
  const refusing = async () => {
    throw new TypeError("Not allowed here.");
  };
  for (const protection of [
    createBrowserProtection(undefined),
    createBrowserProtection({ persist: refusing, persisted: refusing }),
  ]) {
    assert.equal(await protection.check(), "unavailable");
    assert.equal(await protection.request(), "unavailable");
  }
});
