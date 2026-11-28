import fs from "node:fs";
import path from "node:path";
import dns from "node:dns";
import { Agent, setGlobalDispatcher } from "undici";

// Venue Wi-Fi DNS sometimes can't resolve fal's media host (v3b.fal.media). When the system resolver fails,
// fall back to public DNS so finished images/videos still download. Applies to every fetch (fal client included).
const publicDns = new dns.promises.Resolver();
publicDns.setServers(["1.1.1.1", "8.8.8.8"]);
function lookupWithFallback(hostname: string, options: any, cb: any) {
  dns.lookup(hostname, options, (err: any, address: any, family: any) => {
    if (!err) return cb(null, address, family);
    publicDns
      .resolve4(hostname)
      .then((ips) => (options?.all ? cb(null, ips.map((ip) => ({ address: ip, family: 4 }))) : cb(null, ips[0], 4)))
      .catch(() => cb(err));
  });
}
setGlobalDispatcher(new Agent({ connect: { lookup: lookupWithFallback as any }, keepAliveTimeout: 10_000 }));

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

// A helper process (Remotion compositor, Claude CLI, uv) closing its pipe early must never kill a run:
// the failing step throws/falls back on its own; a stray EPIPE is logged and ignored.
process.on("uncaughtException", (e: any) => {
  if (e?.code === "EPIPE" || e?.code === "ERR_STREAM_DESTROYED") {
    console.error(`[guard] ignored ${e.code} from a child process pipe`);
    return;
  }
  console.error(e);
  process.exit(1);
});
process.on("unhandledRejection", (e: any) => {
  if (e?.code === "EPIPE" || e?.code === "ERR_STREAM_DESTROYED") {
    console.error(`[guard] ignored ${e.code} (rejection) from a child process pipe`);
    return;
  }
  console.error("[guard] unhandled rejection:", e?.message ?? e);
});
