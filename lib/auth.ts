import "server-only";
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
  scrypt,
} from "node:crypto";
import type { Db, ObjectId, ClientSession, OptionalId } from "mongodb";
import { z } from "zod";
import { setup, setupId, transaction } from "./db";
import { newPassword, passwordHelp } from "./password";

export const cookieName = "sa_account";
export const installCookie = "sa_install";
export function installationId(value?: string) {
  const [id, sig, extra] = value?.split(".") ?? [];
  return extra === undefined &&
    id &&
    sig &&
    z.uuid().safeParse(id).success &&
    equal(sig, digest("install:" + id))
    ? id
    : null;
}
export const lifetime = 14 * 86400;
export function equal(a: string, b: string) {
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(a), hash(b));
}

export function cronAuthorized(header: string | null) {
  const secret = process.env.CRON_SECRET;
  return !!secret && !!header && equal(header, "Bearer " + secret);
}
export function originAllowed(req: Request) {
  return (
    !!process.env.APP_ORIGIN &&
    req.headers.get("origin") === process.env.APP_ORIGIN
  );
}

export class Problem extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export const accountName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
export function names(value: unknown) {
  const parsed = accountName.safeParse(value);
  if (!parsed.success)
    throw new Problem(400, "Use a name of 1–40 visible characters.");
  const name = parsed.data;
  return { name, normalizedName: name.normalize("NFKC").trim().toLowerCase() };
}
export function validatePassword(value: string) {
  if (!newPassword.safeParse(value).success)
    throw new Problem(400, passwordHelp);
}
function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
      (e, key) => (e ? reject(e) : resolve(key)),
    ),
  );
}
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return [
    "scrypt-v1",
    salt,
    (await derive(password, salt)).toString("hex"),
  ].join(":");
}
export async function verifyPassword(password: string, hash: string) {
  const [v, salt, digest] = hash.split(":");
  return (
    v === "scrypt-v1" &&
    !!salt &&
    !!digest &&
    equal((await derive(password, salt)).toString("hex"), digest)
  );
}
export type User = {
  _id: ObjectId;
  name: string;
  normalizedName: string;
  passwordHash: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};
export const users = (db: Db) => db.collection<OptionalId<User>>("users");
export type Login = {
  _id: string;
  userId: ObjectId;
  version: number;
  installation: string;
  expiresAt: Date;
};
export const sessions = (db: Db) => db.collection<Login>("sessions");
export function digest(token: string) {
  if ((process.env.AUTH_SECRET?.length ?? 0) < 32)
    throw new Problem(503, "Session configuration required.");
  return createHmac("sha256", process.env.AUTH_SECRET!)
    .update(token)
    .digest("hex");
}
export async function authenticate(
  db: Db,
  token: string,
  installation: string,
) {
  if (!/^[\w-]{43}$/.test(token)) return null;
  const login = await sessions(db).findOne({
    _id: digest(token),
    installation,
    expiresAt: { $gt: new Date() },
  });
  if (!login) return null;
  const user = await users(db).findOne({
    _id: login.userId,
    version: login.version,
  });
  return user ? { login, user } : null;
}
export async function throttle(db: Db, key: string, max = 12) {
  const period = 900000,
    bucket = Math.floor(Date.now() / period);
  const counter = await db
    .collection<{ _id: string; count: number; expiresAt: Date }>(
      "loginAttempts",
    )
    .findOneAndUpdate(
      { _id: key + "-" + bucket },
      {
        $inc: { count: 1 },
        $setOnInsert: { expiresAt: new Date((bucket + 1) * period) },
      },
      { upsert: true, returnDocument: "after" },
    );
  if (!counter || counter.count > max)
    throw new Problem(429, "Too many attempts. Try again in 15 minutes.");
}
export async function register(db: Db, value: string, password: string) {
  const fields = names(value);
  validatePassword(password);
  const passwordHash = await hashPassword(password),
    now = new Date();
  return transaction(db, async (session) => {
    const slot = await setup(db).updateOne(
      { _id: setupId, count: { $lt: 5 } },
      { $inc: { count: 1 } },
      { session },
    );
    if (!slot.modifiedCount)
      throw new Problem(409, "All five accounts are in use.");
    const result = await users(db).insertOne(
      { ...fields, passwordHash, version: 1, createdAt: now, updatedAt: now },
      { session },
    );
    return result.insertedId;
  });
}
export async function issue(
  db: Db,
  user: User,
  installation: string,
  existingPush?: { endpoint: string; keys: { auth: string; p256dh: string } },
) {
  const token = randomBytes(32).toString("base64url");
  await transaction(db, async (session) => {
    // On the first login after migration the old device has no installation cookie.
    // Match both subscription secrets and endpoint. Never transfer ownership on login.
    if (existingPush) {
      const { endpoint, keys } = existingPush;
      await db.collection("pushSubscriptions").updateOne(
        {
          endpoint,
          "keys.auth": keys.auth,
          "keys.p256dh": keys.p256dh,
          installation: { $exists: false },
        },
        { $set: { installation } },
        { session },
      );
    }
    // Retire stale sessions on this installation, including expired account switches.
    await sessions(db).deleteMany({ installation }, { session });
    await db
      .collection("pushSubscriptions")
      .updateMany(
        { installation, userId: { $ne: user._id }, active: true },
        { $set: { active: false, updatedAt: new Date() } },
        { session },
      );
    await sessions(db).insertOne(
      {
        _id: digest(token),
        userId: user._id,
        version: user.version,
        installation,
        expiresAt: new Date(Date.now() + lifetime * 1000),
      },
      { session },
    );
  });
  return token;
}
export async function withLogin<T>(
  db: Db,
  login: Login,
  work: (session: ClientSession) => Promise<T>,
) {
  return transaction(db, async (session) => {
    // Serialize device changes against logout and session revocation.
    const current = await sessions(db).updateOne(
      { _id: login._id, expiresAt: { $gt: new Date() } },
      { $set: { usedAt: new Date() } },
      { session },
    );
    if (!current.matchedCount) throw new Problem(401, "Sign in again.");
    return work(session);
  });
}
export async function revoke(
  db: Db,
  login: Login,
  all = false,
  passwordHash?: string,
) {
  const { userId, installation } = login;
  await withLogin(db, login, async (session) => {
    if (all && passwordHash) {
      const result = await users(db).updateOne(
        { _id: userId, version: login.version },
        { $inc: { version: 1 }, $set: { passwordHash, updatedAt: new Date() } },
        { session },
      );
      if (!result.matchedCount) throw new Problem(401, "Sign in again.");
    }
    await sessions(db).deleteMany(all ? { userId } : { _id: login._id }, {
      session,
    });
    await db
      .collection("pushSubscriptions")
      .updateMany(
        { userId, installation, active: true },
        { $set: { active: false, updatedAt: new Date() } },
        { session },
      );
  });
}
