import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { api } from "../app/client";

test("Private Details requests use bodies/no-store and propagate cancellation", async t => {
  const outer = new AbortController();
  let signal: AbortSignal | null | undefined;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(url, "/api/private-details");
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.body, JSON.stringify({ operation: "list", search: "private fixture query" }));
    signal = init?.signal;
    return new Promise<Response>((_resolve, reject) => signal?.addEventListener("abort", () => reject(Error("cancelled")), { once: true }));
  });
  const pending = api("private-details", "POST", { operation: "list", search: "private fixture query" }, "fixture", outer.signal);
  outer.abort();
  await assert.rejects(pending);
  assert.equal(signal?.aborted, true);
});

test("authentication failures clear transient private state before navigation", async t => {
  const order: string[] = [];
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    dispatchEvent(event: Event) { order.push(event.type); },
  } });
  Object.defineProperty(globalThis, "location", { configurable: true, value: {
    replace() { order.push("navigate"); },
  } });
  t.after(() => {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window");
    if (oldLocation) Object.defineProperty(globalThis, "location", oldLocation); else Reflect.deleteProperty(globalThis, "location");
  });
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 401 }));
  await assert.rejects(api("private-details", "POST", { operation: "list", search: "" }, "fixture"));
  assert.deepEqual(order, ["private-details-clear", "navigate"]);
  order.length = 0;
  let deliver!: (response: Response) => void;
  t.mock.method(globalThis, "fetch", async () => new Promise<Response>(resolve => { deliver = resolve; }));
  const controller = new AbortController();
  const pending = api("private-details", "POST", { operation: "list", search: "" }, "fixture", controller.signal);
  controller.abort();
  deliver(new Response(null, { status: 401 }));
  await assert.rejects(pending, /cancelled/);
  assert.deepEqual(order, []);
});

test("Private Details has no browser persistence or raw HTML rendering", () => {
  const source = readFileSync("app/private-details.tsx", "utf8");
  assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|dangerouslySetInnerHTML|console\./);
});
