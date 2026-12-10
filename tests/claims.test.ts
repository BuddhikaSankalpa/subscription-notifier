import { test } from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { deliveryId, eligible } from "../lib/scheduler";

test("delivery identity uses account, subscription, device and calendar day, never renewal or array position", () => {
  const key = { userId: new ObjectId(), subscriptionId: new ObjectId(), deviceId: crypto.randomUUID() };
  const date = "2099-01-07", id = deliveryId(key, date);
  assert.equal(deliveryId({ ...key }, date), id);
  for (const changed of [
    { ...key, userId: new ObjectId() }, { ...key, subscriptionId: new ObjectId() },
    { ...key, deviceId: crypto.randomUUID() },
  ]) assert.notEqual(deliveryId(changed, date), id);
  assert.notEqual(deliveryId(key, "2099-01-08"), id);
  assert.equal(eligible(new Date()).attempts.$lt, 3);
});
