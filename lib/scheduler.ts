import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { MongoServerError, type Db, type ObjectId, type ClientSession, type Document } from "mongodb";
import { localDate, schedule, type Schedule, type Occurrence } from "./dates";
import { readReminders } from "./reminders";
import { state, transaction } from "./db";
import { sendPush } from "./push";

export const ledgerName = "reminderDeliveriesV2";
export const reminderSetupId = "reminders-v2";
export type Delivery = Document & { _id: string };
export type Key = { userId: ObjectId; subscriptionId: ObjectId; deviceId: string };
export const deliveryId = (key: Key, date: string) => createHash("sha256")
  .update(JSON.stringify([String(key.userId), String(key.subscriptionId), key.deviceId, date])).digest("hex");
const retryable = ["transient", "configuration", "sending"];
export const eligible = (now: Date) => ({
  status: { $in: retryable }, attempts: { $lt: 3 }, retryAt: { $lte: now },
});
const canRetry = (record: Delivery | undefined, now: Date) => !record ||
  (retryable.includes(record.status) && record.attempts < 3 && record.retryAt <= now);

type Sub = Schedule & { userId: ObjectId; _id: ObjectId; name: string };
type Device = {
  userId: ObjectId; deviceId: string; endpoint: string;
  keys: { auth: string; p256dh: string }; active: boolean;
};
const fingerprint = (s: Schedule) => JSON.stringify([
  s.renewalDay, readReminders(s), s.enabled, s.reminderActiveFrom,
]);

async function plan(db: Db, key: Key, dates: Occurrence[], now: Date, session?: ClientSession) {
  const ids = dates.map(o => deliveryId(key, o.reminder));
  const records = await db.collection<Delivery>(ledgerName).find({ ...key, _id: { $in: ids } }, { session }).toArray();
  // A leased group prevents another run claiming a different missed date in that group.
  if (records.some(r => r.status === "sending" && r.retryAt > now)) return [];
  return dates.filter(o => canRetry(records.find(r => r._id === deliveryId(key, o.reminder)), now));
}

export async function claim(db: Db, s: Sub, key: Key, dates: Occurrence[], now: Date) {
  try {
    return await transaction(db, async session => {
      const current = await db.collection<Sub>("subscriptions").findOne({ _id: s._id, userId: s.userId }, { session });
      if (!current || fingerprint(current) !== fingerprint(s)) return null;
      const pending = await plan(db, key, dates, now, session);
      if (!pending.length) return null;
      const selected = pending[pending.length - 1];
      const token = randomUUID();
      const collection = db.collection<Delivery>(ledgerName);
      for (const o of pending) {
        const selectedDate = o.reminder === selected.reminder;
        await collection.updateOne({ ...key, _id: deliveryId(key, o.reminder) }, {
          $set: {
            ...key, name: s.name, scheduledDate: o.reminder, renewal: o.renewal,
            status: selectedDate ? "sending" : "coalesced", token,
            handledBy: selected.reminder, updatedAt: now,
            retryAt: new Date(+now + 90_000),
          },
          ...(selectedDate ? { $inc: { attempts: 1 } } : {}),
          $setOnInsert: { createdAt: now },
        }, { upsert: true, session });
      }
      return { ...selected, token, missedDates: pending.map(o => o.reminder) };
    });
  } catch (e) {
    if (e instanceof MongoServerError && e.code === 11000) return null;
    throw e;
  }
}

export async function scheduler(db: Db, dry = false, send = sendPush, owner?: ObjectId, now = new Date()) {
  const started = now, today = localDate(now), deliveries = db.collection<Delivery>(ledgerName);
  let accepted = 0, failed = 0, deferred = false;
  const due: { name: string; renewal: string; scheduledDate: string; devices: number }[] = [];
  try {
    const scope = { userId: owner ?? { $type: "objectId" as const } };
    const [subs, devices] = await Promise.all([
      db.collection<Sub>("subscriptions").find({ ...scope, enabled: true }).toArray(),
      db.collection<Device>("pushSubscriptions").find({ ...scope, active: true, expired: { $ne: true } }).toArray(),
    ]);
    const wallStart = Date.now();
    for (const s of subs) {
      const calculated = schedule(s, today);
      if (!calculated.due.length) continue;
      const last = calculated.due[calculated.due.length - 1];
      const row = { name: s.name, renewal: last.renewal, scheduledDate: last.reminder, devices: 0 };
      due.push(row);
      for (const d of devices) {
        if (!s.userId.equals(d.userId)) continue;
        const key = { userId: s.userId, subscriptionId: s._id, deviceId: d.deviceId };
        if (dry) {
          if ((await plan(db, key, calculated.due, now)).length) row.devices++;
          continue;
        }
        if (Date.now() - wallStart > 40000) { deferred = true; break; }
        const claimed = await claim(db, s, key, calculated.due, now);
        if (!claimed) continue;
        const filter = { ...key, _id: deliveryId(key, claimed.reminder), token: claimed.token };
        // A device may switch accounts, or settings may change while this run is claiming.
        const [current, currentSub] = await Promise.all([
          db.collection<Device>("pushSubscriptions").findOne({
            userId: s.userId, deviceId: d.deviceId, endpoint: d.endpoint,
            active: true, expired: { $ne: true },
          }),
          db.collection<Sub>("subscriptions").findOne({ _id: s._id, userId: s.userId }),
        ]);
        if (!current || !currentSub || fingerprint(currentSub) !== fingerprint(s)) {
          await deliveries.updateOne(filter, { $set: {
            status: "transient", updatedAt: now, retryAt: new Date(+now + 300000),
          } });
          continue;
        }
        row.devices++;
        const fixed = readReminders(s).reminderMode === "month_dates";
        const nextRenewal = fixed ? calculated.next.renewal : claimed.renewal;
        const result = await send(current, {
          title: s.name + (fixed ? " scheduled alert" : " renewal"),
          body: (claimed.reminder < today ? "Catch-up for scheduled alert " : "Scheduled alert ") +
            claimed.reminder + ". " + (fixed ? "Next renewal: " : "Renews on ") + nextRenewal + ".",
          tag: String(s._id) + "-" + claimed.reminder, url: "/",
        });
        if (result === "expired") await db.collection("pushSubscriptions").updateOne(
          { userId: s.userId, deviceId: d.deviceId, endpoint: d.endpoint },
          { $set: { active: false, expired: true, updatedAt: now } },
        );
        await deliveries.updateOne(filter, { $set: {
          status: result, updatedAt: now, retryAt: new Date(+now + 300000),
          missedDates: claimed.missedDates,
        } });
        if (result === "accepted") accepted++; else failed++;
      }
    }
    return { today, due, accepted, failed, deferred };
  } catch (e) { failed++; throw e; }
  finally {
    if (!dry) await state(db).updateOne({ _id: "scheduler" }, {
      $set: { at: started, ok: !failed && !deferred, accepted, failed, deferred },
    }, { upsert: true });
  }
}
