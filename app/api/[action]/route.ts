import { NextRequest, NextResponse } from "next/server";
import { ObjectId, MongoServerError } from "mongodb";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  authenticate,
  cookieName,
  installCookie,
  installationId,
  digest,
  issue,
  lifetime,
  originAllowed,
  Problem,
  register,
  revoke,
  users,
  throttle,
  verifyPassword,
  hashPassword,
  names,
  withLogin,
} from "@/lib/auth";
import { database, setup, setupId } from "@/lib/db";
import { syncDevice } from "@/lib/devices";
import { localDate, schedule, type Schedule } from "@/lib/dates";
import { readReminders } from "@/lib/reminders";
import { newSubscription, updateSubscription } from "@/lib/subscriptions";
import { subscription, device, id } from "@/lib/input";
import { scheduler, ledgerName, reminderSetupId, type Delivery } from "@/lib/scheduler";
import { sendPush } from "@/lib/push";
import { newPassword, passwordChange } from "@/lib/password";
import { privateDetails } from "@/lib/private-details";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Params = { params: Promise<{ action: string }> };
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const error = (message: string, status: number) =>
  reply({ error: message }, status);

const cookie = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/",
};
const password = z.string().min(1).max(1024);
async function handle(req: NextRequest, ctx: Params) {
  const { action } = await ctx.params,
    method = req.method;
  const token = req.cookies.get(cookieName)?.value;
  const open = ["accounts", "login", "register"].includes(action);
  if (!open && action !== "session" && !token)
    return error("Sign in required.", 401);
  if (method !== "GET" && !originAllowed(req))
    return error("Origin mismatch. Check APP_ORIGIN.", 403);
  try {
    const db = await database();
    const migration = await setup(db).findOne({ _id: setupId });
    if (!migration)
      return error("Setup required. Account migration has not finished.", 503);
    if (action === "accounts" && method === "GET") {
      const list = await users(db)
        .find({}, { projection: { name: 1 } })
        .sort({ createdAt: 1 })
        .toArray();
      return reply({
        accounts: list.map(({ _id, name }) => ({ id: String(_id), name })),
      });
    }
    const deviceCookie = installationId(req.cookies.get(installCookie)?.value);
    const auth =
      token && deviceCookie
        ? await authenticate(db, token, deviceCookie)
        : null;
    if (action === "session" && method === "GET")
      return reply({ id: auth ? String(auth.user._id) : null });
    if ((action === "login" || action === "register") && method === "POST") {
      if (auth) return error("Switch accounts or log out first.", 409);
      // A bounded set of buckets prevents bypass by inventing account IDs.
      if (action === "register") {
        await throttle(db, "register");
        const body = z
          .object({ name: z.string(), password: newPassword })
          .strict()
          .parse(await req.json());
        if (migration.count >= 5)
          return error("All five accounts are in use.", 409);
        const created = await register(db, body.name, body.password);
        return reply({ id: created }, 201);
      }
      const body = z
        .object({
          id,
          password,
          existingPush: device
            .omit({ deviceId: true })
            .strict()
            .optional()
            .catch(undefined),
        })
        .strict()
        .parse(await req.json());
      const found = await users(db).findOne({ _id: new ObjectId(body.id) });
      if (!found) return error("Select an existing account.", 400);
      await throttle(db, "login-" + found._id);
      if (!(await verifyPassword(body.password, found.passwordHash)))
        return error("Incorrect password.", 401);
      const installation = deviceCookie ?? randomUUID();
      const sessionToken = await issue(
        db,
        found,
        installation,
        body.existingPush,
      );
      const res = reply({ ok: true });
      res.cookies.set(cookieName, sessionToken, {
        ...cookie,
        maxAge: lifetime,
      });
      res.cookies.set(
        installCookie,
        installation + "." + digest("install:" + installation),
        { ...cookie, maxAge: 34560000 },
      );
      res.cookies.delete("sa_session");
      return res;
    }
    if (!auth) return error("Sign in again.", 401);
    const { login, user } = auth,
      { userId, installation } = login;
    // Reject stale tabs after the browser cookie changes. Never use this header as authority.
    if (req.headers.get("x-account") !== String(userId))
      return error("Account changed. Sign in again.", 401);
    if (action === "private-details") return reply(await privateDetails(db, login, req));
    if (action === "name" && method === "PUT") {
      const fields = names(
        z
          .object({ name: z.string() })
          .strict()
          .parse(await req.json()).name,
      );
      await users(db).updateOne(
        { _id: userId, version: login.version },
        { $set: { ...fields, updatedAt: new Date() } },
      );
      return reply({ name: fields.name });
    }
    if (
      (action === "logout" && method === "POST") ||
      (action === "password" && method === "PUT")
    ) {
      let hash: string | undefined;
      if (action === "password") {
        await throttle(db, "password-" + userId);
        const parsed = passwordChange.safeParse(await req.json());
        if (!parsed.success) return error(parsed.error.issues[0].message, 400);
        const body = parsed.data;
        hash = await hashPassword(body.password);
      }
      await revoke(db, login, !!hash, hash);
      const result = reply({ ok: true });
      result.cookies.delete(cookieName);
      return result;
    }
    const subs = db.collection("subscriptions"),
      devices = db.collection("pushSubscriptions");
    if (action === "dashboard" && method === "GET") {
      const today = localDate();
      const [items, oldHistory, newHistory] = await Promise.all([
        subs.find({ userId }).toArray(),
        db
          .collection("reminderDeliveries")
          .find(
            { userId },
            { projection: { name: 1, renewal: 1, status: 1, updatedAt: 1 } },
          )
          .sort({ updatedAt: -1 })
          .limit(8)
          .toArray(),
        db.collection<Delivery>(ledgerName).find({ userId }, {
          projection: { name: 1, renewal: 1, scheduledDate: 1, status: 1, updatedAt: 1, sourceLegacyId: 1 },
        })
          .sort({ updatedAt: -1 }).limit(8).toArray(),
      ]);
      const imported = new Set(newHistory.map(r => r.sourceLegacyId));
      const history = [...newHistory, ...oldHistory.filter(r => !imported.has(String(r._id)))]
        .sort((a, b) => +b.updatedAt - +a.updatedAt).slice(0, 8);
      return reply({
        today,
        items: items
          .map((s) => {
            const { reminderDaysBefore: _legacy, ...fields } = s;
            return { ...fields, ...readReminders(s), ...schedule(s as unknown as Schedule, today) };
          })
          .sort((a, b) => a.next.days - b.next.days),
        name: user.name,
        history,
      });
    }
    if ((action === "diagnostic" || action === "subscriptions" && method !== "GET") &&
        !(await db.collection<{ _id: string }>("appState").findOne({ _id: reminderSetupId })))
      return error("Reminder migration required. Run the explicit reminder migration before editing or scheduling.", 503);
    if (action === "diagnostic" && method === "GET")
      return reply(await scheduler(db, true, sendPush, userId));
    if (action === "subscriptions" && method === "POST") {
      const data = subscription.parse(await req.json());
      await subs.insertOne(newSubscription(data, userId));
      return reply({ ok: true }, 201);
    }
    if (
      action === "subscriptions" &&
      (method === "PUT" || method === "DELETE")
    ) {
      const body = await req.json(),
        _id = new ObjectId(id.parse(body.id));
      const count =
        method === "DELETE"
          ? (await subs.deleteOne({ _id, userId })).deletedCount
          : await updateSubscription(db, userId, _id, subscription.parse(body.data));
      return count
        ? reply({ ok: true })
        : error("Subscription no longer exists.", 404);
    }

    if (action === "device" && method === "POST")
      return reply(await syncDevice(db, login, await req.json()));
    if (action === "device" && method === "DELETE") {
      await withLogin(db, login, async (session) => {
        await devices.updateOne(
          { userId, installation, active: true },
          { $set: { active: false, updatedAt: new Date() } },
          { session },
        );
      });
      return reply({ ok: true });
    }
    if (action === "test" && method === "POST") {
      const ref = device
          .pick({ deviceId: true, endpoint: true })
          .strict()
          .parse(await req.json()),
        d = await devices.findOne({
          ...ref,
          userId,
          installation,
          active: true,
          expired: { $ne: true },
        });
      if (!d) return error("Enable this device first.", 404);
      if (!process.env.VAPID_SUBJECT?.trim())
        return reply(
          {
            code: "missing_subject",
            error: "Set VAPID_SUBJECT to a mailto: or HTTPS contact.",
          },
          500,
        );
      const result = await sendPush(
        { endpoint: d.endpoint, keys: d.keys },
        {
          title: "Subscription Alert",
          body: "Your test notification is here.",
          tag: "subscription-alert-test",
          url: "/",
        },
      );
      if (result === "expired")
        await devices.updateOne(
          { _id: d._id, userId, installation, endpoint: d.endpoint },
          { $set: { active: false, expired: true, updatedAt: new Date() } },
        );
      switch (result) {
        case "accepted":
          return reply({ ok: true });
        case "expired":
          return error(
            "Device subscription expired. Disable and enable again.",
            410,
          );
        case "configuration":
          return error("Check VAPID keys and VAPID_SUBJECT.", 500);
        case "rejected":
          return error("Push service rejected this subscription.", 422);
        case "transient":
          return error("Push service unavailable. Try again later.", 502);
      }
    }
    return error("Unknown operation.", 404);
  } catch (e) {
    if (e instanceof Problem) return error(e.message, e.status);
    if (action === "private-details") return error("Private Details could not be accessed. Please retry or ask the app owner to check configuration.", 503);
    if (e instanceof MongoServerError && e.code === 11000)
      return error(
        action === "device"
          ? "Device already linked."
          : "That name is already taken.",
        409,
      );
    if (e instanceof z.ZodError || e instanceof SyntaxError)
      return error("Invalid input. Check the fields and try again.", 400);
    return error(
      "Database operation failed. Check Atlas connectivity and permissions, then retry.",
      503,
    );
  }
}
export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
