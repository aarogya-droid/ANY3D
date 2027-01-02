import { plasticFor } from "../engine/checks.ts";
import type { Built, Model } from "../engine/engine.ts";
import { toBase64 } from "../engine/files.ts";
import { opensFiles, packShape, unpackShape, type Files } from "../engine/opened.ts";
import { renderCard } from "../engine/render.ts";
import { ModelError } from "../engine/sandbox.ts";
import type { Vec3 } from "../engine/vec.ts";

/** `version` is the one that was loaded. `head` is the one in use now, and changes are only made to that. */
export interface Saved {
  id: string; version: number; head: number; newest: number; folder: string | null;
  selected: string | null; spot: TappedSpot | null; undo: number | null; redo: number | null;
  model: Model; outcome: Outcome;
}
/** `failed` are print checks like "warn walls". `helped` only passed because we added supports or a rim. `plastic` is in grams. Older versions don't have those two. */
export interface Outcome { result: Built["result"]; failed: string[]; helped?: string[]; plastic?: number; prints: Record<string, string> }
/** Where on a part someone tapped: along its box from 0 to 1, in mm, and which way that face points. */
export interface TappedSpot { at: Vec3; n: Vec3; point: Vec3; edge: boolean }
export interface Link { model: string; version: number; format: "stl" | "3mf"; part: string | null; supports: boolean }
export interface Past { version: number; label: string; by: string; when: string }
export interface Project { id: string; name: string; folder: string | null; when: string; result: Built["result"] }

/** Building is what costs money, so builds are limited per person and in total. Watching Claude write asks for many small ones. */
const LIMITS = { build: { perMinute: 60, perDay: 600, everyonePerDay: 5000 }, watch: { perMinute: 240, perDay: 6000, everyonePerDay: 60_000 } };
/** One row in D1 can be 2 MB. */
const FILE_CHUNK = 1_000_000;
const LINK_LIFE = 60 * 60;
const MOST_FOLDERS = 100;
/** People get the newest ones. Older ones can still be found by searching. */
const PER_LIST = 200;

export async function addPerson(db: D1Database, share: boolean): Promise<string> {
  const id = crypto.randomUUID();
  await db.prepare("INSERT INTO people (id, share) VALUES (?, ?)").bind(id, share ? 1 : 0).run();
  return id;
}

export function outcomeOf(built: Built): Outcome {
  const checks = built.pieces.flatMap((piece) => piece.checks), named = (found: typeof checks, how: (check: (typeof checks)[number]) => string) => [...new Set(found.map((check) => `${how(check)} ${check.id}`))];
  const failed = named(checks.filter((check) => check.result !== "pass"), (check) => check.result), helped = named(checks.filter((check) => check.helped), () => "helped");
  return { result: built.result, failed, helped, plastic: plasticFor(built.pieces), prints: Object.fromEntries(built.parts.map((part) => [part.name, part.fingerprint])) };
}

const pictureOf = (built: Built) => toBase64(renderCard(built.mesh, built.parts.map((part) => part.color)));

// Models and their versions

const NEW_VERSION = "INSERT INTO versions (model, version, parent, design, outcome, made_by, label)";

export async function saveNew(db: D1Database, owner: string, model: Model, built: Built, { madeBy = "claude", label = madeBy === "claude" ? "Made by Baldwin" : "Started by hand", folder = null, files }: { madeBy?: "claude" | "hand"; label?: string; folder?: string | null; files?: Files } = {}): Promise<{ id: string; version: number }> {
  const id = shortId(10);
  const inFolder = folder && (await folderNamed(db, owner, folder));
  await db.batch([
    db.prepare("INSERT INTO models (id, owner, name, folder, newest, head, picture) VALUES (?, ?, ?, ?, 1, 1, ?)").bind(id, owner, model.name, inFolder, pictureOf(built)),
    db.prepare(`${NEW_VERSION} VALUES (?, 1, NULL, ?, ?, ?, ?)`).bind(id, JSON.stringify(model), JSON.stringify(outcomeOf(built)), madeBy, label),
    ...[...(files ?? [])].flatMap(([file, shape]) => inChunks(packShape(shape), FILE_CHUNK).map((data, chunk) => db.prepare("INSERT INTO files (id, chunk, model, data) VALUES (?, ?, ?, ?)").bind(file, chunk, id, data))),
  ]);
  return { id, version: 1 };
}

/** The opened files that a model's code uses. They belong to one project, so other projects can't reach them. */
export async function filesOf(db: D1Database, id: string, model: Pick<Model, "parts">): Promise<Files> {
  const files = new Map<string, ReturnType<typeof unpackShape>>();
  for (const file of new Set(model.parts.flatMap((part) => opensFiles(part.code)))) {
    const { results } = await db.prepare("SELECT data FROM files WHERE model = ? AND id = ? ORDER BY chunk").bind(id, file).all<{ data: string }>();
    if (results.length) files.set(file, unpackShape(results.map((row) => row.data).join("")));
  }
  return files;
}

/** Keeps one piece of a file that's on its way in, and hands over all of them once the last one is here. */
export async function addUpload(db: D1Database, owner: string, id: string, chunk: number, chunks: number, data: string): Promise<string[] | null> {
  // One file at a time. Whatever was left behind by an earlier try goes.
  if (chunk === 0) await db.prepare("DELETE FROM uploads WHERE owner = ? OR created_at < datetime('now', '-1 day')").bind(owner).run();
  await db.prepare("INSERT INTO uploads (owner, id, chunk, data) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET data = excluded.data").bind(owner, id, chunk, data).run();
  if (chunk < chunks - 1) return null;
  const { results } = await db.prepare("SELECT data FROM uploads WHERE owner = ? AND id = ? ORDER BY chunk").bind(owner, id).all<{ data: string }>();
  await db.prepare("DELETE FROM uploads WHERE owner = ?").bind(owner).run();
  if (results.length !== chunks) throw new ModelError("The file didn't arrive in one piece. Try again.");
  return results.map((row) => row.data);
}

const inChunks = (text: string, size: number) => Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size));

/** Adds a version made from the one in use. Versions are never changed, so undo always works. */
export async function saveNext(db: D1Database, before: Saved, model: Model, built: Built, madeBy: "claude" | "hand", label: string): Promise<number> {
  const version = before.newest + 1, unchanged = "id = ? AND newest = ? AND head = ?", now = [before.id, before.newest, before.version] as const;
  // Both lines only work if nobody changed the model in the meantime, so two edits can't mix.
  const [added] = await db.batch([
    db.prepare(`${NEW_VERSION} SELECT id, ?, ?, ?, ?, ?, ? FROM models WHERE ${unchanged}`).bind(version, before.version, JSON.stringify(model), JSON.stringify(outcomeOf(built)), madeBy, label.slice(0, 120), ...now),
    db.prepare(`UPDATE models SET newest = ?, head = ?, name = ?, picture = ?, updated_at = datetime('now') WHERE ${unchanged}`).bind(version, version, model.name, pictureOf(built), ...now),
  ]);
  if (!added?.meta.changes) throw new ModelError("The model changed while this edit was being made. Call get_model and try again.");
  return version;
}

/** Undo, redo and the history only change which version is in use. */
export async function goTo(db: D1Database, before: Saved, version: number, built: Built): Promise<void> {
  await db.prepare("UPDATE models SET head = ?, picture = ?, updated_at = datetime('now') WHERE id = ?").bind(version, pictureOf(built), before.id).run();
}

export async function load(db: D1Database, owner: string, id: string, version?: number): Promise<Saved> {
  const row = await db.prepare(
    `SELECT m.name, m.newest, m.head, m.selected, m.spot, f.name AS folder, v.version, v.parent, v.design, v.outcome,
       (SELECT MAX(next.version) FROM versions next WHERE next.model = m.id AND next.parent = v.version) AS redo
     FROM models m JOIN versions v ON v.model = m.id AND v.version = COALESCE(?, m.head)
     LEFT JOIN folders f ON f.id = m.folder WHERE m.id = ? AND m.owner = ?`,
  ).bind(version ?? null, id, owner).first<{
    name: string; newest: number; head: number; selected: string | null; spot: string | null; folder: string | null;
    version: number; parent: number | null; design: string; outcome: string; redo: number | null;
  }>();
  if (!row) throw new ModelError(`There is no model "${id}"${version ? ` version ${version}` : ""} for this person. Make one with make_model.`);
  return {
    id, version: row.version, head: row.head, newest: row.newest, folder: row.folder, selected: row.selected, spot: row.spot === null ? null : JSON.parse(row.spot),
    undo: row.parent, redo: row.redo, model: { ...JSON.parse(row.design), name: row.name }, outcome: JSON.parse(row.outcome),
  };
}

/**
 * What a 3D view should show: the version it was opened with plus changes made by hand since. Once
 * Claude makes a newer one, that opens in its own view and this one stays as it last looked.
 */
export async function shownVersion(db: D1Database, owner: string, id: string, opened: number): Promise<number> {
  const row = await db.prepare(
    `SELECT COALESCE((SELECT v.parent FROM versions v WHERE v.model = m.id AND v.version > ? AND v.made_by = 'claude' ORDER BY v.version LIMIT 1), m.head) AS version
     FROM models m WHERE m.id = ? AND m.owner = ?`,
  ).bind(opened, id, owner).first<{ version: number }>();
  return row?.version ?? opened;
}

/** The newest model Claude made for someone after a moment, in milliseconds. Ones started by hand or from a file don't count. */
export async function madeSince(db: D1Database, owner: string, since: number): Promise<string | null> {
  const from = new Date(since).toISOString().slice(0, 19).replace("T", " ");
  // The first date is there for speed: it has an index, and nothing new can be older than that.
  const row = await db.prepare(
    `SELECT m.id FROM models m JOIN versions v ON v.model = m.id AND v.version = 1
     WHERE m.owner = ? AND m.updated_at > ? AND v.created_at > ? AND v.made_by = 'claude' ORDER BY v.created_at DESC, m.rowid DESC LIMIT 1`,
  ).bind(owner, from, from).first<{ id: string }>();
  return row?.id ?? null;
}

/** The newest version Claude made of a model after the one that's given. */
export async function changedSince(db: D1Database, owner: string, id: string, version: number): Promise<number | null> {
  const row = await db.prepare("SELECT MAX(v.version) AS version FROM versions v JOIN models m ON m.id = v.model WHERE m.id = ? AND m.owner = ? AND v.version > ? AND v.made_by = 'claude'").bind(id, owner, version).first<{ version: number | null }>();
  return row?.version ?? null;
}

export async function history(db: D1Database, id: string): Promise<Past[]> {
  const { results } = await db.prepare("SELECT version, label, made_by AS by, created_at AS \"when\" FROM versions WHERE model = ? ORDER BY version DESC LIMIT 100").bind(id).all<Past>();
  return results;
}

export async function select(db: D1Database, owner: string, id: string, part: string | null, spot: TappedSpot | null): Promise<void> {
  await db.prepare("UPDATE models SET selected = ?, spot = ? WHERE id = ? AND owner = ?").bind(part, spot && JSON.stringify(spot), id, owner).run();
}

export async function remove(db: D1Database, owner: string, id: string): Promise<void> {
  await db.prepare("DELETE FROM models WHERE id = ? AND owner = ?").bind(id, owner).run();
}

// Projects and folders

export async function projects(db: D1Database, owner: string, find = ""): Promise<{ folders: string[]; projects: Project[]; total: number }> {
  const like = `%${find.replace(/[\\%_]/g, "\\$&")}%`;
  const [folders, found, all] = await db.batch<any>([
    db.prepare("SELECT name FROM folders WHERE owner = ? ORDER BY name").bind(owner),
    db.prepare(
      `SELECT m.id, m.name, f.name AS folder, m.updated_at AS "when", json_extract(v.outcome, '$.result') AS result
       FROM models m JOIN versions v ON v.model = m.id AND v.version = m.head LEFT JOIN folders f ON f.id = m.folder
       WHERE m.owner = ? AND m.name LIKE ? ESCAPE '\\' ORDER BY m.updated_at DESC, m.rowid DESC LIMIT ${PER_LIST}`,
    ).bind(owner, like),
    db.prepare("SELECT COUNT(*) AS total FROM models WHERE owner = ?").bind(owner),
  ]);
  return { folders: folders!.results.map((folder: { name: string }) => folder.name), projects: found!.results, total: all!.results[0]?.total ?? 0 };
}

export async function pictures(db: D1Database, owner: string, ids: string[]): Promise<Record<string, string>> {
  const { results } = await db.prepare(`SELECT id, picture FROM models WHERE owner = ? AND id IN (${ids.map(() => "?").join(", ")})`).bind(owner, ...ids).all<{ id: string; picture: string | null }>();
  return Object.fromEntries(results.map((row) => [row.id, row.picture ?? ""]));
}

/** Changes a project's name or folder. An empty folder name takes it out of its folder. */
export async function organize(db: D1Database, owner: string, id: string, change: { name?: string | undefined; folder?: string | undefined }): Promise<void> {
  const saved = await load(db, owner, id);
  const folder = change.folder === undefined ? saved.folder : change.folder.trim() || null;
  await db.prepare("UPDATE models SET name = ?, folder = ? WHERE id = ? AND owner = ?").bind(change.name?.trim() || saved.model.name, folder && (await folderNamed(db, owner, folder)), id, owner).run();
}

/** Finds a folder by name, or makes it. */
export async function folderNamed(db: D1Database, owner: string, name: string): Promise<string> {
  const find = () => db.prepare("SELECT id FROM folders WHERE owner = ? AND name = ?").bind(owner, name).first<{ id: string }>();
  const found = await find();
  if (found) return found.id;
  const { count } = (await db.prepare("SELECT COUNT(*) AS count FROM folders WHERE owner = ?").bind(owner).first<{ count: number }>())!;
  if (count >= MOST_FOLDERS) throw new ModelError(`You can have up to ${MOST_FOLDERS} folders.`);
  await db.prepare("INSERT INTO folders (id, owner, name) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").bind(shortId(10), owner, name).run();
  return (await find())!.id;
}

export async function renameFolder(db: D1Database, owner: string, name: string, to: string): Promise<void> {
  const taken = await db.prepare("SELECT 1 FROM folders WHERE owner = ? AND name = ? AND name <> ?").bind(owner, to, name).first();
  if (taken) throw new ModelError(`You already have a folder called ${to}.`);
  await db.prepare("UPDATE folders SET name = ? WHERE owner = ? AND name = ?").bind(to, owner, name).run();
}

/** Only the folder goes. The projects in it stay. */
export async function removeFolder(db: D1Database, owner: string, name: string): Promise<void> {
  await db.prepare("DELETE FROM folders WHERE owner = ? AND name = ?").bind(owner, name).run();
}

// Downloads, limits and devices

export async function addLink(db: D1Database, link: Link): Promise<string> {
  const token = shortId(26), now = Math.floor(Date.now() / 1000);
  await db.batch([
    db.prepare("DELETE FROM links WHERE expires_at < ?").bind(now),
    db.prepare("INSERT INTO links (token, model, version, format, part, supports, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(token, link.model, link.version, link.format, link.part, link.supports ? 1 : 0, now + LINK_LIFE),
  ]);
  return token;
}

export async function openLink(db: D1Database, token: string): Promise<{ link: Link; model: Model } | null> {
  const row = await db.prepare(
    `SELECT l.model, l.version, l.format, l.part, l.supports, v.design, m.name FROM links l JOIN models m ON m.id = l.model
     JOIN versions v ON v.model = l.model AND v.version = l.version WHERE l.token = ? AND l.expires_at > ?`,
  ).bind(token, Math.floor(Date.now() / 1000)).first<Omit<Link, "supports"> & { supports: number; design: string; name: string }>();
  return row && { link: { ...row, supports: !!row.supports }, model: { ...JSON.parse(row.design), name: row.name } };
}

/** Counts one build and stops people, or everyone together, who go over the limits. */
export async function countBuild(db: D1Database, person: string, what: keyof typeof LIMITS = "build"): Promise<void> {
  // On someone's own computer the work costs nobody else anything.
  if ((db as D1Database & { unlimited?: boolean }).unlimited) return;
  const now = `${what === "watch" ? "watch " : ""}${new Date().toISOString()}`, minute = now.slice(0, -8), day = now.slice(0, -14), most = LIMITS[what];
  const add = db.prepare("INSERT INTO usage (person, period, count) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET count = count + 1 RETURNING count");
  const [perMinute, perDay, everyone] = await db.batch<{ count: number }>([add.bind(person, minute), add.bind(person, day), add.bind("*", day)]);
  const count = (result: D1Result<{ count: number }> | undefined) => result?.results[0]?.count ?? 0;
  if (count(perMinute) > most.perMinute) throw new ModelError("That's a lot of changes in one minute. Wait a minute, then try again.");
  if (count(perDay) > most.perDay) throw new ModelError("This person has reached today's limit. It resets at midnight UTC.");
  if (count(everyone) > most.everyonePerDay) throw new ModelError("The tool has reached its limit for today. It resets at midnight UTC.");
}

export async function saveDevice(db: D1Database, person: string, host: string, platform: string, report: unknown): Promise<void> {
  await db.prepare(
    `INSERT INTO devices (person, host, platform, report) VALUES (?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET report = excluded.report, updated_at = datetime('now')`,
  ).bind(person, host, platform, JSON.stringify(report)).run();
}

export async function saveAnswer(db: D1Database, person: string, model: string, usd: number, score: number): Promise<void> {
  await db.prepare(
    `INSERT INTO answers (person, model, usd, score) VALUES (?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET usd = excluded.usd, score = excluded.score, updated_at = datetime('now')`,
  ).bind(person, model, usd, score).run();
}

/** Random letters and digits without look-alikes. Every character adds 5 bits. */
export function shortId(length: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => "abcdefghjkmnpqrstuvwxyz023456789"[byte % 32]).join("");
}
