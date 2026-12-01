import "server-only";
import { MongoClient, ObjectId, type Db } from "mongodb";
type State = {
  _id: string;
  at?: Date;
  ok?: boolean;
  accepted?: number;
  failed?: number;
  deferred?: boolean;
};
export const state = (db: Db) => db.collection<State>("appState");
export function connectionSettings(env: Record<string, string | undefined>) {
  let uri = env.MONGODB_URI;
  if (!uri || !/^mongodb(?:\+srv)?:\/\//.test(uri))
    throw Error("Database configuration required");
  uri = uri.replace(
    /<(username|password|db_username|db_password)>/gi,
    (_, key: string) => {
      const v =
        env[
          key.toLowerCase().endsWith("username")
            ? "MONGODB_USERNAME"
            : "MONGODB_PASSWORD"
        ];
      if (!v) throw Error("Database credentials required");
      return encodeURIComponent(v);
    },
  );
  const name = env.MONGODB_DB_NAME;
  if (!name || /[\/\\."$\s]/.test(name)) throw Error("Set MONGODB_DB_NAME");
  return { uri, name };
}
async function initialize() {
  const { uri, name } = connectionSettings(process.env);
  const client = new MongoClient(uri, {
    maxPoolSize: 5,
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000,
  });
  try {
    await client.connect();
    const db = client.db(name);
    await Promise.all([
      db
        .collection("pushSubscriptions")
        .createIndex({ endpoint: 1 }, { unique: true }),
      db
        .collection("pushSubscriptions")
        .createIndex({ deviceId: 1 }, { unique: true }),
      db
        .collection("reminderDeliveries")
        .createIndex(
          { subscriptionId: 1, renewal: 1, deviceId: 1 },
          { unique: true },
        ),
      db.collection("reminderDeliveries").createIndex({ updatedAt: -1 }),
      db
        .collection("loginAttempts")
        .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    ]);
    if (!(await state(db).findOne({ _id: "initialized" }))) {
      const session = client.startSession();
      try {
        await session.withTransaction(async () => {
          if (await state(db).findOne({ _id: "initialized" }, { session }))
            return;
          await state(db).insertOne(
            { _id: "initialized", at: new Date() },
            { session },
          );
          for (const [i, n] of [
            "Gemini Pro",
            "ChatGPT",
            "Apple TV",
          ].entries()) {
            await db
              .collection("subscriptions")
              .insertOne(
                {
                  _id: new ObjectId(),
                  name: n,
                  renewalDay: [9, 15, 19][i],
                  reminderDaysBefore: 2,
                  enabled: true,
                  createdAt: new Date(),
                  updatedAt: new Date(),
                },
                { session },
              );
          }
        });
      } finally {
        await session.endSession();
      }
    }
    return { db, client };
  } catch (err) {
    await client.close();
    throw err;
  }
}
const cache = globalThis as typeof globalThis & {
  alertMongo?: ReturnType<typeof initialize>;
};
export async function connection() {
  return (cache.alertMongo ??= initialize().catch((e) => {
    delete cache.alertMongo;
    throw e;
  }));
}
export async function database() {
  return (await connection()).db;
}
