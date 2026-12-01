import { loadEnvConfig } from "@next/env";
import { connection } from "../lib/db";
async function main() {
  loadEnvConfig(process.cwd(), true);
  const { client } = await connection();
  await client.close();
  console.log("Database indexes and initialization marker verified.");
}
main().catch(() => {
  console.error(
    "Database initialization failed. Verify URI, database name, Atlas network access and permissions.",
  );
  process.exitCode = 1;
});
