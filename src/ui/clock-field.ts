import { MAX_HORIZON_MINUTES, MINUTES_PER_DAY, type Minute } from "../domain/plan.ts";

const MINUTES_PER_HOUR = 60;

/** The value of a browser time field, which has no place for the day. */
export function clockValue(minute: Minute): string {
  const ofDay = minute % MINUTES_PER_DAY;
  return [Math.floor(ofDay / MINUTES_PER_HOUR), ofDay % MINUTES_PER_HOUR]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

/** The first plan minute from `earliest` on at which clocks show the given minute of a day. */
export function minuteAtClock(ofDay: Minute, earliest: Minute): Minute {
  const from = Math.max(0, earliest);
  const wait = (ofDay - from) % MINUTES_PER_DAY;
  return from + (wait < 0 ? wait + MINUTES_PER_DAY : wait);
}

/**
 * What a time field means when the plan's clock shows `now`: the occurrence
 * within twelve hours either way. A session is at most four hours long, so no
 * other one can be meant. An empty field is NaN, which every edit refuses.
 */
export function minuteNear(field: string, now: Minute): Minute {
  return minuteAtClock(readClock(field), now - MINUTES_PER_DAY / 2);
}

/**
 * A new current time, given the last saved one. Time normally moves on, so
 * only a clock that is up to one session behind counts as a correction.
 */
export function laterMinute(ofDay: Minute, savedNow: Minute): Minute {
  return minuteAtClock(ofDay, savedNow - MAX_HORIZON_MINUTES);
}

/** Minutes since midnight, or NaN when the field is empty. */
export function readClock(field: string): Minute {
  const match = /^(\d\d):(\d\d)$/.exec(field);
  return match === null ? Number.NaN : Number(match[1]) * MINUTES_PER_HOUR + Number(match[2]);
}

/** An empty number field is no number, rather than zero. */
export function readNumber(field: string): number {
  return field.trim() === "" ? Number.NaN : Number(field);
}
