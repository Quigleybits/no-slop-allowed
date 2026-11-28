import fs from "node:fs";
import path from "node:path";

// Load .env from the repo root without a dependency.
const file = path.resolve(import.meta.dirname, "../../.env");
if (fs.existsSync(file)) {
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
if (!process.env.FAL_KEY) {
  console.error("FAL_KEY missing: add it to .env");
  process.exit(1);
}
