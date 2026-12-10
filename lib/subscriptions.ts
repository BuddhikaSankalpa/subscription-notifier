import "server-only";
import { type Db, type ObjectId } from "mongodb";
import { transaction } from "./db";
import { activationDate } from "./dates";
import { readReminders } from "./reminders";
import { subscription } from "./input";
import type { z } from "zod";
export type SubscriptionInput = z.infer<typeof subscription>;
export const newSubscription = (data: SubscriptionInput, userId: ObjectId, now = new Date()) => ({
  ...data, userId, createdAt: now, updatedAt: now, reminderActiveFrom: activationDate(now),
});
export async function updateSubscription(db: Db, userId: ObjectId, _id: ObjectId, data: SubscriptionInput, now = new Date()) {
  return transaction(db, async session => {
    const subs = db.collection("subscriptions");
    const old = await subs.findOne({ _id, userId }, { session });
    if (!old) return false;
    const changed = old.renewalDay !== data.renewalDay || old.enabled !== data.enabled ||
      JSON.stringify(readReminders(old)) !== JSON.stringify(readReminders(data));
    await subs.updateOne({ _id, userId }, {
      $set: { ...data, updatedAt: now, ...(changed ? { reminderActiveFrom: activationDate(now) } : {}) },
      $unset: { reminderDaysBefore: "" },
    }, { session });
    return true;
  });
}
