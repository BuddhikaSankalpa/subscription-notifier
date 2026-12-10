import "server-only";
import { randomUUID } from "node:crypto";
import {
  MongoServerError,
  type Collection,
  type Db,
  type ObjectId,
} from "mongodb";
import { localDate, schedule, type Schedule } from "./dates";
import { state } from "./db";
import { sendPush } from "./push";
type Key = {
  userId: ObjectId;
  subscriptionId: ObjectId;
  renewal: string;
  deviceId: string;
};
const retryable = ["transient", "configuration", "sending"];
export const eligible = (now: Date) => ({
  status: { $in: retryable },
  attempts: { $lt: 3 },
  retryAt: { $lte: now },
});
export async function claim(
  collection: Collection,
  key: Key,
  name: string,
  now: Date,
) {
  const token = randomUUID();
  try {
    const result = await collection.updateOne(
      { ...key, ...eligible(now) },
      {
        $set: {
          token,
          name,
          status: "sending",
          updatedAt: now,
          retryAt: new Date(+now + 90_000),
        },
        $inc: { attempts: 1 },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
    return result.modifiedCount || result.upsertedCount ? token : null;
  } catch (e) {
    if (e instanceof MongoServerError && e.code === 11000) return null;
    throw e;
  }
}
type Sub = Schedule & { userId: ObjectId; _id: ObjectId; name: string };
type Device = {
  userId: ObjectId;
  deviceId: string;
  endpoint: string;
  keys: { auth: string; p256dh: string };
  active: boolean;
};
export async function scheduler(
  db: Db,
  dry = false,
  send = sendPush,
  owner?: ObjectId,
) {
  const started = new Date(),
    today = localDate(started),
    deliveries = db.collection("reminderDeliveries");
  let accepted = 0,
    failed = 0,
    deferred = false;
  const due: { name: string; renewal: string; devices: number }[] = [];
  try {
    const scope = { userId: owner ?? { $type: "objectId" as const } };
    const [subs, devices] = await Promise.all([
      db
        .collection<Sub>("subscriptions")
        .find({ ...scope, enabled: true })
        .toArray(),
      db
        .collection<Device>("pushSubscriptions")
        .find({ ...scope, active: true, expired: { $ne: true } })
        .toArray(),
    ]);
    for (const s of subs)
      for (const o of schedule(s, today).due) {
        const row = { name: s.name, renewal: o.renewal, devices: 0 };
        due.push(row);
        for (const d of devices) {
          if (!s.userId.equals(d.userId)) continue;
          const key = {
            userId: s.userId,
            subscriptionId: s._id,
            renewal: o.renewal,
            deviceId: d.deviceId,
          };
          if (dry) {
            const record = await deliveries.findOne(key);
            if (
              !record ||
              (retryable.includes(record.status) &&
                record.attempts < 3 &&
                record.retryAt <= started)
            )
              row.devices++;
            continue;
          }
          if (Date.now() - started.getTime() > 40000) {
            deferred = true;
            break;
          }
          const token = await claim(deliveries, key, s.name, new Date());
          if (!token) continue;
          // Recheck the binding after claiming, since a phone can switch accounts mid-run.
          const current = await db
            .collection<Device>("pushSubscriptions")
            .findOne({
              userId: s.userId,
              deviceId: d.deviceId,
              endpoint: d.endpoint,
              active: true,
              expired: { $ne: true },
            });
          if (!current) {
            await deliveries.updateOne(
              { ...key, token },
              {
                $set: {
                  status: "transient",
                  updatedAt: new Date(),
                  retryAt: new Date(Date.now() + 300000),
                },
              },
            );
            continue;
          }
          row.devices++;
          const result = await send(current, {
            title: s.name + " renewal",
            body:
              "Renews on " +
              o.renewal +
              " (" +
              o.days +
              " " +
              (o.days === 1 ? "day" : "days") +
              " away).",
            tag: String(s._id) + "-" + o.renewal,
            url: "/",
          });
          if (result === "expired")
            await db.collection("pushSubscriptions").updateOne(
              { userId: s.userId, deviceId: d.deviceId, endpoint: d.endpoint },
              {
                $set: { active: false, expired: true, updatedAt: new Date() },
              },
            );
          await deliveries.updateOne(
            { ...key, token },
            {
              $set: {
                status: result,
                updatedAt: new Date(),
                retryAt: new Date(Date.now() + 300000),
              },
            },
          );
          if (result === "accepted") accepted++;
          else failed++;
        }
      }
    return { today, due, accepted, failed, deferred };
  } catch (e) {
    failed++;
    throw e;
  } finally {
    if (!dry)
      await state(db).updateOne(
        { _id: "scheduler" },
        {
          $set: {
            at: new Date(),
            ok: !failed && !deferred,
            accepted,
            failed,
            deferred,
          },
        },
        { upsert: true },
      );
  }
}
