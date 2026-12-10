import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { api, bounded } from "../app/client";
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
