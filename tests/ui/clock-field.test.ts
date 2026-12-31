import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clockValue, laterMinute, minuteAtClock, minuteNear, readClock, readNumber } from "../../src/ui/clock-field.ts";

const LATE = 1430; // 23:50

describe("time fields", () => {
  it("show the clock time of a plan minute on any day", () => {
    assert.deepEqual([0, 9, 990, 1439, 1440, 1450].map(clockValue), [
      "00:00",
      "00:09",
      "16:30",
      "23:59",
      "00:00",
      "00:10",
    ]);
  });

  it("read back as minutes of a day, or as no number when empty", () => {
    assert.deepEqual(["00:00", "16:30", "23:59"].map(readClock), [0, 990, 1439]);
    assert.ok(Number.isNaN(readClock("")));
    assert.ok(Number.isNaN(minuteNear("", 990)));
    assert.deepEqual([readNumber("15"), readNumber("0")], [15, 0]);
    assert.ok(Number.isNaN(readNumber(" ")));
  });
});

describe("minuteAtClock", () => {
  it("finds the first occurrence that is not too early", () => {
    assert.equal(minuteAtClock(990, 0), 990);
    assert.equal(minuteAtClock(990, 990), 990);
    assert.equal(minuteAtClock(990, 991), 990 + 1440);
    assert.equal(minuteAtClock(10, LATE), 1450);
    assert.equal(minuteAtClock(30, -60), 30);
  });
});

describe("minuteNear", () => {
  it("takes the occurrence on either side of midnight that is closest to now", () => {
    assert.equal(minuteNear("00:10", LATE), 1450);
    assert.equal(minuteNear("23:40", 1450), 1420);
    assert.equal(minuteNear("16:30", 1000), 990);
  });

  it("never means a time before the plan's first midnight", () => {
    assert.equal(minuteNear("23:59", 600), 1439);
  });
});

describe("laterMinute", () => {
  it("moves on past midnight and to the next day", () => {
    assert.equal(laterMinute(10, LATE), 1450);
    // The plan was saved at 16:30 and opened again the next day at 11:00.
    assert.equal(laterMinute(660, 990), 660 + 1440);
  });

  it("takes a clock that is a little behind as a correction", () => {
    assert.equal(laterMinute(980, 990), 980);
    assert.equal(laterMinute(750, 990), 750);
    assert.equal(laterMinute(749, 990), 749 + 1440);
  });
});
