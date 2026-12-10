import "server-only";
import { type Db, type ObjectId } from "mongodb";
import { transaction } from "./db";
import { addDays, localDate } from "./dates";
import { readReminders } from "./reminders";
import { deliveryId, ledgerName, reminderSetupId, type Delivery } from "./scheduler";

// Explicit maintenance operation only. The old ledger and its indexes stay intact.
export async function migrateReminders(db: Db, apply = false, now = new Date()) {
  const markers = db.collection<{ _id: string; at: Date }>("appState");
  if (await markers.findOne({ _id: reminderSetupId })) return { status: "already migrated" };
  const inspect = async (session?: import("mongodb").ClientSession) => {
    const subs = await db.collection("subscriptions").find({}, { session }).toArray();
    for (const s of subs) {
      if (!s.userId || typeof s.userId.equals !== "function") throw Error("Account migration required");
      readReminders(s);
    }
    const history = await db.collection("reminderDeliveries").find({}, { session }).toArray();
    const copies: Delivery[] = [];
    for (const old of history) {
      const s = subs.find(s => s._id.equals(old.subscriptionId));
      // Deleted subscriptions retain their complete original audit history.
      if (!s) continue;
      if (!s.userId.equals(old.userId)) throw Error("Delivery ownership mismatch");
      if (!Number.isInteger(s.reminderDaysBefore) || s.reminderDaysBefore < 1 || s.reminderDaysBefore > 28 ||
          !/^\d{4}-\d{2}-\d{2}$/.test(old.renewal) || !old.deviceId) throw Error("Invalid legacy delivery");
      const scheduledDate = addDays(old.renewal, -s.reminderDaysBefore);
      const key = { userId: old.userId as ObjectId, subscriptionId: old.subscriptionId as ObjectId, deviceId: old.deviceId as string };
      copies.push({ ...old, _id: deliveryId(key, scheduledDate), sourceLegacyId: String(old._id), scheduledDate });
    }
    return { subs, copies, preservedHistory: history.length };
  };
  const preview = await inspect();
  const report = { subscriptions: preview.subs.length, importedDeliveries: preview.copies.length, preservedHistory: preview.preservedHistory };
  if (!apply) return { status: "dry run", ...report };
  await db.collection(ledgerName).createIndex({ userId: 1, updatedAt: -1 });
  await transaction(db, async session => {
    if (await markers.findOne({ _id: reminderSetupId }, { session })) return;
    const { subs, copies } = await inspect(session);
    for (const copy of copies) await db.collection<Delivery>(ledgerName).updateOne(
      { _id: copy._id }, { $setOnInsert: copy }, { upsert: true, session },
    );
    for (const s of subs) await db.collection("subscriptions").updateOne({ _id: s._id, userId: s.userId }, {
      $set: {
        ...readReminders(s),
        reminderActiveFrom: s.reminderActiveFrom ?? localDate(s.updatedAt ?? s.createdAt ?? now),
      },
      $unset: { reminderDaysBefore: "" },
    }, { session });
    await markers.insertOne({ _id: reminderSetupId, at: now }, { session });
  });
  return { status: "migration complete", ...report };
}
