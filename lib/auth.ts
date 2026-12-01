import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
export const cookieName = "sa_session";
export const lifetime = 60 * 60 * 24 * 14;
export function equal(a: string, b: string) {
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(a), hash(b));
}
export function authReady() {
  return (
    !!process.env.APP_PASSWORD && (process.env.AUTH_SECRET?.length ?? 0) >= 32
  );
}
function signature(exp: string) {
  return createHmac("sha256", process.env.AUTH_SECRET!)
    .update(exp + "|" + process.env.APP_PASSWORD)
    .digest("base64url");
}
export function issue(now = Date.now()) {
  if (!authReady()) throw Error();
  const exp = String(Math.floor(now / 1000) + lifetime);
  return exp + "." + signature(exp);
}
export function authorized(value?: string, now = Date.now()) {
  if (!value || !authReady()) return false;
  const [exp, sig, extra] = value.split(".");
  return (
    extra === undefined &&
    /^\d{10}$/.test(exp) &&
    Number(exp) > now / 1000 &&
    !!sig &&
    equal(sig, signature(exp))
  );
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
