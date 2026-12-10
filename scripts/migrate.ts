import { loadEnvConfig } from "@next/env";
import { connection } from "../lib/db";
import { migrate } from "../lib/migration";
async function main() {
  const [mode, flag, owner, ...extra] = process.argv.slice(2);
  if (
    !["--dry-run", "--apply"].includes(mode) ||
    flag !== "--owner" ||
    !owner ||
    extra.length
  )
    throw Error();
  const { loadedEnvFiles } = loadEnvConfig(process.cwd(), false, {
    info() {},
    error() {},
  });
  const local = loadedEnvFiles.find((f) => f.path === ".env.local");
  if (
    !local?.env?.APP_PASSWORD ||
    !local.env.MONGODB_URI ||
    !local.env.MONGODB_DB_NAME
  )
    throw Error();
  // Refuse a different target or password inherited from the shell or higher-priority files.
  for (const key of ["MONGODB_URI", "MONGODB_DB_NAME", "APP_PASSWORD"]) {
    if (local.env[key] !== process.env[key]) throw Error();
  }
  const { client, db } = await connection();
  try {
    console.log(
      await migrate(db, owner, local.env.APP_PASSWORD, mode === "--apply"),
    );
  } finally {
    await client.close();
  }
}
main().catch(() => {
  console.error(
    "Migration stopped. Check mode, owner name, ignored .env.local, Atlas permissions, indexes and ownership consistency. No secrets are logged.",
  );
  process.exitCode = 1;
});
