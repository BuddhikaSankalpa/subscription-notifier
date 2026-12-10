import { test } from "node:test";
import assert from "node:assert/strict";
import { schedule, activationDate, localDate } from "../lib/dates";
import { readReminders } from "../lib/reminders";
import { subscription } from "../lib/input";
const offset = { renewalDay: 15, reminderMode: "days_before" as const, reminderValues: [7, 3, 1], enabled: true };
const fixed = { ...offset, reminderMode: "month_dates" as const, reminderValues: [5, 10, 13] };
const days = (s: typeof offset | typeof fixed, today: string) => schedule(s, today).upcoming.map(o => o.reminder);

test("multiple offsets and fixed dates share an accurate earliest reminder calculation", () => {
  assert.deepEqual(days(offset, "2026-12-01").slice(0, 3), ["2026-12-08", "2026-12-12", "2026-12-14"]);
  assert.deepEqual(days(fixed, "2026-12-01").slice(0, 3), ["2026-12-05", "2026-12-10", "2026-12-13"]);
  assert.equal(schedule(offset, "2026-12-09").nextReminder, "2026-12-12");
  assert.equal(schedule({ ...offset, reminderValues: [3] }, "2026-12-01").nextReminder, "2026-12-12");
  assert.equal(schedule({ ...fixed, reminderValues: [5] }, "2026-12-01").nextReminder, "2026-12-05");
});
test("fixed dates may precede, equal or follow renewal, and refer to the next renewal", () => {
  const s = { ...fixed, renewalDay: 10, reminderValues: [5, 10, 13] };
  const dates = schedule(s, "2026-12-01").upcoming;
  assert.deepEqual(dates.slice(0, 3).map(o => o.renewal), ["2026-12-10", "2026-12-10", "2027-01-10"]);
  assert.equal(schedule(s, "2026-12-13").due.at(-1)?.reminder, "2026-12-13");
});
test("all rules cover year rollover, earlier months, leap years and clamping collisions", () => {
  assert.equal(schedule({ ...offset, renewalDay: 1, reminderValues: [28] }, "2026-12-01").nextReminder, "2026-12-04");
  // December's renewal is next, but January also has an alert due today.
  assert.ok(schedule({ ...offset, renewalDay: 31, reminderValues: [1, 28] }, "2025-01-31").due.some(o => o.renewal === "2025-02-28" && o.reminder === "2025-01-31"));
  for (const year of [2024, 2025]) for (const day of [29, 30, 31]) {
    const last = year === 2024 ? "29" : "28";
    const s = { ...offset, renewalDay: day, reminderValues: [1] };
    assert.equal(schedule(s, `${year}-02-01`).next.renewal, `${year}-02-${last}`);
    assert.equal(schedule(s, `${year}-02-01`).nextReminder, `${year}-02-${Number(last) - 1}`);
    const f = { ...fixed, reminderValues: [29, 30, 31] };
    assert.equal(schedule(f, `${year}-02-01`).nextReminder, `${year}-02-${last}`);
    assert.equal(schedule(f, `${year}-02-${last}`).due.length, 1);
  }
  assert.equal(schedule({ ...offset, renewalDay: 2, reminderValues: [4] }, "2026-12-29").nextReminder, "2026-12-29");
});
test("new schedules start the following Colombo day, catches are bounded and exclude inactive dates", () => {
  assert.equal(activationDate(new Date("2026-12-31T18:30:00Z")), "2027-01-02");
  assert.equal(localDate(new Date("2026-12-31T18:29:59Z")), "2026-12-31");
  assert.equal(schedule({ ...offset, reminderActiveFrom: "2026-12-10" }, "2026-12-11").due.length, 0);
  assert.equal(schedule({ ...fixed, reminderValues: [1, 2, 5, 10, 13] }, "2026-12-13").due.length, 2);
  assert.equal(schedule({ ...fixed, enabled: false }, "2026-12-13").due.length, 0);
});
test("server validation rejects ambiguous modes, duplicates, missing rows, decimals and ranges", () => {
  const valid = { name: "Service", ...offset };
  assert.deepEqual(subscription.parse(valid).reminderValues, [1, 3, 7]);
  for (const reminderMode of ["bad", null, undefined]) assert.equal(subscription.safeParse({ ...valid, reminderMode }).success, false);
  for (const reminderMode of ["days_before", "month_dates"]) for (const reminderValues of [[], [1, 1], [1.5], [0], [-1], [32], [null], ["2"]]) {
    assert.equal(subscription.safeParse({ ...valid, reminderMode, reminderValues }).success, false, JSON.stringify({ reminderMode, reminderValues }));
  }
  assert.equal(subscription.safeParse({ ...valid, reminderValues: [29] }).success, false);
  assert.equal(subscription.safeParse({ ...valid, reminderMode: "month_dates", reminderValues: [31] }).success, true);
  assert.equal(subscription.safeParse({ ...valid, reminderDaysBefore: 2 }).success, false);
  assert.equal(subscription.safeParse({ ...valid, monthDates: [3] }).success, false);
});
test("legacy single values read as arrays, with no fallback for corrupt new fields", () => {
  assert.deepEqual(readReminders({ reminderDaysBefore: 7 }), { reminderMode: "days_before", reminderValues: [7] });
  assert.equal(schedule({ renewalDay: 15, reminderDaysBefore: 7, enabled: true }, "2026-12-01").nextReminder, "2026-12-08");
  assert.throws(() => readReminders({ reminderMode: "month_dates", reminderValues: [], reminderDaysBefore: 7 }));
});
