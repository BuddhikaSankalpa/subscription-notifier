import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { NextRequest } from "next/server";
import push from "web-push";
import { api, bounded } from "../app/client";
import { POST } from "../app/api/[action]/route";
import { cookieName, issue } from "../lib/auth";

test("test requests require explicit acceptance and hide raw error bodies", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch");
  for (const [response, expected] of [
    [new Response(null, { status: 401 }), /Sign in again/],
    [new Response(null, { status: 302 }), /Sign in again/],
    [new Response("<html>login</html>"), /Unexpected/],
    [Response.json({ ok: false }), /Unexpected/],
    [
      Response.json({ error: "private endpoint" }, { status: 410 }),
      /expired\. Disable/,
    ],
    [
      new Response("{", { headers: { "Content-Type": "application/json" } }),
      /Unexpected/,
    ],
  ] as const) {
    fetchMock.mock.mockImplementationOnce(async () => response);
    await assert.rejects(api("test", "POST", {}), expected);
  }
  fetchMock.mock.mockImplementationOnce(async () =>
    Response.json({ ok: true }),
  );
  assert.deepEqual(await api("test", "POST", {}), { ok: true });
});

test("a stalled request is aborted and reports a timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal: AbortSignal | null | undefined;
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
    signal = init.signal;
    return new Promise(() => {});
  });
  const pending = api("test", "POST", {});
  t.mock.timers.tick(15000);
  await assert.rejects(pending, /timed out/);
  assert.equal(signal?.aborted, true);
});

test("a stalled worker cannot leave the UI waiting forever", async () => {
  await assert.rejects(
    bounded(new Promise(() => {}), "Activation timed out", 5),
    /timed out/,
  );
});

test("test targets the authenticated active record and handles rejection safely", async (t) => {
  const origin = "https://example.invalid";
  const pair = push.generateVAPIDKeys();
  Object.assign(process.env, {
    APP_ORIGIN: origin,
    APP_PASSWORD: crypto.randomUUID(),
    AUTH_SECRET: crypto.randomUUID(),
    VAPID_SUBJECT: "mailto:test@example.invalid",
    VAPID_PRIVATE_KEY: pair.privateKey,
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: pair.publicKey,
  });
  const ref = {
    deviceId: crypto.randomUUID(),
    endpoint: "https://web.push.apple.com/test",
  };
  const record = {
    ...ref,
    _id: "record",
    keys: { auth: "stored", p256dh: "stored" },
  };
  const updates: unknown[] = [];
  const devices = {
    findOne(query: typeof ref) {
      if (query.endpoint !== ref.endpoint) return null;
      assert.deepEqual(query, { ...ref, active: true, expired: { $ne: true } });
      return record;
    },
    updateOne(filter: unknown, changes: unknown) {
      updates.push({ filter, changes });
    },
  };
  const cache = globalThis as typeof globalThis & { alertMongo?: unknown };
  cache.alertMongo = Promise.resolve({ db: { collection: () => devices } });
  t.after(() => {
    delete cache.alertMongo;
  });
  const send = t.mock.method(
    push,
    "sendNotification",
    async (target: unknown) => {
      assert.deepEqual(target, { endpoint: ref.endpoint, keys: record.keys });
      return { statusCode: 201 };
    },
  );
  const call = (body: unknown, source = origin) =>
    POST(
      new NextRequest(origin + "/api/test", {
        method: "POST",
        headers: { origin: source, cookie: cookieName + "=" + issue() },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ action: "test" }) },
    );
  assert.equal((await call(ref, "https://other.invalid")).status, 403);
  assert.equal((await call({ deviceId: ref.deviceId })).status, 400);
  assert.equal(
    (await call({ ...ref, endpoint: ref.endpoint + "2" })).status,
    404,
  );
  assert.equal(send.mock.callCount(), 0);
  assert.deepEqual(await (await call(ref)).json(), { ok: true });
  process.env.VAPID_SUBJECT = "";
  assert.equal((await (await call(ref)).json()).code, "missing_subject");
  process.env.VAPID_SUBJECT = "mailto:test@example.invalid";
  process.env.VAPID_PRIVATE_KEY = push.generateVAPIDKeys().privateKey;
  assert.equal((await call(ref)).status, 500);
  assert.equal(send.mock.callCount(), 1);
  process.env.VAPID_PRIVATE_KEY = pair.privateKey;
  send.mock.mockImplementationOnce(async () => {
    throw { statusCode: 410, body: ref.endpoint };
  });
  const expired = await call(ref);
  assert.equal(expired.status, 410);
  assert.ok(!(await expired.text()).includes(ref.endpoint));
  assert.equal(updates.length, 1);
  assert.partialDeepStrictEqual(updates[0], {
    filter: { _id: record._id, endpoint: ref.endpoint },
    changes: { $set: { active: false, expired: true } },
  });
});

test("worker keeps the push event alive until showNotification resolves", () => {
  const done = Promise.resolve();
  let handler: (event: unknown) => void;
  let waited: unknown;
  runInNewContext(readFileSync("public/sw.js", "utf8"), {
    URL,
    self: {
      location: { origin: "https://example.invalid" },
      addEventListener(name: string, fn: typeof handler) {
        if (name === "push") handler = fn;
      },
      registration: {
        showNotification(title: string) {
          assert.equal(title, "Test");
          return done;
        },
      },
    },
  });
  handler!({
    data: { json: () => ({ title: "Test" }) },
    waitUntil(p: unknown) {
      waited = p;
    },
  });
  assert.equal(waited, done);
});
