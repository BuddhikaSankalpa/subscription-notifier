import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import {
  authorized,
  authReady,
  cookieName,
  equal,
  issue,
  lifetime,
  originAllowed,
} from "@/lib/auth";
import { database, state } from "@/lib/db";
import { localDate, schedule, type Schedule } from "@/lib/dates";
import { subscription, device, deviceRef, id } from "@/lib/input";
import { scheduler } from "@/lib/scheduler";
import { sendPush } from "@/lib/push";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Params = { params: Promise<{ action: string }> };
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const error = (message: string, status: number) =>
  reply({ error: message }, status);
async function handle(req: NextRequest, ctx: Params) {
  const { action } = await ctx.params,
    method = req.method;
  if (action !== "login" && !authorized(req.cookies.get(cookieName)?.value))
    return error("Sign in required.", 401);
  if (method !== "GET" && !originAllowed(req))
    return error("Origin mismatch. Check APP_ORIGIN.", 403);
  try {
    if (action === "login" && method === "POST") {
      if (!authReady())
        return error("Configure APP_PASSWORD and AUTH_SECRET.", 503);
      const { password } = z
        .object({ password: z.string().min(1).max(1024) })
        .parse(await req.json());
      const db = await database(),
        now = Date.now(),
        windowMs = 900000;
      const bucket = Math.floor(now / windowMs);
      const attempts = db.collection<{
        _id: string;
        count: number;
        expiresAt: Date;
      }>("loginAttempts");
      const record = await attempts.findOneAndUpdate(
        { _id: "owner-" + bucket },
        {
          $inc: { count: 1 },
          $setOnInsert: { expiresAt: new Date((bucket + 1) * windowMs) },
        },
        { upsert: true, returnDocument: "after" },
      );
      if (!record || record.count > 12)
        return error("Too many attempts. Try again in 15 minutes.", 429);
      if (!equal(password, process.env.APP_PASSWORD!))
        return error("Incorrect password.", 401);
      const res = reply({ ok: true });
      res.cookies.set(cookieName, issue(), {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "strict",
        path: "/",
        maxAge: lifetime,
      });
      return res;
    }
    if (action === "login") return error("Method not allowed", 405);
    if (action === "logout" && method === "POST") {
      const res = reply({ ok: true });
      res.cookies.delete(cookieName);
      return res;
    }
    const db = await database(),
      subs = db.collection("subscriptions"),
      devices = db.collection("pushSubscriptions");
    if (action === "dashboard" && method === "GET") {
      const today = localDate();
      const [items, last, history] = await Promise.all([
        subs.find().toArray(),
        state(db).findOne({ _id: "scheduler" }),
        db
          .collection("reminderDeliveries")
          .find(
            {},
            { projection: { name: 1, renewal: 1, status: 1, updatedAt: 1 } },
          )
          .sort({ updatedAt: -1 })
          .limit(8)
          .toArray(),
      ]);
      return reply({
        today,
        items: items
          .map((s) => ({ ...s, ...schedule(s as unknown as Schedule, today) }))
          .sort((a, b) => a.next.days - b.next.days),
        last,
        history,
      });
    }
    if (action === "diagnostic" && method === "GET")
      return reply(await scheduler(db, true));
    if (action === "subscriptions" && method === "POST") {
      const data = subscription.parse(await req.json());
      await subs.insertOne({
        ...data,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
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
          ? (await subs.deleteOne({ _id })).deletedCount
          : (
              await subs.updateOne(
                { _id },
                {
                  $set: {
                    ...subscription.parse(body.data),
                    updatedAt: new Date(),
                  },
                },
              )
            ).matchedCount;
      return count
        ? reply({ ok: true })
        : error("Subscription no longer exists.", 404);
    }
    if (action === "device" && method === "POST") {
      const d = device.parse(await req.json()),
        now = new Date();
      // One canonical ID per browser endpoint. Reuse it when local storage was cleared.
      const previous = await devices.findOne({ endpoint: d.endpoint });
      if (previous?.expired)
        return error(
          "Device subscription expired. Disable and enable again.",
          410,
        );
      const deviceId = previous?.deviceId ?? d.deviceId;
      await devices.updateOne(
        {
          deviceId,
          $or: [{ expired: { $ne: true } }, { endpoint: { $ne: d.endpoint } }],
        },
        {
          $set: {
            ...d,
            deviceId,
            active: true,
            expired: false,
            updatedAt: now,
          },
          $setOnInsert: { createdAt: now },
        },
        { upsert: true },
      );
      return reply({ deviceId });
    }
    if (action === "device" && method === "DELETE") {
      const ref = deviceRef.parse(await req.json());
      await devices.updateOne(ref, {
        $set: { active: false, updatedAt: new Date() },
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
          { _id: d._id, endpoint: d.endpoint },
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
    if (e instanceof z.ZodError || e instanceof SyntaxError)
      return error("Invalid input. Check the fields and try again.", 400);
    return error(
      "Database operation failed. Check Atlas connectivity and permissions, then retry.",
      503,
    );
  }
}
export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
