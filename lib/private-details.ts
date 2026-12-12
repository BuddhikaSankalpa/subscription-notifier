import "server-only";
import { ObjectId, type Db } from "mongodb";
import { Problem, withLogin, type Login } from "./auth";
import { encryptDetail, decryptDetail, privateKey, type EncryptedDetail } from "./private-crypto";
import { privateRequest, privateBodyLimit, privateEntryLimit } from "./private-input";

async function body(req: Request) {
  if (!req.headers.get("content-type")?.includes("application/json")) throw new Problem(400, "Send a JSON request.");
  if (Number(req.headers.get("content-length")) > privateBodyLimit) throw new Problem(413, "Private Details request is too large.");
  const reader = req.body?.getReader();
  if (!reader) throw new Problem(400, "Invalid Private Details request.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > privateBodyLimit) {
        await reader.cancel();
        throw new Problem(413, "Private Details request is too large.");
      }
      chunks.push(value);
    }
    const parsed = privateRequest.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (!parsed.success) throw new Problem(400, "Check the title, detail fields, and their length limits.");
    return parsed.data;
  } catch (e) {
    if (e instanceof Problem) throw e;
    throw new Problem(400, "Invalid Private Details request.");
  } finally {
    reader.releaseLock();
  }
}
const indexes = new WeakMap<Db, Promise<string>>();
export async function privateDetails(db: Db, login: Login, req: Request) {
  if (req.method !== "POST") throw new Problem(405, "Use POST for Private Details operations.");
  privateKey(); // Fail closed for every operation, including deletion.
  const input = await body(req);
  const records = db.collection<EncryptedDetail>("privateDetails");
  if (!indexes.has(db)) indexes.set(db, records.createIndex({ userId: 1, updatedAt: -1 }).catch(e => { indexes.delete(db); throw e; }));
  await indexes.get(db);
  const userId = login.userId;
  return withLogin(db, login, async session => {
    if (input.operation === "list") {
      const documents = await records.find({ userId }, { session }).sort({ updatedAt: -1 }).limit(privateEntryLimit + 1).toArray();
      if (documents.length > privateEntryLimit) throw new Problem(503, "Private Details entry limit exceeded. Ask the app owner to review the records.");
      const search = input.search.toLocaleLowerCase();
      const items = documents.map(record => {
        const { title, username } = decryptDetail(record, userId, record._id);
        return { id: String(record._id), title, username };
      }).filter(item => item.title.toLocaleLowerCase().includes(search) || item.username.toLocaleLowerCase().includes(search));
      return { items };
    }
    if (input.operation === "create") {
      // A per-owner metadata counter serializes creates from different sessions.
      const quota = db.collection<{ _id: ObjectId; count: number }>("privateDetailsLimits");
      const count = await quota.findOneAndUpdate({ _id: userId }, { $inc: { count: 1 } }, { session, upsert: true, returnDocument: "after" });
      if (!count || count.count > privateEntryLimit) throw new Problem(409, `Each account can save up to ${privateEntryLimit} details.`);
      const _id = new ObjectId(), now = new Date();
      await records.insertOne({ _id, userId, ...encryptDetail(input.content, userId, _id), createdAt: now, updatedAt: now }, { session });
      return { id: String(_id) };
    }
    const _id = new ObjectId(input.id), scope = { _id, userId };
    const record = await records.findOne(scope, { session });
    if (!record) throw new Problem(404, "Detail not found.");
    if (input.operation === "view") return { id: input.id, content: decryptDetail(record, userId, _id) };
    if (input.operation === "edit") {
      // Verify the old envelope before replacing it; a bad key must not overwrite data.
      decryptDetail(record, userId, _id);
      await records.updateOne(scope, { $set: { ...encryptDetail(input.content, userId, _id), updatedAt: new Date() } }, { session });
      return { ok: true };
    }
    decryptDetail(record, userId, _id);
    await records.deleteOne(scope, { session });
    await db.collection<{ _id: ObjectId; count: number }>("privateDetailsLimits").updateOne({ _id: userId }, { $inc: { count: -1 } }, { session });
    return { ok: true };
  });
}
