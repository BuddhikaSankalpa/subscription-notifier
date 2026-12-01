import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { parse } from "dotenv";
import push from "web-push";
const read = (path) =>
  fs.existsSync(path) ? parse(fs.readFileSync(path)) : {};
function setup() {
  const local = read(".env.local");
  const base = read(".env");
  const source = read("atlas-credentials.env");
  const additions = {};
  const allowed = Object.keys(read(".env.example"));
  const value = (k) => process.env[k] ?? local[k] ?? additions[k] ?? base[k];
  for (const k of allowed) {
    if (local[k] !== undefined || process.env[k] !== undefined) continue;
    if (base[k] !== undefined) additions[k] = base[k];
    else if (k.startsWith("MONGODB_") && source[k]) additions[k] = source[k];
  }
  function missing(k, v) {
    if (value(k) === undefined || (value(k) === "" && v !== ""))
      additions[k] = v;
  }
  if (!!value("VAPID_PRIVATE_KEY") !== !!value("NEXT_PUBLIC_VAPID_PUBLIC_KEY"))
    throw Error();
  if (!value("VAPID_PRIVATE_KEY")) {
    const keys = push.generateVAPIDKeys();
    missing("VAPID_PRIVATE_KEY", keys.privateKey);
    missing("NEXT_PUBLIC_VAPID_PUBLIC_KEY", keys.publicKey);
  }
  for (const k of ["CRON_SECRET", "AUTH_SECRET", "APP_PASSWORD"])
    missing(k, randomBytes(32).toString("base64url"));
  let uriDb;
  try {
    uriDb = decodeURIComponent(new URL(value("MONGODB_URI")).pathname.slice(1));
  } catch {}
  missing("MONGODB_DB_NAME", uriDb || "alert_app");
  missing("APP_ORIGIN", "http://localhost:3000");
  missing("VAPID_SUBJECT", "");
  const lines = Object.entries(additions).map(([k, v]) => {
    // Next expands dollar references in dotenv files.
    const escaped = v.replaceAll("$", "\\$");
    const quote = ["'", '"', "`"].find((q) => !escaped.includes(q));
    if (!quote || /[\r\n]/.test(v)) throw Error();
    return k + "=" + quote + escaped + quote;
  });
  if (lines.length)
    fs.appendFileSync(".env.local", "\n" + lines.join("\n") + "\n", {
      mode: 0o600,
    });
  console.log(
    "Local setup complete. Review .env.local and set a valid VAPID_SUBJECT before enabling push.",
  );
}
try {
  setup();
} catch {
  console.error(
    "Setup stopped. Check file access, dotenv quoting and the existing VAPID key pair. Existing values are preserved.",
  );
  process.exitCode = 1;
}
