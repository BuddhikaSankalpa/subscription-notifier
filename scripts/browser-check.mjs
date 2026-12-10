// Run after a production build. All test data lives in a disposable replica set.
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { chromium } from "playwright-core";
import { randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { setTimeout as pause } from "node:timers/promises";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const replica = await MongoMemoryReplSet.create({
  replSet: { count: 1, ip: "127.0.0.1" },
});
let server, browser;
const folder = mkdtempSync(join(tmpdir(), "subscription-fixture-"));
const file = join(folder, ".env.local");
try {
  const port = "31872",
    origin = "http://127.0.0.1:" + port;
  const password = randomUUID(),
    fresh = randomUUID();
  const env = {
    ...process.env,
    MONGODB_URI: replica.getUri(),
    MONGODB_DB_NAME: "fixture",
    APP_ORIGIN: origin,
    AUTH_SECRET: randomUUID(),
    CRON_SECRET: randomUUID(),
    NODE_ENV: "production",
    VAPID_SUBJECT: "",
    VAPID_PRIVATE_KEY: "",
  };
  delete env.APP_PASSWORD;
  delete env.__NEXT_PROCESSED_ENV;
  writeFileSync(
    file,
    "MONGODB_URI=" +
      env.MONGODB_URI +
      "\nMONGODB_DB_NAME=fixture\nAPP_PASSWORD=" +
      password +
      "\n",
    { mode: 0o600 },
  );
  for (const [mode, expected] of [
    ["--dry-run", "dry run"],
    ["--apply", "migration complete"],
    ["--apply", "already migrated"],
  ]) {
    const migrationEnv = { ...env };
    delete migrationEnv.MONGODB_URI;
    delete migrationEnv.MONGODB_DB_NAME;
    const output = execFileSync(
      process.execPath,
      [
        "--conditions=react-server",
        "--import",
        import.meta.resolve("tsx"),
        resolve("scripts/migrate.ts"),
        mode,
        "--owner",
        "Fixture Owner",
      ],
      { cwd: folder, env: migrationEnv, encoding: "utf8" },
    );
    assert.ok(output.includes(expected) && !output.includes(password));
  }
  console.log("Fixture CLI dry run, apply and repeat passed.");
  server = spawn(
    process.execPath,
    [
      require.resolve("next/dist/bin/next"),
      "start",
      "-H",
      "127.0.0.1",
      "-p",
      port,
    ],
    { env, stdio: "ignore", windowsHide: true },
  );
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error("Test server could not start");
    const res = await fetch(origin + "/api/accounts").catch(() => null);
    if (res?.ok) {
      const { accounts } = await res.json();
      assert.ok(
        accounts.length === 1 && accounts[0].name === "Fixture Owner",
        "Unexpected test database",
      );
      break;
    }
    if (i === 99) throw Error("Test server timed out");
    await pause(150);
  }
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({
    viewport: { width: 375, height: 812 },
    colorScheme: "dark",
    permissions: [],
  });
  page.setDefaultTimeout(10000);
  const click = async (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const fill = async (name, value) =>
    page.locator('input[name="' + name + '"]').fill(value);
  const see = async (text) =>
    page.getByText(text, { exact: true }).first().waitFor();
  const fits = async () =>
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "Mobile overflow",
    );
  await page.goto(origin);
  await see("Fixture Owner");
  await fits();
  await click("＋ Create account");
  await fill("name", "Mobile Test");
  await fill("password", password);
  await click("Show Password");
  await click("Hide Password");
  await click("Create account");
  await see("Account created. Sign in to get started.");
  await fill("password", password);
  await click("Unlock dashboard");
  await see("No subscriptions yet. Add one to track its next renewal.");
  await fits();
  await click("Account settings");
  await fits();
  await fill("name", "Updated Account");
  await click("Save name");
  await see("Name updated.");
  await fill("current", password);
  await fill("password", fresh);
  await fill("confirm", fresh);
  await click("Change password");
  await see("Password changed. Sign in with your new password.");
  await fill("password", fresh);
  await click("Unlock dashboard");
  await see("Updated Account");
  await click("Switch account / Log out");
  await see("Choose an account");
  await see("Updated Account");
  await page.getByText("Fixture Owner", { exact: true }).click();
  await fill("password", password);
  await click("Unlock dashboard");
  await see("Renewal calendar");
  await fits();
  console.log(
    "Mobile selection, registration, login, settings, password, switching and layout passed.",
  );
} finally {
  server?.kill();
  await browser?.close();
  await replica.stop();
  unlinkSync(file);
  rmdirSync(folder);
}
