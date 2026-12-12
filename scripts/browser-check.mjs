// Run after a production build. All test data lives in a disposable replica set.
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { chromium } from "playwright-core";
import { randomUUID, randomBytes } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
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
    fresh = " a b ";
  const env = {
    ...process.env,
    MONGODB_URI: replica.getUri(),
    MONGODB_DB_NAME: "fixture",
    APP_ORIGIN: origin,
    AUTH_SECRET: randomUUID(),
    PRIVATE_DETAILS_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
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
  for (const [mode, expected] of [["--dry-run", "dry run"], ["--apply", "migration complete"], ["--apply", "already migrated"]]) {
    const migrationEnv = { ...env };
    delete migrationEnv.MONGODB_URI;
    delete migrationEnv.MONGODB_DB_NAME;
    const output = execFileSync(process.execPath, ["--conditions=react-server", "--import",
      import.meta.resolve("tsx"), resolve("scripts/migrate-reminders.ts"), mode],
      { cwd: folder, env: migrationEnv, encoding: "utf8", windowsHide: true });
    assert.ok(output.includes(expected));
  }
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
    hasTouch: true,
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
  const accountTrigger = page.getByRole("button", { name: /^Account menu(?: for .+)?$/ });
  const accountAction = async name => {
    await accountTrigger.click();
    await page.getByRole("menuitem", { name, exact: true }).click();
    assert.equal(await page.getByRole("menu").count(), 0);
  };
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
  await accountAction("Account settings");
  const longName = "AlexandriaMontgomeryDeSilvaFernandoJunior".slice(0, 40);
  assert.equal(longName.length, 40);
  await fill("name", longName);
  await click("Save name");
  await see("Name updated.");
  await click("← Back to dashboard");
  await accountTrigger.waitFor();
  mkdirSync("test-results", { recursive: true });
  for (const width of [320, 375, 390, 1280]) {
    await page.setViewportSize({ width, height: width < 600 ? 812 : 900 });
    await fits();
    const header = page.locator(".dashboard-header"), brand = header.locator(".brand");
    const headerBox = await header.boundingBox(), brandBox = await brand.boundingBox(), buttonBox = await accountTrigger.boundingBox();
    assert.ok(headerBox.height <= 60, "Header should fit on one compact row");
    assert.ok(buttonBox.width >= 44 && buttonBox.height >= 44, "Avatar touch target");
    assert.ok(Math.abs(brandBox.y + brandBox.height / 2 - buttonBox.y - buttonBox.height / 2) <= 1, "Brand/avatar alignment");
    assert.equal(await brand.locator("span").evaluate(el => el.scrollWidth <= el.clientWidth), true, "App title fits");
    assert.equal(await accountTrigger.locator(".account-avatar").innerText(), "A");
    assert.equal(await accountTrigger.locator(".account-trigger-name").isVisible(), width > 560);
    if (width > 560) assert.equal(await accountTrigger.locator(".account-trigger-name").evaluate(el => el.scrollWidth > el.clientWidth), true, "Long desktop name truncates");
    await accountTrigger.tap();
    assert.equal(await accountTrigger.getAttribute("aria-expanded"), "true");
    const menu = page.getByRole("menu", { name: "Account", exact: true });
    assert.equal(await menu.getAttribute("id"), await accountTrigger.getAttribute("aria-controls"));
    assert.equal(await menu.locator(".account-current-name").textContent(), longName);
    const box = await menu.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y + box.height <= page.viewportSize().height, "Menu stays in viewport");
    assert.equal(await menu.evaluate(el => getComputedStyle(el).backgroundColor), "rgb(25, 47, 38)");
    for (const item of await menu.getByRole("menuitem").all()) {
      const itemBox = await item.boundingBox();
      assert.ok(itemBox.width >= 44 && itemBox.height >= 44, "Menu touch target");
    }
    assert.equal(await menu.evaluate(el => el.contains(document.elementFromPoint(el.getBoundingClientRect().x + 20, el.getBoundingClientRect().y + 20))), true, "Menu appears above dashboard");
    await page.screenshot({ path: `test-results/account-menu-${width}.png` });
    await page.keyboard.press("Escape");
    assert.equal(await accountTrigger.getAttribute("aria-expanded"), "false");
    assert.equal(await accountTrigger.evaluate(el => el === document.activeElement), true, "Escape restores focus");
    await accountTrigger.tap();
    await brand.click();
    assert.equal(await accountTrigger.getAttribute("aria-expanded"), "false", "Outside click closes menu");
    await accountTrigger.tap();
    await accountTrigger.tap();
    assert.equal(await accountTrigger.getAttribute("aria-expanded"), "false", "Avatar toggles menu");
  }
  await page.setViewportSize({ width: 375, height: 812 });
  const settingsItem = page.getByRole("menuitem", { name: "Account settings", exact: true });
  const logoutItem = page.getByRole("menuitem", { name: "Switch account / Log out", exact: true });
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  await accountTrigger.focus();
  await page.keyboard.press("ArrowDown");
  assert.ok(await focused(settingsItem));
  assert.equal(await settingsItem.evaluate(el => getComputedStyle(el).outlineStyle), "solid", "Visible keyboard focus");
  await page.keyboard.press("ArrowDown"); assert.ok(await focused(logoutItem));
  await page.keyboard.press("ArrowDown"); assert.ok(await focused(settingsItem));
  await page.keyboard.press("ArrowUp"); assert.ok(await focused(logoutItem));
  await page.keyboard.press("Home"); assert.ok(await focused(settingsItem));
  await page.keyboard.press("End"); assert.ok(await focused(logoutItem));
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowUp"); assert.ok(await focused(logoutItem));
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter"); assert.ok(await focused(settingsItem));
  await page.keyboard.press("Shift+Tab");
  assert.equal(await accountTrigger.getAttribute("aria-expanded"), "false");
  assert.ok(await focused(accountTrigger));
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  assert.equal(await accountTrigger.getAttribute("aria-expanded"), "false");
  assert.ok(await focused(page.getByRole("button", { name: "Subscriptions", exact: true })), "Tab exits to app navigation");
  await accountTrigger.click();
  await page.getByRole("button", { name: "＋ Add subscription", exact: true }).focus();
  assert.equal(await accountTrigger.getAttribute("aria-expanded"), "false", "Outside focus closes menu");
  await page.emulateMedia({ colorScheme: "light" });
  await accountTrigger.click();
  assert.equal(await page.getByRole("menu").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(25, 47, 38)");
  await page.screenshot({ path: "test-results/account-menu-light-375.png" });
  await page.keyboard.press("Escape");
  await page.emulateMedia({ colorScheme: "dark" });
  console.log("Account header passed at 320, 375, 390 and 1280 px: long names, touch targets, viewport, keyboard, focus, dismissal and themes.");
  await click("＋ Add subscription");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Multi reminder fixture");
  await dialog.getByLabel("Monthly renewal day (1–31)", { exact: true }).fill("15");
  const offsets = dialog.getByLabel("Days before renewal (1–28)", { exact: true });
  await offsets.nth(0).fill("7");
  await click("+ Add reminder");
  await offsets.nth(1).fill("7");
  await click("Save subscription");
  await see("Remove duplicate reminder values.");
  await offsets.nth(1).fill("3");
  await click("+ Add reminder");
  assert.equal(await offsets.nth(2).evaluate(input => input.validity.valueMissing), true);
  await offsets.nth(2).fill("1.5");
  assert.equal(await offsets.nth(2).evaluate(input => input.validity.stepMismatch), true);
  await offsets.nth(2).fill("29");
  assert.equal(await offsets.nth(2).evaluate(input => input.validity.rangeOverflow), true);
  await offsets.nth(2).fill("1");
  await fits();
  const save = async () => {
    const response = page.waitForResponse(r => r.url().endsWith("/api/subscriptions") && ["POST", "PUT"].includes(r.request().method()));
    await click("Save subscription");
    const res = await response;
    assert.ok(res.ok());
    return res.request().postDataJSON();
  };
  const created = await save();
  assert.deepEqual(created.reminderValues, [1, 3, 7]);
  assert.equal(created.reminderMode, "days_before");
  assert.equal(created.reminderDaysBefore, undefined);
  await see("7, 3, 1 days before renewal");
  await click("Edit");
  assert.equal(await offsets.count(), 3);
  await dialog.getByLabel("Reminder type", { exact: true }).selectOption("month_dates");
  const dates = dialog.getByLabel("Alert date (1–31)", { exact: true });
  assert.equal(await dates.count(), 1);
  await dates.nth(0).fill("5");
  await click("+ Add reminder"); await dates.nth(1).fill("10");
  await click("+ Add reminder"); await dates.nth(2).fill("13");
  await click("+ Add reminder"); await click("Remove reminder 4");
  await fits();
  mkdirSync("test-results", { recursive: true });
  await page.screenshot({ path: "test-results/reminders-month-dates-mobile.png", fullPage: true });
  const edited = await save();
  assert.deepEqual(edited.data.reminderValues, [5, 10, 13]);
  assert.equal(edited.data.reminderMode, "month_dates");
  assert.equal(edited.data.reminderDaysBefore, undefined);
  await see("Monthly alerts: 5, 10, 13");
  await click("Edit");
  assert.equal(await dates.count(), 3);
  await dialog.getByLabel("Reminder type", { exact: true }).selectOption("days_before");
  assert.equal(await offsets.count(), 1);
  assert.equal(await offsets.nth(0).inputValue(), "2");
  const switched = await save();
  assert.deepEqual(switched.data.reminderValues, [2]);
  assert.equal(switched.data.reminderMode, "days_before");
  await see("2 days before renewal");
  await click("Edit"); await click("Cancel");
  console.log("Mobile Add/Edit, multiple values, validation, mode switching, hidden-value exclusion and layout passed.");
  await click("Private Details");
  await see("No private details yet. Add an entry to get started.");
  await click("Add detail");
  const privateDialog = page.getByRole("dialog");
  await privateDialog.getByLabel("Title", { exact: true }).fill("Private fixture 🔐");
  await click("Save detail");
  await see("Enter a title and at least one detail. Check the field length limits.");
  await privateDialog.getByLabel("Username / Email", { exact: true }).fill("fixture@example.invalid");
  const savedPassword = "  fixture 密碼  ";
  await privateDialog.locator('input[name="detailPassword"]').fill(savedPassword);
  await privateDialog.getByLabel("Notes", { exact: true }).fill("Line one\n<script>plain text</script>");
  await click("Save detail");
  await see("Private fixture 🔐");
  const privateCard = page.locator(".private-list article");
  assert.equal(await privateCard.count(), 1);
  assert.equal((await privateCard.innerText()).includes(savedPassword), false);
  await page.getByRole("searchbox").fill("not found"); await click("Search");
  await see("No matching details.");
  await page.getByRole("searchbox").fill("FIXTURE@EXAMPLE"); await click("Search");
  await privateCard.getByRole("button", { name: "View", exact: true }).click();
  const detailPassword = privateDialog.locator('input[name="detailPassword"]');
  await detailPassword.waitFor();
  assert.equal(await detailPassword.inputValue(), savedPassword);
  assert.equal(await detailPassword.getAttribute("type"), "password");
  assert.equal(await privateDialog.locator("script").count(), 0);
  await click("Show detail password"); assert.equal(await detailPassword.getAttribute("type"), "text");
  await click("Hide detail password"); assert.equal(await detailPassword.getAttribute("type"), "password");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await click("Copy password"); await see("Password copied.");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), savedPassword);
  await page.evaluate(() => { window.fixtureCopy = navigator.clipboard.writeText.bind(navigator.clipboard); navigator.clipboard.writeText = async () => { throw Error("fixture"); }; });
  await click("Copy password"); await see("Could not copy. Reveal the password and copy it manually.");
  await page.evaluate(() => { navigator.clipboard.writeText = window.fixtureCopy; delete window.fixtureCopy; });
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 850 }); await fits();
    await page.screenshot({ path: `test-results/private-details-${width}.png`, fullPage: true });
  }
  await click("Edit detail" );
  await privateDialog.getByLabel("Notes", { exact: true }).fill("Edited\nmultiline fixture");
  await click("Save detail"); await see("Private fixture 🔐");
  await privateCard.getByRole("button", { name: "View", exact: true }).click();
  await privateDialog.getByLabel("Notes", { exact: true }).waitFor();
  assert.equal(await privateDialog.getByLabel("Notes", { exact: true }).inputValue(), "Edited\nmultiline fixture");
  await click("Show detail password");
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }); document.dispatchEvent(new Event("visibilitychange")); });
  assert.equal(await page.locator('input[name="detailPassword"]').count(), 0);
  assert.equal(await privateCard.count(), 0);
  await page.evaluate(() => { delete document.visibilityState; document.dispatchEvent(new Event("visibilitychange")); });
  await see("Private fixture 🔐");
  // Hold an old-account response and switch away before releasing it.
  let releaseResponse, markHeld;
  const held = new Promise(resolve => { markHeld = resolve; });
  await page.route("**/api/private-details", async route => {
    const data = route.request().postDataJSON();
    if (data.operation !== "view") return route.continue();
    const response = await route.fetch();
    await new Promise(resolve => { releaseResponse = resolve; markHeld(); });
    await route.fulfill({ response }).catch(() => {});
  });
  await privateCard.getByRole("button", { name: "View", exact: true }).click();
  await held;
  await click("Close" );
  await accountAction("Switch account / Log out");
  releaseResponse();
  await page.unroute("**/api/private-details");
  await see("Choose an account");
  await page.getByText("Fixture Owner", { exact: true }).click();
  await fill("password", password); await click("Unlock dashboard");
  await see("Renewal calendar"); await click("Private Details");
  await see("No private details yet. Add an entry to get started.");
  assert.equal(await page.getByText("Private fixture 🔐", { exact: true }).count(), 0);
  assert.equal(await page.locator('input[name="detailPassword"]').count(), 0);
  await accountAction("Switch account / Log out");
  await see("Choose an account"); await page.getByText(longName, { exact: true }).click();
  await fill("password", password); await click("Unlock dashboard"); await see("Renewal calendar");
  await click("Private Details"); await see("Private fixture 🔐");
  await privateCard.getByRole("button", { name: "Delete", exact: true }).click();
  await click("Cancel"); assert.equal(await privateCard.count(), 1);
  await privateCard.getByRole("button", { name: "Delete", exact: true }).click();
  await click("Confirm delete"); await see("No private details yet. Add an entry to get started.");
  await page.setViewportSize({ width: 375, height: 812 });
  await click("Subscriptions"); await see("Renewal calendar");
  console.log("Private Details mobile/desktop CRUD, search, masking, copy success/failure, background clearing and delayed-response account isolation passed.");
  await accountAction("Account settings");
  await fits();
  await fill("name", "Updated Account");
  await click("Save name");
  await see("Name updated.");
  assert.equal(await page.locator('input[name="current"]').count(), 0);
  assert.equal(await page.getByRole("button", { name: "Show Current password", exact: true }).count(), 0);
  assert.equal(await page.locator('input[name="password"]').getAttribute("minlength"), "5");
  assert.equal(await page.locator('input[name="password"]').getAttribute("maxlength"), "256");
  await fill("password", "abcd");
  await fill("confirm", "abcd");
  assert.equal(await page.locator('input[name="password"]').evaluate(input => input.validity.tooShort), true);
  await fill("password", fresh);
  await fill("confirm", "wrong");
  await click("Show New password");
  await click("Hide New password");
  await click("Show Confirm new password");
  await click("Hide Confirm new password");
  await click("Change password");
  await see("New passwords do not match.");
  await fill("password", fresh);
  await fill("confirm", fresh);
  await click("Change password");
  await see("Password changed. Sign in with your new password.");
  await see("After signing in, re-enable notifications on this device in the Notifications panel.");
  await fill("password", fresh);
  await click("Unlock dashboard");
  await page.getByRole("button", { name: "Account menu for Updated Account", exact: true }).waitFor();
  await accountAction("Switch account / Log out");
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
