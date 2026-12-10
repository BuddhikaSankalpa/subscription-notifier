import { test } from "node:test";
import assert from "node:assert/strict";
import { ObjectId, type Db } from "mongodb";
import { scheduler } from "../lib/scheduler";
import { localDate } from "../lib/dates";
test("dry run is read-only; expired provider response deactivates exactly the addressed endpoint", async () => {
  const today = localDate();
  const tomorrow = new Date(Date.parse(today + "T00:00:00Z") + 86400000);
  const userId = new ObjectId();
  const sub = {
    userId,
    _id: new ObjectId(),
    name: "Fixture",
    renewalDay: tomorrow.getUTCDate(),
    enabled: true,
    reminderDaysBefore: 2,
  };
  const device = {
    userId,
    deviceId: crypto.randomUUID(),
    endpoint: "https://example.invalid/test",
    keys: {},
    active: true,
  };
  const updates: {
    collection: string;
    filter: Record<string, unknown>;
    update: { $set: Record<string, unknown> };
  }[] = [];
  const db = {
    collection(collection: string) {
      return {
        find: () => ({
          toArray: async () =>
            collection === "subscriptions" ? [sub] : [device],
        }),
        findOne: async () =>
          collection === "pushSubscriptions" ? device : null,
        updateOne: async (
          filter: Record<string, unknown>,
          update: { $set: Record<string, unknown> },
        ) => {
          updates.push({ collection, filter, update });
          return { upsertedCount: 1 };
        },
      };
    },
  } as unknown as Db;
  let calls = 0;
  const mockSend = async () => {
    calls++;
    return "expired" as const;
  };
  const dry = await scheduler(db, true, mockSend);
  assert.equal(dry.due[0].devices, 1);
  assert.equal(updates.length, 0);
  assert.equal(calls, 0);
  const run = await scheduler(db, false, mockSend);
  assert.equal(calls, 1);
  assert.equal(run.failed, 1);
  assert.equal(run.accepted, 0);
  const deactivation = updates.find(
    (u) => u.collection === "pushSubscriptions",
  );
  assert.deepEqual(deactivation?.filter, {
    userId,
    deviceId: device.deviceId,
    endpoint: device.endpoint,
  });
  assert.equal(deactivation?.update.$set.active, false);
  assert.equal(deactivation?.update.$set.expired, true);
  assert.ok(
    updates.some(
      (u) =>
        u.collection === "reminderDeliveries" &&
        u.update.$set.status === "expired",
    ),
  );
  assert.ok(
    updates.some(
      (u) => u.collection === "appState" && u.update.$set.ok === false,
    ),
  );
});
