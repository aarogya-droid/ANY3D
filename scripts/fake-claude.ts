import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createServer } from "vite";
import { connect } from "../tests/connect.ts";
import * as models from "../tests/models.ts";
import { ClaudeCode } from "./ask-claude.ts";
import { startLocal } from "./local-server.ts";

/**
 * A stand-in for the Claude app, for trying everything without going online: npm run demo.
 * It runs our real server, signs in through the real Continue page, and serves a small chat page
 * that shows the view the way Claude does. A few ideas are ready-made. For anything else it asks
 * the Claude Code on this computer, once its owner has signed in to that.
 */
const PORT = Number(process.env.PORT) || 5199, ORIGINS = ["127.0.0.1", "localhost"].map((host) => `http://${host}:${PORT}`);
const server = await startLocal(mkdtempSync(join(tmpdir(), "itd-")));
const signedIn = await connect(server.origin);
let token = Promise.resolve(signedIn.token), since = Date.now();
/** A sign-in lasts an hour and this page may stay open all day, so it's renewed in time. The real Claude does that too. */
function freshToken(): Promise<string> {
  if (Date.now() - since > 45 * 60_000) {
    since = Date.now();
    token = signedIn.refresh().catch((error) => { since = 0; throw error; });
  }
  return token;
}
const claude = new Client({ name: "fake-claude", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
await claude.connect(new StreamableHTTPClientTransport(new URL(`${server.origin}/mcp`), {
  fetch: async (url, init) => {
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${await freshToken()}`);
    return fetch(url, { ...init, headers });
  },
}));

// Tests of this page can put a stand-in in place of Claude Code.
const claudeCode = new ClaudeCode(`${server.origin}/mcp`, freshToken, process.env.STAND_IN ? [process.execPath, process.env.STAND_IN] : undefined);

/** Views by address. The real app keeps them too, until it's restarted, so a new view needs a new address. */
const views = new Map<string, unknown>();
async function viewFor(name: string): Promise<unknown> {
  const { tools } = await claude.listTools(), { resourceUri: uri } = tools.find((tool) => tool.name === name)!._meta!.ui as { resourceUri: string };
  if (!views.has(uri)) views.set(uri, (await claude.readResource({ uri })).contents[0]);
  return views.get(uri);
}

async function answer(path: string, body: string): Promise<unknown> {
  if (path === "/models") return models;
  if (path === "/claude") return claudeCode.status();
  if (path === "/view") return viewFor(JSON.parse(body).name);
  if (path === "/call") return claude.callTool(JSON.parse(body));
  throw new Error(`Nothing at ${path}`);
}

const page = await createServer({
  configFile: false,
  root: "scripts/fake-claude",
  logLevel: "warn",
  server: { host: "127.0.0.1", port: PORT, strictPort: true },
  plugins: [{
    name: "fake-claude",
    configureServer({ middlewares }) {
      middlewares.use("/api", async (request, response) => {
        // Other websites can send requests here too, and answering costs the person part of their Claude limit.
        if (request.method === "POST" && !ORIGINS.includes(request.headers.origin ?? "")) { response.writeHead(403).end("Only the practice page can do this."); return; }
        let body = "";
        for await (const chunk of request) body += chunk;
        try {
          if (request.url === "/ask") {
            const { words, chat } = JSON.parse(body) as { words: string; chat?: string }, stop = new AbortController();
            response.on("close", () => stop.abort());
            response.setHeader("Content-Type", "application/x-ndjson");
            for await (const news of claudeCode.ask(words, /^[0-9a-f-]{36}$/.test(chat ?? "") ? chat : undefined, stop.signal)) response.write(`${JSON.stringify(news)}\n`);
            response.end();
            return;
          }
          response.setHeader("Content-Type", "application/json").end(JSON.stringify(await answer(request.url ?? "", body)));
        } catch (error) {
          if (!response.headersSent) response.writeHead(500);
          response.end(String(error));
        }
      });
    },
  }],
});
await page.listen();
console.log(`The practice chat is ready: http://127.0.0.1:${PORT}`);
