import { test } from "node:test";
import assert from "node:assert/strict";
import { ObjectId, MongoServerError, type Collection } from "mongodb";
import { claim, eligible } from "../lib/scheduler";
import { connection } from "../lib/db";
import { loadEnvConfig } from "@next/env";
const key = {
  subscriptionId: new ObjectId(),
  renewal: "2099-01-09",
  deviceId: crypto.randomUUID(),
};
test("only one simultaneous claim wins; repeated invocations skip the record", async () => {
  const records = new Map<string, string>();
  const fake = {
    async updateOne(filter: typeof key, update: { $set: { token: string } }) {
      const k = [filter.subscriptionId, filter.renewal, filter.deviceId].join(
        "/",
      );
      if (records.has(k))
        throw new MongoServerError({ code: 11000, message: "duplicate" });
      records.set(k, update.$set.token);
      return { modifiedCount: 0, upsertedCount: 1 };
    },
  } as unknown as Collection;
  const results = await Promise.all(
    Array.from({ length: 12 }, () => claim(fake, key, "Fixture", new Date())),
  );
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await claim(fake, key, "Fixture", new Date()), null);
  assert.ok(
    await claim(fake, { ...key, renewal: "2099-02-09" }, "Fixture", new Date()),
  );
  assert.equal(eligible(new Date()).attempts.$lt, 3);
});
test(
  "Atlas unique index, concurrent claims, abandoned lease and retry cap",
  { skip: process.env.TEST_ATLAS !== "1" },
  async () => {
    loadEnvConfig(process.cwd(), true);
    const { db, client } = await connection(),
      c = db.collection("reminderDeliveries"),
      now = new Date();
    try {
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          claim(c, key, "Temporary claim test", now),
        ),
      );
      assert.equal(results.filter(Boolean).length, 1);
      assert.equal(await claim(c, key, "Temporary claim test", now), null);
      assert.ok(
        await claim(c, key, "Temporary claim test", new Date(+now + 91000)),
      );
      assert.ok(
        await claim(c, key, "Temporary claim test", new Date(+now + 182000)),
      );
      assert.equal(
        await claim(c, key, "Temporary claim test", new Date(+now + 273000)),
        null,
      );
      assert.equal((await c.findOne(key))?.attempts, 3);
    } finally {
      await c.deleteOne(key);
      await client.close();
    }
  },
);
