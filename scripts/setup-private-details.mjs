import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { parse } from "dotenv";

const name = "PRIVATE_DETAILS_ENCRYPTION_KEY";
try {
  const read = path => fs.existsSync(path) ? parse(fs.readFileSync(path)) : {};
  const local = read(".env.local"), base = read(".env");
  const values = [process.env[name], local[name], base[name]].filter(v => v !== undefined && v !== "");
  const valid = value => /^[A-Za-z0-9+/]{43}=$/.test(value) && Buffer.from(value, "base64").length === 32 && Buffer.from(value, "base64").toString("base64") === value;
  if (values.some(v => !valid(v))) throw Error();
  if (new Set(values).size > 1) throw Error();
  if (values.length) {
    console.log("Existing Private Details key preserved. No files changed.");
  } else {
    fs.appendFileSync(".env.local", `\n${name}='${randomBytes(32).toString("base64")}'\n`, { mode: 0o600 });
    console.log("Private Details key added to ignored .env.local. Back it up separately and configure the same key privately in Vercel.");
  }
} catch {
  console.error("Key setup stopped. Check local file permissions and existing key configuration privately. Existing values were preserved.");
  process.exitCode = 1;
}
