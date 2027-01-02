// The same server as the online one, run by the person's own app on their own computer.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { MOST_BYTES } from "../engine/opened.ts";
import { ModelError } from "../engine/sandbox.ts";
import type { Env } from "../server/env.ts";
import { makeServer } from "../server/tools.ts";
import { localDatabase } from "./d1.ts";

/** Everything stays in one folder the person can find: their projects, and the files they saved. */
const home = process.env.ANY3D_FOLDER || join(homedir(), "ANY3D");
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

/** Finds a model file by its path, or by its name in the folders where files usually are. Reads nothing else. */
function readFile(path: string): { name: string; bytes: Uint8Array } {
  const asked = path.trim().replace(/^(["'])(.*)\1$/, "$2").replace(/^~(?=[\\/])/, homedir());
  if (!/\.(stl|3mf)$/i.test(asked)) throw new ModelError("Only STL and 3MF files can be opened. Most 3D programs can save or export as one of those.");
  // A shared folder on another computer would be told who is asking.
  if (/^[\\/]{2}/.test(asked)) throw new ModelError("Files on other computers can't be opened. Ask the person to copy it to this computer first.");
  const places = isAbsolute(asked) ? [asked] : ["Downloads", "Desktop", "Documents", "."].map((folder) => join(homedir(), folder, asked)).concat(join(home, asked), join(home, "print files", asked));
  const found = places.find((place) => statSync(place, { throwIfNoEntry: false })?.isFile());
  if (!found) throw new ModelError(`There's no file ${isAbsolute(asked) ? `at ${asked}` : `called ${asked} in Downloads, Desktop or Documents`}. Ask the person for its full path, or let them use the Open a file button: call open_projects to show it.`);
  if (statSync(found).size > MOST_BYTES) throw new ModelError(`This file is too big. The most is ${MOST_BYTES / 1e6} MB.`);
  return { name: basename(found), bytes: new Uint8Array(readFileSync(found)) };
}

const env = { DB, saveFile, readFile } as unknown as Env;
serveStdio(() => makeServer(env, PERSON, ""));
