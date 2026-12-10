import "server-only";
import { ObjectId, type Db } from "mongodb";
import { names, users, hashPassword } from "./auth";
import { setup, setupId, transaction } from "./db";
import { device } from "./input";

const owned = ["subscriptions", "reminderDeliveries", "pushSubscriptions"];
const unowned = { userId: null };
async function indexes(db: Db) {
  const notifications = db.collection("pushSubscriptions");
  const deliveries = db.collection("reminderDeliveries");
  await users(db).createIndex({ normalizedName: 1 }, { unique: true });
  await db.collection("subscriptions").createIndex({ userId: 1, enabled: 1 });
  await notifications.createIndex({ endpoint: 1 }, { unique: true });
  await notifications.createIndex({ deviceId: 1 }, { unique: true });
  await notifications.createIndex({ userId: 1, active: 1 });
  await notifications.createIndex(
    { installation: 1 },
    {
      unique: true,
      partialFilterExpression: {
        installation: { $type: "string" },
        active: true,
      },
    },
  );
  // Keep the original unique occurrence index. Subscription IDs are globally unique.
  await deliveries.createIndex(
    { subscriptionId: 1, renewal: 1, deviceId: 1 },
    { unique: true },
  );
  await deliveries.createIndex({ userId: 1, updatedAt: -1 });
  await db
    .collection("sessions")
    .createIndex({ installation: 1 }, { unique: true });
  await db.collection("sessions").createIndex({ userId: 1 });
  for (const c of ["sessions", "loginAttempts"])
    await db
      .collection(c)
      .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
}
export async function migrate(
  db: Db,
  owner: string,
  password: string | undefined,
  apply = false,
) {
  const fields = names(owner);
  const marker = await setup(db).findOne({ _id: setupId });
  if (marker) {
    if (!(await users(db).findOne({ _id: marker.ownerId })))
      throw Error("Missing owner");
    return { status: "already migrated" };
  }
  if (!password || password.length > 1024)
    throw Error("Legacy password required");
  if (
    (await users(db).countDocuments()) ||
    (await db.collection("sessions").countDocuments())
  )
    throw Error("Unexpected accounts");
  const totals: Record<string, number> = {};
  for (const c of owned) {
    if (await db.collection(c).findOne({ userId: { $ne: null } }))
      throw Error("Unexpected ownership");
    totals[c] = await db.collection(c).countDocuments(unowned);
  }
  const invalid: ObjectId[] = [];
  for await (const d of db.collection("pushSubscriptions").find(unowned)) {
    if (!device.safeParse(d).success || d.expired === true) invalid.push(d._id);
  }
  const report = { ...totals, ineligibleDevices: invalid.length };
  if (!apply) return { status: "dry run", ...report };
  const passwordHash = await hashPassword(password);
  await indexes(db);
  const now = new Date(),
    ownerId = new ObjectId();
  await transaction(db, async (session) => {
    if (await setup(db).findOne({ _id: setupId }, { session })) return;
    if (await users(db).findOne({}, { session }))
      throw Error("Unexpected user");
    await users(db).insertOne(
      {
        _id: ownerId,
        ...fields,
        passwordHash,
        version: 1,
        createdAt: now,
        updatedAt: now,
      },
      { session },
    );
    for (const c of owned) {
      const updated = await db
        .collection(c)
        .updateMany(unowned, { $set: { userId: ownerId } }, { session });
      if (updated.matchedCount !== totals[c]) throw Error("Records changed");
    }
    if (invalid.length)
      await db
        .collection("pushSubscriptions")
        .updateMany(
          { _id: { $in: invalid }, userId: ownerId },
          { $set: { active: false } },
          { session },
        );
    await setup(db).insertOne(
      { _id: setupId, ownerId, count: 1, completedAt: now },
      { session },
    );
  });
  return { status: "migration complete", ...report };
}
