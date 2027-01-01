import { spawnSync } from "node:child_process";
import { unstable_dev, type Unstable_DevWorker } from "wrangler";

/**
 * Runs the server on this computer in Cloudflare's real runtime, with its own database in `state`.
 * Keep `state` a short path: Windows can't open the database files if the full path is too long.
 */
export async function startLocal(state: string, port?: number): Promise<{ origin: string; stop: () => Promise<void> }> {
  const migrated = spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "migrations", "apply", "idea-to-door", "--local", "--persist-to", state], {
    env: { ...process.env, CI: "1", WRANGLER_HIDE_BANNER: "true", WRANGLER_SEND_METRICS: "false" },
    encoding: "utf8",
  });
  if (migrated.status !== 0) throw new Error(`The local database couldn't be set up:\n${migrated.stdout}\n${migrated.stderr}`);

  const worker: Unstable_DevWorker = await unstable_dev("src/server/index.ts", {
    config: "wrangler.jsonc",
    ip: "127.0.0.1",
    ...(port && { port }),
    persist: true,
    persistTo: state,
    logLevel: "warn",
    experimental: { disableExperimentalWarning: true },
  });
  return { origin: `http://127.0.0.1:${worker.port}`, stop: () => worker.stop() };
}
