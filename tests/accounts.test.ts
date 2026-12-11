import { test } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { MongoClient, ObjectId } from "mongodb";
import { NextRequest } from "next/server";
import push from "web-push";
import { GET as handler } from "../app/api/[action]/route";
import { GET as cron } from "../app/api/cron/reminders/route";
import { migrate } from "../lib/migration";
import { migrateReminders } from "../lib/reminder-migration";
import { claim, scheduler, ledgerName, deliveryId as scheduledDeliveryId, type Delivery } from "../lib/scheduler";
import { localDate } from "../lib/dates";
import { digest, cookieName } from "../lib/auth";

const origin = "https://fixture.invalid",
  password = "correct horse battery",
  next = "different long password";
const keys = { auth: "a".repeat(22), p256dh: "b".repeat(87) };
const phone = { endpoint: "https://web.push.apple.com/fixture1", keys };
const second = { ...phone, endpoint: "https://web.push.apple.com/fixture2" };
const today = localDate(),
  tomorrow = new Date(Date.parse(today + "T00:00:00Z") + 86400000);
const reminder = {
  name: "Private owner card",
  renewalDay: tomorrow.getUTCDate(),
  reminderMode: "days_before" as const,
  reminderValues: [2],
  enabled: true,
};
type Browser = { id: string; cookies: Record<string, string> };
const browser = (): Browser => ({ id: "", cookies: {} });
async function request(
  b: Browser,
  action: string,
  method = "GET",
  data?: unknown,
  source = origin,
) {
  const req = new NextRequest(origin + "/api/" + action, {
    method,
    headers: {
      origin: source,
      "x-account": b.id,
      cookie: Object.entries(b.cookies)
        .map(([k, v]) => k + "=" + v)
        .join("; "),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const res = await handler(req, { params: Promise.resolve({ action }) });
  for (const c of res.cookies.getAll()) b.cookies[c.name] = c.value;
  assert.match(res.headers.get("cache-control") || "", /no-store/);
  return { status: res.status, body: await res.json(), cookies: res.cookies };
}
const login = (b: Browser, id: string, p = password) => {
  b.id = id;
  return request(b, "login", "POST", { id, password: p });
};
const signup = (name: string) =>
  request(browser(), "register", "POST", { name, password });
test("multi-account flows on an isolated MongoDB replica set", async (t) => {
  const server = await MongoMemoryReplSet.create({
    replSet: { count: 1, ip: "127.0.0.1" },
  });
  t.after(async () => {
    await server.stop();
  });
  const client = await MongoClient.connect(server.getUri());
  const db = client.db("isolated");
  const cache = globalThis as typeof globalThis & { alertMongo?: unknown };
  cache.alertMongo = Promise.resolve({ db, client });
  t.after(async () => {
    delete cache.alertMongo;
    await client.close();
  });
  const pair = push.generateVAPIDKeys();
  Object.assign(process.env, {
    APP_ORIGIN: origin,
    AUTH_SECRET: crypto.randomUUID(),
    CRON_SECRET: crypto.randomUUID(),
    VAPID_SUBJECT: "mailto:contact@example.invalid",
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: pair.publicKey,
    VAPID_PRIVATE_KEY: pair.privateKey,
  });
  const send = t.mock.method(push, "sendNotification", async () => ({
    statusCode: 201,
  }));
  const devices = db.collection("pushSubscriptions"),
    subs = db.collection("subscriptions"),
    history = db.collection("reminderDeliveries");
  const { reminderMode: _mode, reminderValues: _values, ...legacy } = reminder;
  const original = (await subs.insertOne({ ...legacy, reminderDaysBefore: 2,
    createdAt: new Date(Date.parse(today + "T00:00:00Z") - 7 * 86400000) })).insertedId;
  const deviceId = crypto.randomUUID();
  await devices.insertOne({ ...phone, deviceId, active: true });
  const delivery = {
    subscriptionId: original,
    deviceId,
    renewal: tomorrow.toISOString().slice(0, 10),
    name: reminder.name,
    status: "accepted",
    attempts: 1,
    updatedAt: new Date(),
  };
  const deliveryId = (await history.insertOne(delivery)).insertedId;
  const a = browser(),
    b = browser(),
    other = browser();
  let owner = "",
    bob = "";
  await t.test(
    "setup gate, read-only preview, explicit idempotent migration and preserved claims",
    async () => {
      assert.equal((await signup("Intruder")).status, 503);
      assert.equal((await request(a, "accounts")).status, 503);
      assert.deepEqual(await migrate(db, "Alice", password), {
        status: "dry run",
        subscriptions: 1,
        pushSubscriptions: 1,
        reminderDeliveries: 1,
        ineligibleDevices: 0,
      });
      assert.equal(await db.collection("users").countDocuments(), 0);
      assert.equal((await subs.findOne())?.userId, undefined);
      await migrate(db, "Alice", password, true);
      assert.equal(
        (await migrate(db, "Other", next, true)).status,
        "already migrated",
      );
      const user = await db.collection("users").findOne();
      owner = String(user?._id);
      assert.notEqual(user?.passwordHash, password);
      assert.equal(await subs.countDocuments(), 1);
      for (const c of [subs, devices, history])
        assert.equal(String((await c.findOne())?.userId), owner);
      assert.deepEqual(await history.findOne(), {
        ...delivery,
        _id: deliveryId,
        userId: new ObjectId(owner),
      });
      const legacyReader = browser();
      await login(legacyReader, owner);
      const legacyItem = (await request(legacyReader, "dashboard")).body.items[0];
      assert.equal(legacyItem.reminderMode, "days_before");
      assert.deepEqual(legacyItem.reminderValues, [2]);
      assert.equal((await request(legacyReader, "subscriptions", "POST", reminder)).status, 503);
      assert.equal((await request(legacyReader, "diagnostic")).status, 503);
      assert.equal((await cron(new Request(origin, {
        headers: { authorization: "Bearer " + process.env.CRON_SECRET },
      }))).status, 503);
      await migrateReminders(db, true);
      assert.equal(
        (
          await scheduler(db, false, async () => {
            throw Error("resend");
          })
        ).accepted,
        0,
      );
      assert.equal(
        (
          await request(
            { id: owner, cookies: { sa_session: "legacy" } },
            "dashboard",
          )
        ).status,
        401,
      );
    },
  );
  await t.test(
    "unique names, public fields, correct credentials and empty accounts",
    async () => {
      assert.equal((await signup("  ALICE ")).status, 409);
      const created = await signup("  BoB  ");
      assert.equal(created.status, 201);
      bob = created.body.id;
      assert.deepEqual((await request(a, "accounts")).body, {
        accounts: [
          { id: owner, name: "Alice" },
          { id: bob, name: "BoB" },
        ],
      });
      assert.equal((await login(b, bob, "wrong")).status, 401);
      const signed = await login(a, owner);
      assert.equal(signed.status, 200);
      assert.equal(signed.cookies.get(cookieName)?.httpOnly, true);
      assert.equal((await login(b, bob)).status, 200);
      assert.equal((await login(other, owner)).status, 200);
      const blank = (await request(b, "dashboard")).body;
      assert.deepEqual(blank.items, []);
      assert.deepEqual(blank.history, []);
      assert.equal(blank.last, undefined);
      assert.equal(
        (await request(a, "dashboard")).body.history[0].name,
        reminder.name,
      );
    },
  );
  await t.test(
    "server scopes updates, deletes, diagnostics and account renames",
    async () => {
      const id = String(original);
      for (const patch of [
        { reminderValues: [] }, { reminderValues: [1, 1] }, { reminderValues: [1.5] },
        { reminderValues: [0] }, { reminderValues: [29] }, { reminderMode: "invalid" },
        { reminderDaysBefore: 2 },
      ]) assert.equal((await request(a, "subscriptions", "POST", { ...reminder, ...patch })).status, 400);
      assert.equal(
        (await request(b, "subscriptions", "PUT", { id, data: reminder }))
          .status,
        404,
      );
      assert.equal(
        (await request(b, "subscriptions", "DELETE", { id })).status,
        404,
      );
      assert.equal(
        (
          await request(b, "subscriptions", "POST", {
            ...reminder,
            userId: owner,
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await request(
            b,
            "subscriptions",
            "POST",
            reminder,
            "https://other.invalid",
          )
        ).status,
        403,
      );
      assert.deepEqual((await request(b, "diagnostic")).body.due, []);
      assert.equal(
        (await request(b, "name", "PUT", { name: "Alice" })).status,
        409,
      );
      assert.equal(
        (await request(b, "name", "PUT", { name: "Hacked", id: owner })).status,
        400,
      );
      assert.equal(
        (await request(a, "name", "PUT", { name: "Alicia" })).status,
        200,
      );
      assert.deepEqual((await request(b, "accounts")).body.accounts[0], {
        id: owner,
        name: "Alicia",
      });
      assert.equal((await request(a, "dashboard")).body.items[0]._id, id);
      assert.equal((await request({ ...a, id: bob }, "dashboard")).status, 401);
    },
  );
  await t.test(
    "legacy binding recovery, consent, scoped tests and provider errors",
    async () => {
      assert.equal(
        (await request(a, "device", "POST", { ...phone, enable: false })).body
          .deviceId,
        deviceId,
      );
      assert.equal(
        (await request(other, "device", "POST", { ...second, enable: true }))
          .status,
        200,
      );
      const ref = { deviceId, endpoint: phone.endpoint };
      assert.equal(
        (await request(b, "device", "POST", { ...phone, enable: true })).status,
        409,
      );
      assert.equal((await request(b, "device", "DELETE", ref)).status, 200);
      assert.equal((await request(b, "test", "POST", ref)).status, 404);
      assert.equal((await request(other, "test", "POST", ref)).status, 404);
      assert.equal(send.mock.callCount(), 0);
      assert.equal((await request(a, "test", "POST", ref)).status, 200);
      assert.equal(send.mock.callCount(), 1);
      process.env.VAPID_SUBJECT = "";
      assert.equal(
        (await request(a, "test", "POST", ref)).body.code,
        "missing_subject",
      );
      process.env.VAPID_SUBJECT = "mailto:test@example.invalid";
      process.env.VAPID_PRIVATE_KEY = push.generateVAPIDKeys().privateKey;
      assert.equal((await request(a, "test", "POST", ref)).status, 500);
      process.env.VAPID_PRIVATE_KEY = pair.privateKey;
      assert.equal(send.mock.callCount(), 1);
    },
  );
  await t.test(
    "logout disables just one phone, switch requires opt-in and stale session fails",
    async () => {
      const stale = structuredClone(a);
      await request(a, "logout", "POST");
      assert.equal(await devices.countDocuments({ active: true }), 1);
      assert.equal(
        (await devices.findOne({ endpoint: second.endpoint }))?.active,
        true,
      );
      assert.equal((await login(a, bob)).status, 200);
      assert.equal(
        (await request(a, "device", "POST", { ...phone, enable: false }))
          .status,
        404,
      );
      assert.equal(
        (await request(stale, "device", "POST", { ...phone, enable: true }))
          .status,
        401,
      );
      assert.equal(
        (await request(a, "device", "POST", { ...phone, enable: true })).status,
        200,
      );
      assert.equal(await devices.countDocuments(), 2);
      assert.equal(String((await devices.findOne({ deviceId }))?.userId), bob);
    },
  );
  await t.test(
    "cron uses each owner's devices even after session expiry and deduplicates",
    async () => {
      const bobData = { ...reminder, name: "Bob reminder" };
      assert.equal(
        (await request(b, "subscriptions", "POST", bobData)).status,
        201,
      );
      // Simulate an already active schedule; newly saved configurations begin tomorrow.
      await subs.updateOne({ userId: new ObjectId(bob) }, { $set: { reminderActiveFrom: "2000-01-01" } });
      await db
        .collection<{ _id: string; expiresAt: Date }>("sessions")
        .updateOne(
          { _id: digest(b.cookies[cookieName]) },
          { $set: { expiresAt: new Date(0) } },
        );
      assert.equal(
        (await request(b, "device", "POST", { ...phone, enable: true })).status,
        401,
      );
      assert.equal(await devices.countDocuments({ active: true }), 2);
      const sent: string[] = [];
      const mock = async (d: { endpoint: string }, payload: object) => {
        sent.push(d.endpoint + " " + (payload as { title: string }).title);
        return "accepted" as const;
      };
      await Promise.all([
        scheduler(db, false, mock),
        scheduler(db, false, mock),
      ]);
      assert.deepEqual(
        sent.sort(),
        [
          phone.endpoint + " Bob reminder renewal",
          second.endpoint + " Private owner card renewal",
        ].sort(),
      );
      assert.equal(
        await db.collection(ledgerName).countDocuments({ userId: new ObjectId(bob) }),
        1,
      );
      const resp = await cron(
        new Request(origin, {
          headers: { authorization: "Bearer " + process.env.CRON_SECRET },
        }),
      );
      assert.equal(resp.status, 200);
      assert.equal((await resp.json()).due, undefined);
      send.mock.mockImplementationOnce(async () => {
        throw { statusCode: 410, body: phone.endpoint };
      });
      const expired = await request(a, "test", "POST", {
        deviceId,
        endpoint: phone.endpoint,
      });
      assert.equal(expired.status, 410);
      assert.ok(!JSON.stringify(expired.body).includes(phone.endpoint));
      assert.equal((await devices.findOne({ deviceId }))?.expired, true);
    },
  );
  await t.test(
    "first login on a shared legacy installation detaches without transferring",
    async () => {
      const shared = browser();
      shared.id = bob;
      const saved = {
        ...phone,
        endpoint: "https://web.push.apple.com/legacy-shared",
      };
      const oldDevice = crypto.randomUUID();
      await devices.insertOne({
        ...saved,
        deviceId: oldDevice,
        userId: new ObjectId(owner),
        active: true,
      });
      const signed = await request(shared, "login", "POST", {
        id: bob,
        password,
        existingPush: saved,
      });
      assert.equal(signed.status, 200);
      const old = await devices.findOne({ deviceId: oldDevice });
      assert.equal(old?.active, false);
      assert.equal(String(old?.userId), owner);
      assert.equal(
        (await request(shared, "device", "POST", { ...saved, enable: false }))
          .status,
        404,
      );
      assert.equal(
        (await request(shared, "device", "POST", { ...saved, enable: true }))
          .status,
        200,
      );
      assert.equal(
        String((await devices.findOne({ deviceId: oldDevice }))?.userId),
        bob,
      );
    },
  );
  await t.test(
    "authenticated password change preserves isolation and invalidates every session",
    async () => {
      const third = browser(), expired = browser();
      await login(third, owner);
      await login(expired, owner);
      await db.collection<{ _id: string; expiresAt: Date }>("sessions").updateOne(
        { _id: digest(expired.cookies[cookieName]) },
        { $set: { expiresAt: new Date(0) } },
      );
      // Five characters, including significant leading and trailing spaces.
      const fresh = " a b ";
      const update = { password: fresh, confirm: fresh };
      const bobBefore = await db.collection("users").findOne({ _id: new ObjectId(bob) });
      const ownerBefore = await db.collection("users").findOne({ _id: new ObjectId(owner) });
      const savedSubs = await subs.find({}).toArray();
      const savedHistory = await history.find({}).toArray();
      for (const guest of [browser(), expired])
        assert.equal((await request(guest, "password", "PUT", update)).status, 401);
      assert.equal((await request(browser(), "password", "PUT", { name: "Alicia", ...update })).status, 401);
      assert.equal((await request(other, "password", "PUT", update, "https://other.invalid")).status, 403);
      assert.equal((await request(other, "password", "PUT", { password: "abcd", confirm: "abcd" })).status, 400);
      assert.equal((await request(other, "password", "PUT", { ...update, confirm: "wrong" })).status, 400);
      for (const injected of [{ id: bob }, { userId: bob }, { name: "BoB" }])
        assert.equal((await request(other, "password", "PUT", { ...update, ...injected })).status, 400);
      assert.equal((await request({ ...other, id: bob }, "password", "PUT", update)).status, 401);
      assert.deepEqual(await db.collection("users").findOne({ _id: new ObjectId(owner) }), ownerBefore);
      const stale = structuredClone(other);
      const changed = await request(other, "password", "PUT", update);
      assert.equal(changed.status, 200);
      assert.deepEqual(changed.body, { ok: true });
      assert.equal(changed.cookies.get(cookieName)?.value, "");
      assert.equal(Number(changed.cookies.get(cookieName)?.expires), 0);
      assert.equal(await db.collection("sessions").countDocuments({ userId: new ObjectId(owner) }), 0);
      for (const previous of [stale, third, expired, other])
        assert.equal((await request(previous, "dashboard")).status, 401);
      assert.equal((await request(stale, "password", "PUT", update)).status, 401);
      assert.equal((await devices.findOne({ endpoint: second.endpoint }))?.active, false);
      assert.deepEqual(await db.collection("users").findOne({ _id: new ObjectId(bob) }), bobBefore);
      assert.deepEqual(await subs.find({}).toArray(), savedSubs);
      assert.deepEqual(await history.find({}).toArray(), savedHistory);
      assert.equal((await login(other, owner)).status, 401);
      assert.equal((await login(other, owner, fresh.trim())).status, 401);
      assert.equal((await login(other, owner, fresh)).status, 200);
      assert.equal((await login(browser(), bob)).status, 200);
    },
  );
  await t.test("registration enforces five characters and login retains legacy short passwords", async () => {
    const guest = browser();
    assert.equal((await request(guest, "register", "POST", { name: "Short", password: "abcd" })).status, 400);
    const created = await request(guest, "register", "POST", { name: "Five", password: "abcde" });
    assert.equal(created.status, 201);
    assert.equal((await login(guest, created.body.id, "abcde")).status, 200);
    // Remove only this disposable fixture to preserve the capacity test below.
    await db.collection("sessions").deleteMany({ userId: new ObjectId(created.body.id) });
    await db.collection("users").deleteOne({ _id: new ObjectId(created.body.id) });
    await db.collection<{ _id: string; count: number }>("appState").updateOne({ _id: "accounts-v1" }, { $inc: { count: -1 } });
    const { hashPassword } = await import("../lib/auth");
    const legacy = await db.collection("users").insertOne({
      name: "Legacy", normalizedName: "legacy", passwordHash: await hashPassword("old"),
      version: 1, createdAt: new Date(), updatedAt: new Date(),
    });
    assert.equal((await login(browser(), String(legacy.insertedId), "old")).status, 200);
    await db.collection("sessions").deleteMany({ userId: legacy.insertedId });
    await db.collection("users").deleteOne({ _id: legacy.insertedId });
  });
  await t.test(
    "concurrent signups cannot exceed capacity, persistent throttles survive requests",
    async (check) => {
      // Keep this check in one rate-limit bucket and independent of earlier requests.
      const clock = Date.now();
      check.mock.method(Date, "now", () => clock);
      const attempts = await Promise.all(["C", "D", "E", "F", "G"].map(signup));
      assert.equal(attempts.filter((x) => x.status === 201).length, 3);
      assert.equal(await db.collection("users").countDocuments(), 5);
      for (let i = 0; i < 12; i++) await signup("  ");
      assert.equal((await signup("extra")).status, 429);
      const guest = browser();
      for (let i = 0; i < 12; i++) await login(guest, bob, "bad");
      assert.equal((await login(guest, bob, "bad")).status, 429);
    },
  );
  await t.test(
    "concurrent claims, abandoned leases and retry cap",
    async () => {
      const key = {
          userId: new ObjectId(owner),
          subscriptionId: original,
          deviceId,
          renewal: "2099-01-09",
        },
        now = new Date();
      const stored = await subs.findOne({ _id: original });
      const run = (delay: number) =>
        claim(db, { ...reminder, _id: original, userId: new ObjectId(owner),
          reminderActiveFrom: stored?.reminderActiveFrom }, key,
          [{ renewal: key.renewal, reminder: "2099-01-07", days: 0 }], new Date(+now + delay));
      assert.equal(
        (await Promise.all(Array.from({ length: 8 }, () => run(0)))).filter(
          Boolean,
        ).length,
        1,
      );
      assert.ok(await run(91000));
      assert.ok(await run(182000));
      assert.equal(await run(273000), null);
      assert.equal((await db.collection<Delivery>(ledgerName).findOne({ _id: scheduledDeliveryId(key, "2099-01-07") }))?.attempts, 3);
    },
  );
});
