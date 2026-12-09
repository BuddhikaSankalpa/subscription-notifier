import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { localDate, schedule } from "../lib/dates";
import { subscription, device } from "../lib/input";
import { authReady, authorized, issue, originAllowed } from "../lib/auth";
import push from "web-push";
import { sendPush } from "../lib/push";
import { GET as privateApi } from "../app/api/[action]/route";
import { GET as cron } from "../app/api/cron/reminders/route";
import { randomBytes } from "node:crypto";
import { connectionSettings } from "../lib/db";
const monthly = (day: number, lead = 2, enabled = true) => ({
  renewalDay: day,
  reminderDaysBefore: lead,
  enabled,
});
test("default monthly reminder dates", () => {
  for (const day of [9, 15, 19])
    assert.equal(
      schedule(monthly(day), "2026-12-01").nextReminder,
      "2026-12-" + String(day - 2).padStart(2, "0"),
    );
});
test("year rollover and renewal today", () => {
  const s = monthly(1);
  assert.equal(schedule(s, "2026-12-30").due[0].renewal, "2027-01-01");
  assert.equal(schedule(s, "2027-01-01").next.days, 0);
  assert.deepEqual(schedule(s, "2027-01-01").due, []);
});
test("short months clamp and leap years", () => {
  for (const day of [29, 30, 31]) {
    assert.equal(
      schedule(monthly(day), "2024-02-01").next.renewal,
      "2024-02-29",
    );
    assert.equal(
      schedule(monthly(day), "2025-02-01").next.renewal,
      "2025-02-28",
    );
  }
  assert.equal(schedule(monthly(31), "2026-04-01").next.renewal, "2026-04-30");
});
test("Colombo midnight is independent of the host zone", () => {
  assert.equal(localDate(new Date("2026-12-31T18:29:59Z")), "2026-12-31");
  assert.equal(localDate(new Date("2026-12-31T18:30:00Z")), "2027-01-01");
});
test("catch up before renewal only, respect pauses and lead crossing months", () => {
  for (const day of [7, 8])
    assert.equal(schedule(monthly(9), "2026-12-0" + day).due.length, 1);
  assert.equal(schedule(monthly(9), "2026-12-10").due.length, 0);
  assert.equal(schedule(monthly(9, 2, false), "2026-12-08").due.length, 0);
  assert.equal(
    schedule(monthly(2, 4), "2026-12-31").due[0].renewal,
    "2027-01-02",
  );
});
test("input limits and push endpoint validation", () => {
  const valid = { name: " Service ", renewalDay: 9 };
  assert.equal(subscription.parse(valid).reminderDaysBefore, 2);
  for (const patch of [
    { renewalDay: 0 },
    { renewalDay: 32 },
    { renewalDay: 1.1 },
    { name: " " },
    { reminderDaysBefore: 29 },
    { reminderDaysBefore: 0 },
  ])
    assert.equal(subscription.safeParse({ ...valid, ...patch }).success, false);
  assert.equal(
    device.shape.endpoint.safeParse("https://localhost/test").success,
    false,
  );
});
test("private handlers reject requests without a session before database access", async () => {
  for (const action of [
    "dashboard",
    "subscriptions",
    "test",
    "device",
    "diagnostic",
  ]) {
    const res = await privateApi(
      new NextRequest("http://localhost/api/" + action),
      { params: Promise.resolve({ action }) },
    );
    assert.equal(res.status, 401);
  }
});
test("cron rejects missing configuration, incorrect bearer and query-string secrets", async () => {
  delete process.env.CRON_SECRET;
  const call = (headers?: HeadersInit) =>
    cron(
      new Request("https://example.invalid/api/cron/reminders?secret=ignored", {
        headers,
      }),
    );
  assert.equal((await call()).status, 401);
  process.env.CRON_SECRET = randomBytes(32).toString("hex");
  assert.equal((await call()).status, 401);
  assert.equal((await call({ authorization: "Bearer invalid" })).status, 401);
});
test("sessions expire, resist tampering and fail closed without configuration", () => {
  delete process.env.AUTH_SECRET;
  assert.equal(authReady(), false);
  process.env.AUTH_SECRET = randomBytes(32).toString("hex");
  process.env.APP_PASSWORD = randomBytes(32).toString("hex");
  const session = issue();
  assert.ok(authorized(session));
  assert.ok(!authorized(session + "x"));
  assert.ok(!authorized(session, Date.now() + 15 * 86400000));
  process.env.APP_ORIGIN = "https://example.invalid";
  assert.equal(
    originAllowed(
      new Request("https://example.invalid", {
        headers: { origin: "https://other.invalid" },
      }),
    ),
    false,
  );
});
test("completed URIs stay byte-for-byte intact; placeholders encode raw credentials once", () => {
  const env = {
    MONGODB_DB_NAME: "test",
    MONGODB_USERNAME: "user#",
    MONGODB_PASSWORD: "a@b",
  };
  const uri = "mongodb://<db_username>:<db_password>@example.invalid/";
  assert.equal(
    connectionSettings({ ...env, MONGODB_URI: uri }).uri,
    "mongodb://user%23:a%40b@example.invalid/",
  );
  const complete = "mongodb://user%23:a%40b@example.invalid/";
  assert.equal(
    connectionSettings({ ...env, MONGODB_URI: complete }).uri,
    complete,
  );
});
test("mock push outcomes distinguish expired, transient and configuration failures", async () => {
  process.env.VAPID_SUBJECT = "https://example.invalid/contact";
  const keys = push.generateVAPIDKeys();
  process.env.VAPID_PRIVATE_KEY = keys.privateKey;
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = keys.publicKey;
  for (const [code, expected] of [
    [404, "expired"],
    [410, "expired"],
    [503, "transient"],
    [429, "transient"],
    [403, "configuration"],
    [400, "rejected"],
  ] as const) {
    assert.equal(
      await sendPush(
        { endpoint: "https://example.invalid", keys: { auth: "", p256dh: "" } },
        {},
        async () => {
          throw { statusCode: code };
        },
      ),
      expected,
    );
  }
});
