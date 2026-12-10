import "server-only";
import { MongoClient, type Db } from "mongodb";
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

export const setup = (db: Db) =>
  db.collection<{
    _id: string;
    ownerId: import("mongodb").ObjectId;
    count: number;
    completedAt: Date;
  }>("appState");
export const setupId = "accounts-v1";
export async function transaction<T>(
  db: Db,
  work: (session: import("mongodb").ClientSession) => Promise<T>,
) {
  return db.client.withSession((session) =>
    session.withTransaction(() => work(session)),
  );
}
