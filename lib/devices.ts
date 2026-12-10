import "server-only";
import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import { Problem, withLogin, type Login } from "./auth";
import { z } from "zod";
import { device } from "./input";

export async function syncDevice(db: Db, login: Login, body: unknown) {
  const { enable, endpoint, keys } = device
    .omit({ deviceId: true })
    .extend({ enable: z.boolean() })
    .strict()
    .parse(body);
  const { userId, installation } = login;
  const devices = db.collection("pushSubscriptions");
  return withLogin(db, login, async (session) => {
    const previous = await devices.findOne({ endpoint }, { session });
    const own = previous?.userId?.equals(userId);
    const sameKeys =
      previous?.keys?.auth === keys.auth &&
      previous?.keys?.p256dh === keys.p256dh;
    // A check may recover an already active legacy device, never opt an account in.
    if (previous?.expired && sameKeys)
      throw new Problem(410, "Expired device.");
    if (!enable && (!own || !previous?.active || !sameKeys))
      throw new Problem(404, "Enable notifications on this device.");
    if (
      previous &&
      !own &&
      (previous.active || !sameKeys || previous.installation !== installation)
    )
      throw new Problem(409, "This device is linked to another account.");
    if (previous?.expired) throw new Problem(410, "Expired device.");
    const now = new Date();
    const existing = await devices.findOne(
      { installation, active: true },
      { session },
    );
    if (existing && existing.endpoint !== endpoint) {
      if (!enable || !existing.userId.equals(userId))
        throw new Problem(409, "Device changed.");
      await devices.updateOne(
        { _id: existing._id, userId, installation },
        { $set: { active: false, updatedAt: now } },
        { session },
      );
    }
    const deviceId = previous?.deviceId ?? randomUUID();
    const data = {
      userId,
      installation,
      deviceId,
      endpoint,
      keys,
      active: true,
      expired: false,
      updatedAt: now,
    };
    if (previous)
      await devices.updateOne(
        { _id: previous._id, userId: previous.userId, endpoint },
        { $set: data },
        { session },
      );
    else await devices.insertOne({ ...data, createdAt: now }, { session });
    return { deviceId };
  });
}
