import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { MongoClient, ObjectId } from "mongodb";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { NextRequest } from "next/server";
import { GET as handler } from "../app/api/[action]/route";
import { migrate } from "../lib/migration";
import { digest, cookieName } from "../lib/auth";
import { encryptDetail, decryptDetail, privateKey, type EncryptedDetail } from "../lib/private-crypto";
import { privateContent, privateBodyLimit } from "../lib/private-input";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { runInNewContext } from "node:vm";

const content = {
  title: "Dialog connection 🔐", username: "සිංහල@example.invalid",
  password: "  exact\t秘密 password  ", notes: "First line\nසිංහල and Unicode\n<script>plain text</script>",
};
const key = randomBytes(32).toString("base64");
test("Private Details encryption and isolated authenticated APIs", async t => {
  process.env.PRIVATE_DETAILS_ENCRYPTION_KEY = key;
  await t.test("all fields round trip unchanged; every write has a fresh IV and no plaintext fields", () => {
    const userId = new ObjectId(), _id = new ObjectId(), now = new Date();
    const first = encryptDetail(content, userId, _id), second = encryptDetail(content, userId, _id);
    assert.notEqual(first.iv, second.iv);
    assert.equal(Buffer.from(first.iv, "base64").length, 12);
    assert.equal(Buffer.from(first.authTag, "base64").length, 16);
    const record = { _id, userId, ...first, createdAt: now, updatedAt: now };
    assert.deepEqual(decryptDetail(record, userId, _id), content);
    assert.deepEqual(Object.keys(first).sort(), ["authTag", "ciphertext", "encryptionVersion", "iv", "keyId"].sort());
    for (const value of Object.values(content)) assert.equal(JSON.stringify(record).includes(value), false);
    for (const field of ["ciphertext", "authTag", "iv"] as const) {
      const bytes = Buffer.from(record[field], "base64"); bytes[0] ^= 1;
      assert.throws(() => decryptDetail({ ...record, [field]: bytes.toString("base64") }, userId, _id), /unavailable/);
    }
    for (const changed of [{ encryptionVersion: 2 }, { keyId: "unknown" }, { userId: new ObjectId() }, { _id: new ObjectId() }]) {
      const moved = { ...record, ...changed };
      assert.throws(() => decryptDetail(moved, moved.userId, moved._id), /unavailable/);
    }
    assert.throws(() => decryptDetail(record, new ObjectId(), _id), /unavailable/);
    process.env.PRIVATE_DETAILS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    assert.throws(() => decryptDetail(record, userId, _id), /unavailable/);
    for (const malformed of ["", "abc", " "+key, key+"\n", randomBytes(31).toString("base64"), key.replace(/=$/, "")]) {
      process.env.PRIVATE_DETAILS_ENCRYPTION_KEY = malformed;
      assert.throws(privateKey, /unavailable/);
      assert.throws(() => encryptDetail(content, userId, _id), /unavailable/);
    }
    delete process.env.PRIVATE_DETAILS_ENCRYPTION_KEY;
    assert.throws(privateKey, /unavailable/);
    process.env.PRIVATE_DETAILS_ENCRYPTION_KEY = key;
    assert.equal(privateContent.safeParse({ ...content, title: " " }).success, false);
    assert.equal(privateContent.safeParse({ title: "Title", username: "", password: "", notes: " " }).success, false);
    assert.equal(privateContent.safeParse({ ...content, password: "x".repeat(2049) }).success, false);
  });
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1, ip: "127.0.0.1" } });
  const client = await MongoClient.connect(replica.getUri()), db = client.db("private_fixture");
  const cache = globalThis as typeof globalThis & { alertMongo?: unknown };
  cache.alertMongo = Promise.resolve({ db, client });
  t.after(async () => { delete cache.alertMongo; await client.close(); await replica.stop(); });
  const origin = "https://private-fixture.invalid";
  process.env.APP_ORIGIN = origin; process.env.AUTH_SECRET = randomBytes(32).toString("hex");
  await migrate(db, "First", "first-password", true);
  type Browser = { id: string; cookies: Record<string, string> };
  const browser = (): Browser => ({ id: "", cookies: {} });
  async function call(b: Browser, action: string, data?: unknown, method = "POST", source = origin, raw?: string) {
    const response = await handler(new NextRequest(origin + "/api/" + action, {
      method, headers: { origin: source, "content-type": "application/json", "x-account": b.id,
        cookie: Object.entries(b.cookies).map(([k,v]) => `${k}=${v}`).join("; ") },
      body: method === "GET" ? undefined : raw ?? JSON.stringify(data),
    }), { params: Promise.resolve({ action }) });
    assert.match(response.headers.get("cache-control") || "", /no-store/);
    for (const c of response.cookies.getAll()) b.cookies[c.name] = c.value;
    return { status: response.status, body: await response.json() };
  }
  const a = browser(), b = browser();
  a.id = String((await db.collection("users").findOne())!._id);
  b.id = (await call(b, "register", { name: "Second", password: "second-password" })).body.id;
  assert.equal((await call(a, "login", { id: a.id, password: "first-password" })).status, 200);
  assert.equal((await call(b, "login", { id: b.id, password: "second-password" })).status, 200);
  const privateCall = (owner: Browser, data: unknown) => call(owner, "private-details", data);
  let id = "";
  await t.test("authenticated CRUD, minimal lists, encrypted documents, and scoped search", async () => {
    const created = await privateCall(a, { operation: "create", content });
    assert.equal(created.status, 200); id = created.body.id;
    const records = db.collection<EncryptedDetail>("privateDetails");
    const stored = (await records.findOne({ _id: new ObjectId(id) }))!;
    assert.deepEqual(Object.keys(stored).sort(), ["_id", "userId", "encryptionVersion", "keyId", "iv", "authTag", "ciphertext", "createdAt", "updatedAt"].sort());
    for (const value of Object.values(content)) assert.equal(JSON.stringify(stored).includes(value), false);
    assert.deepEqual((await privateCall(a, { operation: "view", id })).body.content, content);
    const summary = { id, title: content.title, username: content.username };
    for (const search of ["", "DIALOG", "සිංහල"]) assert.deepEqual((await privateCall(a, { operation: "list", search })).body, { items: [summary] });
    assert.deepEqual((await privateCall(a, { operation: "list", search: "First line" })).body, { items: [] });
    assert.deepEqual((await privateCall(b, { operation: "list", search: "" })).body, { items: [] });
    const edit = { ...content, notes: "Updated\nplain text", password: " \t unchanged spaces \n" };
    assert.equal((await privateCall(a, { operation: "edit", id, content: edit })).status, 200);
    const edited = (await records.findOne({ _id: new ObjectId(id) }))!;
    assert.notEqual(edited.iv, stored.iv);
    assert.deepEqual((await privateCall(a, { operation: "view", id })).body.content, edit);
    assert.ok((await records.indexes()).some(index => index.key.userId === 1 && index.key.updatedAt === -1));
    const accountList = await call(browser(), "accounts", undefined, "GET");
    assert.ok(accountList.body.accounts.every((account: object) => Object.keys(account).sort().join(",") === "id,name"));
  });
  await t.test("ownership, validation, origin, size, and entry limits fail closed", async () => {
    for (const operation of ["view", "edit", "delete"]) {
      const data = { operation, id, ...(operation === "edit" ? { content } : {}) };
      assert.equal((await privateCall(b, data)).status, 404);
      assert.equal((await privateCall(browser(), data)).status, 401);
    }
    assert.equal((await privateCall({ ...a, id: b.id }, { operation: "view", id })).status, 401);
    assert.equal((await privateCall(a, { operation: "create", content, userId: b.id })).status, 400);
    assert.equal((await privateCall(a, { operation: "view", id: "invalid" })).status, 400);
    assert.equal((await privateCall(a, { operation: "create", content: { ...content, password: "x".repeat(2049) } })).status, 400);
    assert.equal((await call(a, "private-details", { operation: "list", search: "" }, "POST", "https://other.invalid")).status, 403);
    assert.equal((await call(a, "private-details", undefined, "GET")).status, 405);
    assert.equal((await call(a, "private-details", {}, "POST", origin, "x".repeat(privateBodyLimit + 1))).status, 413);
    await db.collection<{ _id: ObjectId; count: number }>("privateDetailsLimits").updateOne({ _id: new ObjectId(a.id) }, { $set: { count: 100 } });
    assert.equal((await privateCall(a, { operation: "create", content })).status, 409);
    await db.collection<{ _id: ObjectId; count: number }>("privateDetailsLimits").updateOne({ _id: new ObjectId(a.id) }, { $set: { count: 1 } });
  });
  await t.test("missing/wrong keys and tampered records return sanitized failures; subscriptions stay available", async () => {
    delete process.env.PRIVATE_DETAILS_ENCRYPTION_KEY;
    assert.equal((await privateCall(a, { operation: "list", search: "" })).status, 503);
    assert.equal((await call(a, "dashboard", undefined, "GET")).status, 200);
    process.env.PRIVATE_DETAILS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    for (const operation of ["view", "edit", "delete"]) {
      const response = await privateCall(a, { operation, id, ...(operation === "edit" ? { content } : {}) });
      assert.equal(response.status, 503);
      for (const secret of [content.title, content.password, process.env.PRIVATE_DETAILS_ENCRYPTION_KEY]) assert.equal(JSON.stringify(response.body).includes(secret), false);
    }
    process.env.PRIVATE_DETAILS_ENCRYPTION_KEY = key;
    const records = db.collection<EncryptedDetail>("privateDetails"), stored = (await records.findOne({ _id: new ObjectId(id) }))!;
    await records.updateOne({ _id: stored._id }, { $set: { authTag: randomBytes(16).toString("base64") } });
    assert.equal((await privateCall(a, { operation: "view", id })).status, 503);
    assert.equal((await privateCall(a, { operation: "list", search: "" })).status, 503);
    await records.replaceOne({ _id: stored._id }, stored);
  });
  await t.test("delete confirmation endpoint, expired and revoked sessions", async () => {
    assert.equal((await privateCall(a, { operation: "delete", id })).status, 200);
    assert.equal(await db.collection("privateDetails").countDocuments(), 0);
    assert.equal((await privateCall(a, { operation: "view", id })).status, 404);
    const stale = structuredClone(a);
    assert.equal((await call(a, "logout", {})).status, 200);
    for (const data of [{ operation: "list", search: "" }, { operation: "create", content }]) assert.equal((await privateCall(stale, data)).status, 401);
    await db.collection<{ _id: string; expiresAt: Date }>("sessions").updateOne({ _id: digest(b.cookies[cookieName]) }, { $set: { expiresAt: new Date(0) } });
    assert.equal((await privateCall(b, { operation: "create", content })).status, 401);
  });
});

test("network-only service worker cannot cache private pages or API responses", () => {
  const registered: string[] = [];
  runInNewContext(readFileSync("public/sw.js", "utf8"), {
    URL, self: { location: { origin: "https://fixture.invalid" }, addEventListener(name: string) { registered.push(name); } },
    caches: new Proxy({}, { get() { throw Error("Persistent cache access forbidden"); } }),
  });
  assert.equal(registered.includes("fetch"), false);
});

test("explicit local key setup generates once and preserves all existing values", () => {
  const folder = mkdtempSync(join(tmpdir(), "private-key-fixture-"));
  const script = resolve("scripts/setup-private-details.mjs"), env = { ...process.env };
  delete env.PRIVATE_DETAILS_ENCRYPTION_KEY;
  try {
    writeFileSync(join(folder, ".env.local"), "AUTH_SECRET='fixture unchanged'\n");
    const run = () => execFileSync(process.execPath, [script], { cwd: folder, env, encoding: "utf8", windowsHide: true });
    const first = run(), file = readFileSync(join(folder, ".env.local"), "utf8");
    assert.match(file, /AUTH_SECRET='fixture unchanged'/);
    const generated = file.match(/PRIVATE_DETAILS_ENCRYPTION_KEY='([^']+)'/)![1];
    assert.equal(Buffer.from(generated, "base64").length, 32);
    assert.equal(first.includes(generated), false);
    assert.match(run(), /preserved/);
    assert.equal(readFileSync(join(folder, ".env.local"), "utf8"), file);
    writeFileSync(join(folder, ".env.local"), "PRIVATE_DETAILS_ENCRYPTION_KEY='invalid'\n");
    assert.throws(run);
    assert.equal(readFileSync(join(folder, ".env.local"), "utf8"), "PRIVATE_DETAILS_ENCRYPTION_KEY='invalid'\n");
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
