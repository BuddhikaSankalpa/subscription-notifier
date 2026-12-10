import { loadEnvConfig } from "@next/env";
import { connection } from "../lib/db";
import { migrateReminders } from "../lib/reminder-migration";
async function main() {
  const [mode, ...extra] = process.argv.slice(2);
  if (!["--dry-run", "--apply"].includes(mode) || extra.length) throw Error();
  const { loadedEnvFiles } = loadEnvConfig(process.cwd(), false, { info() {}, error() {} });
  const local = loadedEnvFiles.find(f => f.path === ".env.local");
  for (const key of ["MONGODB_URI", "MONGODB_DB_NAME"]) {
    if (!local?.env?.[key] || local.env[key] !== process.env[key]) throw Error();
  }
  const { db, client } = await connection();
  try { console.log(await migrateReminders(db, mode === "--apply")); }
  finally { await client.close(); }
}
main().catch(() => {
  console.error("Reminder migration stopped. Check explicit mode, ignored .env.local target, account ownership, legacy data and MongoDB transaction permissions. No secrets are logged.");
  process.exitCode = 1;
});
