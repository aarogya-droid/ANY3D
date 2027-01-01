// The same server as the online one, run by the person's own app on their own computer.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import type { Env } from "../server/env.ts";
import { makeServer } from "../server/tools.ts";
import { localDatabase } from "./d1.ts";

/** Everything stays in one folder the person can find: their projects, and the files they saved. */
const home = process.env.IDEA_TO_DOOR_FOLDER || join(homedir(), "Idea to Door");
/** There's only one person here. */
const PERSON = "me";

const DB = localDatabase(join(home, "projects.db"), join(import.meta.dirname, "../../migrations"));
await DB.prepare("INSERT INTO people (id, share) VALUES (?, 0) ON CONFLICT DO NOTHING").bind(PERSON).run();

function saveFile({ name, bytes }: { name: string; bytes: Uint8Array }): string {
  const folder = join(home, "print files"), dot = name.lastIndexOf(".");
  mkdirSync(folder, { recursive: true });
  // Never writes over an earlier file.
  let path = join(folder, name);
  for (let n = 2; existsSync(path); n++) path = join(folder, `${name.slice(0, dot)} ${n}${name.slice(dot)}`);
  writeFileSync(path, bytes);
  return path;
}

const env = { DB, saveFile } as unknown as Env;
serveStdio(() => makeServer(env, PERSON, ""));
