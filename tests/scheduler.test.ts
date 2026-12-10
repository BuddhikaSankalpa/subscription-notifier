import { test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { MongoClient, ObjectId, type Db } from "mongodb";
import { scheduler, ledgerName, deliveryId, claim, type Delivery } from "../lib/scheduler";
import { migrateReminders } from "../lib/reminder-migration";
import { subscription } from "../lib/input";
import { updateSubscription, newSubscription, type SubscriptionInput } from "../lib/subscriptions";
import type { Schedule } from "../lib/dates";
const at = (day: string) => new Date(day + "T03:30:00Z");
const offset = { name: "Service", renewalDay: 15, reminderMode: "days_before" as const, reminderValues: [1, 3, 7], enabled: true };
const fixed = { ...offset, reminderMode: "month_dates" as const, reminderValues: [5, 10, 13] };

test("scheduler, transactions and migration use isolated MongoDB and mocked push", async t => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1, ip: "127.0.0.1" } });
  const client = await MongoClient.connect(replica.getUri());
  t.after(async () => { await client.close(); await replica.stop(); });
  let count = 0;
  const fixture = async (config: SubscriptionInput = offset) => {
    const db = client.db("reminders_" + ++count), userId = new ObjectId();
    const s = { ...config, _id: new ObjectId(), userId, reminderActiveFrom: "2026-01-01" };
    const d = { userId, deviceId: crypto.randomUUID(), endpoint: "https://example.invalid/fixture", keys: { auth: "", p256dh: "" }, active: true };
    await db.collection("subscriptions").insertOne(s);
    await db.collection("pushSubscriptions").insertOne({ ...d });
    const key = { userId, subscriptionId: s._id, deviceId: d.deviceId };
    const calls: { endpoint: string; payload: { title: string; body: string; tag: string } }[] = [];
    const send = async (target: { endpoint: string }, payload: object) => {
      calls.push({ endpoint: target.endpoint, payload: payload as typeof calls[number]["payload"] });
      return "accepted" as const;
    };
    const run = (date: string, dry = false, owner?: ObjectId) => scheduler(db, dry, send, owner, at(date));
    return { db, s, d, key, calls, send, run, ledger: db.collection<Delivery>(ledgerName) };
  };
  await t.test("first alert preserves later dates, repeated and concurrent runs send once per date", async () => {
    const f = await fixture();
    for (const day of ["08", "12", "14"]) {
      await Promise.all(Array.from({ length: 8 }, () => f.run("2026-12-" + day)));
      await f.run("2026-12-" + day);
    }
    assert.equal(f.calls.length, 3);
    assert.equal(await f.ledger.countDocuments({ status: "accepted" }), 3);
    assert.deepEqual((await f.ledger.find({}).sort({ scheduledDate: 1 }).toArray()).map(r => r.scheduledDate), ["2026-12-08", "2026-12-12", "2026-12-14"]);
  });
  await t.test("catch-up coalesces all missed dates, records each date and preserves future reminders", async () => {
    const f = await fixture();
    await Promise.all([f.run("2026-12-13"), f.run("2026-12-13"), f.run("2026-12-13")]);
    assert.equal(f.calls.length, 1);
    assert.equal(await f.ledger.countDocuments({ status: "coalesced", scheduledDate: "2026-12-08", handledBy: "2026-12-12" }), 1);
    const accepted = await f.ledger.findOne({ status: "accepted" });
    assert.deepEqual(accepted?.missedDates, ["2026-12-08", "2026-12-12"]);
    await f.run("2026-12-13");
    assert.equal(f.calls.length, 1);
    await f.run("2026-12-14");
    assert.equal(f.calls.length, 2);
    assert.equal(await f.ledger.countDocuments(), 3);
  });
  await t.test("short-month collisions send once; fixed-date wording refers to the actual next renewal", async () => {
    const f = await fixture({ ...fixed, renewalDay: 10, reminderValues: [29, 30, 31] });
    await f.run("2026-02-28");
    assert.equal(f.calls.length, 1);
    assert.match(f.calls[0].payload.body, /Scheduled alert 2026-02-28\. Next renewal: 2026-03-10/);
    assert.match(f.calls[0].payload.title, /scheduled alert/);
    assert.equal(await f.ledger.countDocuments(), 1);
    const g = await fixture(fixed);
    for (const day of ["05", "10", "13"]) await g.run("2026-12-" + day);
    assert.equal(g.calls.length, 3);
  });
  await t.test("days-before rules from a later renewal month are processed", async () => {
    const f = await fixture({ ...offset, renewalDay: 31, reminderValues: [1, 28] });
    await f.run("2027-01-31");
    assert.equal(f.calls.length, 1);
    assert.equal((await f.ledger.findOne({ status: "accepted" }))?.renewal, "2027-02-28");
  });
  await t.test("editing mode, values, renewal or pause recalculates without replay; name changes keep activation", async () => {
    const f = await fixture();
    await f.run("2026-12-08");
    const update = async (data: typeof fixed | typeof offset, day: string) => {
      assert.equal(await updateSubscription(f.db, f.s.userId, f.s._id, subscription.parse(data), at(day)), true);
    };
    await update({ ...offset, reminderValues: [7, 3, 1] }, "2026-12-08");
    assert.equal((await f.db.collection("subscriptions").findOne())?.reminderActiveFrom, "2026-01-01");
    await f.run("2026-12-08");
    assert.equal(f.calls.length, 1);
    await update({ ...fixed, reminderValues: [5, 8, 10, 13] }, "2026-12-08");
    assert.equal((await f.db.collection("subscriptions").findOne())?.reminderActiveFrom, "2026-12-09");
    await f.run("2026-12-08");
    await f.run("2026-12-09");
    assert.equal(f.calls.length, 1);
    await update({ ...fixed, name: "Renamed", reminderValues: [5, 8, 10, 13] }, "2026-12-09");
    assert.equal((await f.db.collection("subscriptions").findOne())?.reminderActiveFrom, "2026-12-09");
    await f.run("2026-12-10");
    assert.equal(f.calls.length, 2);
    await update({ ...offset, renewalDay: 16, reminderValues: [3, 7] }, "2026-12-12");
    await f.run("2026-12-12");
    assert.equal(f.calls.length, 2);
    await f.run("2026-12-13");
    assert.equal(f.calls.length, 3);
    await update({ ...offset, enabled: false }, "2026-12-13");
    await f.run("2026-12-14");
    assert.equal(f.calls.length, 3);
    await update(offset, "2026-12-14");
    await f.run("2026-12-14");
    assert.equal(f.calls.length, 3);
    assert.equal(await f.ledger.countDocuments({ status: "accepted" }), 3);
  });
  await t.test("new configurations exclude historical dates and catch-up never exceeds seven calendar days", async () => {
    const f = await fixture({ ...fixed, reminderValues: [1, 2, 5, 10, 13] });
    await f.run("2026-12-13");
    assert.equal(await f.ledger.countDocuments(), 2);
    const g = await fixture();
    await g.db.collection("subscriptions").replaceOne({ _id: g.s._id }, { ...newSubscription(subscription.parse(offset), g.s.userId, at("2026-12-12")), _id: g.s._id });
    await g.run("2026-12-12"); await g.run("2026-12-13");
    assert.equal(g.calls.length, 0);
    await g.run("2026-12-14"); assert.equal(g.calls.length, 1);
  });
  await t.test("dry runs are read-only and account/device isolation applies to delivery and mutation", async () => {
    const f = await fixture(), other = new ObjectId();
    await f.db.collection("pushSubscriptions").insertMany([
      { ...f.d, userId: other, deviceId: crypto.randomUUID(), endpoint: "https://example.invalid/other" },
      { ...f.d, deviceId: crypto.randomUUID(), endpoint: "https://example.invalid/inactive", active: false },
      { ...f.d, deviceId: crypto.randomUUID(), endpoint: "https://example.invalid/expired", expired: true },
      { ...f.d, deviceId: crypto.randomUUID(), endpoint: "https://example.invalid/second" },
    ]);
    assert.equal((await f.run("2026-12-08", true)).due[0].devices, 2);
    assert.equal(f.calls.length, 0); assert.equal(await f.ledger.countDocuments(), 0);
    assert.equal(await f.db.collection("appState").countDocuments(), 0);
    assert.deepEqual((await f.run("2026-12-08", true, other)).due, []);
    assert.equal(await updateSubscription(f.db, other, f.s._id, subscription.parse(fixed), at("2026-12-01")), false);
    await f.run("2026-12-08");
    assert.deepEqual(f.calls.map(c => c.endpoint).sort(), [f.d.endpoint, "https://example.invalid/second"].sort());
    assert.equal(await f.ledger.countDocuments({ userId: other }), 0);
  });
  await t.test("account switch after claim is rechecked before push", async () => {
    const f = await fixture(), other = new ObjectId();
    // Intercept only the post-claim lookup; persistence and claiming still use real MongoDB.
    const collection = f.db.collection.bind(f.db);
    const db = { ...f.db, client: f.db.client, collection(name: string) {
      const c = collection(name);
      if (name === "pushSubscriptions") {
        const findOne = c.findOne.bind(c);
        c.findOne = (async (...args: Parameters<typeof c.findOne>) => {
          await collection(name).updateOne({ deviceId: f.d.deviceId }, { $set: { userId: other } });
          return findOne(...args);
        }) as typeof c.findOne;
      }
      return c;
    } } as Db;
    await scheduler(db, false, f.send, undefined, at("2026-12-08"));
    assert.equal(f.calls.length, 0);
  });
  await t.test("transient failures retry under a lease and cap attempts; expired devices are scoped", async () => {
    const f = await fixture();
    let calls = 0;
    const transient = async () => { calls++; return "transient" as const; };
    const now = at("2026-12-08");
    await scheduler(f.db, false, transient, undefined, now);
    await scheduler(f.db, false, transient, undefined, new Date(+now + 1000));
    assert.equal(calls, 1);
    for (const delay of [300001, 600002, 900003]) await scheduler(f.db, false, transient, undefined, new Date(+now + delay));
    assert.equal(calls, 3);
    assert.equal((await f.ledger.findOne())?.attempts, 3);
    await f.run("2026-12-12"); assert.equal(f.calls.length, 1);
    const g = await fixture();
    const dates = [{ renewal: "2026-12-15", reminder: "2026-12-08", days: 7 }];
    assert.ok(await claim(g.db, g.s, g.key, dates, now));
    assert.equal(await claim(g.db, g.s, g.key, dates, new Date(+now + 89000)), null);
    assert.ok(await claim(g.db, g.s, g.key, dates, new Date(+now + 91000)));
    const h = await fixture();
    await h.db.collection("pushSubscriptions").insertOne({ ...h.d, userId: new ObjectId(), deviceId: crypto.randomUUID(), endpoint: "https://example.invalid/keep" });
    const result = await scheduler(h.db, false, async () => "expired", undefined, now);
    assert.equal(result.failed, 1);
    assert.equal((await h.db.collection("pushSubscriptions").findOne({ deviceId: h.d.deviceId }))?.expired, true);
    assert.equal((await h.db.collection("pushSubscriptions").findOne({ endpoint: "https://example.invalid/keep" }))?.active, true);
  });
  await t.test("legacy dry-run and repeat are safe, history and accepted identities survive migration and edits", async () => {
    const f = await fixture();
    const legacy = { name: "Service", renewalDay: 15, reminderDaysBefore: 7, enabled: true, userId: f.s.userId, _id: f.s._id, createdAt: at("2026-01-01"), updatedAt: at("2026-01-02") };
    await f.db.collection("subscriptions").replaceOne({ _id: f.s._id }, legacy);
    const record = { userId: f.s.userId, subscriptionId: f.s._id, deviceId: f.d.deviceId, renewal: "2026-12-15", name: "Service", status: "accepted", attempts: 1, updatedAt: at("2026-12-08") };
    const original = (await f.db.collection("reminderDeliveries").insertOne(record)).insertedId;
    assert.equal((await migrateReminders(f.db)).status, "dry run");
    assert.equal(await f.ledger.countDocuments(), 0);
    assert.deepEqual(await f.db.collection("subscriptions").findOne(), legacy);
    assert.equal((await migrateReminders(f.db, true)).status, "migration complete");
    assert.equal((await migrateReminders(f.db, true)).status, "already migrated");
    assert.deepEqual(await f.db.collection("reminderDeliveries").findOne(), { ...record, _id: original });
    const migrated = await f.db.collection("subscriptions").findOne();
    assert.equal(migrated?.reminderDaysBefore, undefined); assert.deepEqual(migrated?.reminderValues, [7]);
    assert.deepEqual(migrated?.createdAt, legacy.createdAt); assert.deepEqual(migrated?.updatedAt, legacy.updatedAt);
    await f.run("2026-12-08"); assert.equal(f.calls.length, 0);
    await updateSubscription(f.db, f.s.userId, f.s._id, subscription.parse(offset), at("2026-12-09"));
    await f.run("2026-12-12"); assert.equal(f.calls.length, 1);
    assert.equal(await f.ledger.countDocuments({ status: "accepted" }), 2);
  });
});
