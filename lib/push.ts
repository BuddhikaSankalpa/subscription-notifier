import "server-only";
import { createECDH } from "node:crypto";
import push from "web-push";
type Target = { endpoint: string; keys: { auth: string; p256dh: string } };
export type Outcome =
  | "accepted"
  | "expired"
  | "transient"
  | "rejected"
  | "configuration";
export async function sendPush(
  target: Target,
  payload: object,
  send = push.sendNotification,
): Promise<Outcome> {
  const subject = process.env.VAPID_SUBJECT ?? "",
    publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
    privateKey = process.env.VAPID_PRIVATE_KEY;
  if (
    !publicKey ||
    !/^[\w-]{87}$/.test(publicKey) ||
    !privateKey ||
    !/^[\w-]{43}$/.test(privateKey) ||
    !/^(mailto:[^\s@]+@[^\s@]+\.[^\s@]+|https:\/\/[^\s/]+(?:\/[^\s]*)?)$/i.test(
      subject,
    )
  )
    return "configuration";
  try {
    const contact = new URL(subject);
    if (
      contact.username ||
      contact.password ||
      contact.hostname === "localhost"
    )
      return "configuration";
    const pair = createECDH("prime256v1");
    pair.setPrivateKey(Buffer.from(privateKey, "base64url"));
    if (pair.getPublicKey().toString("base64url") !== publicKey)
      return "configuration";
  } catch {
    return "configuration";
  }
  try {
    await send(target, JSON.stringify(payload), {
      vapidDetails: { subject, publicKey, privateKey },
      TTL: 3600,
      timeout: 5000,
    });
    return "accepted";
  } catch (e) {
    const status = (e as { statusCode?: number } | null)?.statusCode;
    if (status === 404 || status === 410) return "expired";
    if (status === 401 || status === 403) return "configuration";
    return !status || status === 429 || status === 408 || status >= 500
      ? "transient"
      : "rejected";
  }
}
