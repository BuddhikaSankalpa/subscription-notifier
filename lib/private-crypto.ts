import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ObjectId } from "mongodb";
import { Problem } from "./auth";
import { privateContent, type PrivateContent } from "./private-input";

export type EncryptedDetail = {
  _id: ObjectId;
  userId: ObjectId;
  encryptionVersion: number;
  keyId: string;
  iv: string;
  authTag: string;
  ciphertext: string;
  createdAt: Date;
  updatedAt: Date;
};
const version = 1, keyId = "primary-v1";
const unavailable = () => new Problem(503, "Private Details is unavailable. Ask the app owner to check its encryption configuration and key backup.");
function decode(value: string, length?: number) {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw unavailable();
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value || (length !== undefined && bytes.length !== length)) throw unavailable();
  return bytes;
}
export function privateKey() {
  const value = process.env.PRIVATE_DETAILS_ENCRYPTION_KEY;
  if (!value) throw unavailable();
  return decode(value, 32);
}
function aad(userId: ObjectId, id: ObjectId) {
  return Buffer.from(JSON.stringify(["privateDetails", String(userId), String(id), version, keyId]));
}
export function encryptDetail(content: PrivateContent, userId: ObjectId, id: ObjectId) {
  const key = privateKey(), iv = randomBytes(12);
  const parsed = privateContent.parse(content);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(userId, id));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(parsed), "utf8"), cipher.final()]);
  return {
    encryptionVersion: version, keyId,
    iv: iv.toString("base64"), authTag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}
export function decryptDetail(record: EncryptedDetail, userId: ObjectId, id: ObjectId): PrivateContent {
  try {
    if (!record.userId.equals(userId) || !record._id.equals(id) || record.encryptionVersion !== version || record.keyId !== keyId || record.ciphertext.length > 90000) throw unavailable();
    const decipher = createDecipheriv("aes-256-gcm", privateKey(), decode(record.iv, 12));
    decipher.setAAD(aad(userId, id));
    decipher.setAuthTag(decode(record.authTag, 16));
    const raw = Buffer.concat([decipher.update(decode(record.ciphertext)), decipher.final()]);
    return privateContent.parse(JSON.parse(raw.toString("utf8")));
  } catch {
    throw unavailable();
  }
}
