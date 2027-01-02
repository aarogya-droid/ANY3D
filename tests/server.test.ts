import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startLocal } from "../scripts/local-server.ts";
import { fromBase64, toBase64, unpackMesh } from "../src/engine/files.ts";
import { defaults, toolNamed } from "../src/view/tools.ts";
import { connect } from "./connect.ts";
import { diceBox, headphoneHook } from "./models.ts";

const state = mkdtempSync(join(tmpdir(), "itd-"));
let server: Awaited<ReturnType<typeof startLocal>>, claude: Client, page: string;

async function openClient(version: "legacy" | { pin: string } = { pin: "2026-07-28" }, options = {}): Promise<[Client, string]> {
  const { token, page } = await connect(server.origin, options);
  const client = new Client({ name: "test", version: "1" }, { versionNegotiation: { mode: version } });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.origin}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return [client, page];
}

/** Calls a tool and hands back its text, picture and data. */
async function call(name: string, args: Record<string, unknown>, client = claude) {
  const result: any = await client.callTool({ name, arguments: args });
  const text = result.content.find((item: any) => item.type === "text")?.text as string;
  return { text, image: result.content.find((item: any) => item.type === "image"), data: result.structuredContent, failed: !!result.isError };
}

beforeAll(async () => {
  server = await startLocal(state);
  [claude, page] = await openClient();
}, 60_000);
afterAll(async () => {
  await claude?.close();
  await server?.stop();
  rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test("the Continue page says what is kept, offers the opt-out and escapes app names", () => {
  expect(page).toContain("What we keep");
  expect(page).toContain("Don't use my designs to improve this tool");
  expect(page).toContain("Test &#60;app&#62;");
});

test.each(["legacy", { pin: "2026-07-28" }] as const)("Claude finds the tools (protocol %o)", async (version) => {
  const [client] = await openClient(version);
  const { tools } = await client.listTools();
  const forClaude = tools.filter((tool) => !(tool._meta?.ui as any)?.visibility).map((tool) => tool.name);
  // No save_files here: online there's no folder to save into.
  expect(forClaude).toEqual(["make_model", "edit_model", "get_model", "open_projects", "organize_project", "print_price"]);
  // Claude starts a honeycomb with the same numbers as the editor.
  const { size, wall, rim } = defaults(toolNamed("lighten"));
  expect(tools.find((tool) => tool.name === "edit_model")!.description).toContain(`Start with size ${size}, wall ${wall} and rim ${rim}.`);
  for (const tool of tools) {
    expect(tool.title, tool.name).toBeTruthy();
    expect(tool.annotations?.readOnlyHint, tool.name).toBeTypeOf("boolean");
  }
  // Claude's app keeps a view by its address, so that has a number in it that changes with the view. Older addresses still work.
  const [address, ...others] = new Set(tools.flatMap((tool) => (tool._meta?.ui as any)?.resourceUri ?? [])) as Set<string>;
  expect(address).toMatch(/^ui:\/\/any3d\/view-[a-z0-9]+\.html$/);
  expect(others).toEqual([]);
  for (const uri of [address!, "ui://any3d/model.html"]) {
    const { contents } = await client.readResource({ uri });
    expect(contents[0]).toMatchObject({ uri, mimeType: "text/html;profile=mcp-app", text: expect.stringContaining("<title>ANY3D</title>") });
    expect((contents[0]!._meta?.ui as any).preferredDisplayMode).toBe("fullscreen");
  }
  await client.close();
});

const second = () => new Promise((done) => setTimeout(done, 1100));

test("an empty page hears what Claude writes, finds what it made and sees its changes, and nobody else does", async () => {
  const [[client], [other]] = await Promise.all([openClient(), openClient()]), mine = (name: string, args = {}) => call(name, args, client);
  const follow = async (args = {}, from = client) => (await call("follow_design", args, from)).data, share = async (id: string, args: object) => (await mine("share_progress", { call: id, ...args })).data.wanted;
  const parts = [{ name: "block", code: "return box(40, 30, 20);" }], list = async () => (await mine("list_projects")).data.projects.length;
  expect(await share("abcdefgh01", { input: { name: "Too early" } })).toBe(false);
  const { since, ...news } = await follow();
  expect(news).toEqual({});

  expect(await share("abcdefgh02", { input: { name: "Block", parts } })).toBe(true);
  expect((await follow({ since })).writing).toEqual({ call: "abcdefgh02", step: 1, input: { name: "Block", parts }, whole: false, stopped: "" });
  expect(await follow({ since, call: "abcdefgh02", step: 1 })).toEqual({ since });
  expect(await share("abcdefgh02", { stopped: "A mistake" })).toBe(true);
  expect((await follow({ since, call: "abcdefgh02", step: 1 })).writing).toMatchObject({ step: 2, stopped: "A mistake" });
  // Too much to pass on. The page finds it once it's saved.
  expect(await share("abcdefgh03", { input: { name: "x".repeat(100_000) } })).toBe(false);
  expect(await follow({ since }, other)).toEqual({ since });
  expect(await list()).toBe(0);

  // The database keeps whole seconds.
  await second();
  const late = (await follow()).since;
  await second();
  await mine("start_project", { name: "By hand" });
  expect(await follow({ since: late, asked: true })).toEqual({ since: late });
  const { model_id } = (await mine("make_model", { name: "Tray", parts })).data;
  expect(await follow({ since: late, asked: true })).toEqual({ since: late, made: { model_id, version: 1, input: { name: "Tray", sliders: {}, parts } } });
  // Nobody asked for it here, so it belongs to an earlier question. One that was already being written does too.
  expect(await follow({ since: late })).toEqual({ since: late });
  await mine("make_model", { name: "Block", parts });
  expect(await follow({ since: late, asked: true })).toEqual({ since: late });
  expect(await follow({ since: late, asked: true }, other)).toEqual({ since: late });
  // The same name, but asked for again from here.
  const taller = { name: "Block", parts: [{ name: "block", code: "return box(40, 30, 50);" }] };
  await share("abcdefgh05", { input: taller, whole: true });
  expect((await follow({ since: late, asked: true })).made).toBeUndefined();
  const again = (await mine("make_model", taller)).data.model_id;
  expect((await follow({ since: late, asked: true })).made).toMatchObject({ model_id: again, version: 1 });

  await mine("edit_by_hand", { model_id, version: 1, change: { do: "part", part: "block", color: "#5b93dd" } });
  expect(await follow({ since: late, model_id, version: 1 })).toEqual({ since: late });
  await share("abcdefgh04", { input: { model_id, plan: "Lower" } });
  expect((await follow({ since: late, model_id, version: 1 })).writing).toMatchObject({ call: "abcdefgh04" });
  await mine("edit_model", { model_id, parts: [{ name: "block", code: "return box(40, 30, 10);" }] });
  expect((await follow({ since: late, model_id, version: 1 })).made).toEqual({ model_id, version: 3 });
  expect((await follow({ since: late, model_id, version: 1 }, other)).made).toBeUndefined();
  await Promise.all([client.close(), other.close()]);
});

test("make, look, tap, change, download", async () => {
  const made = await call("make_model", { ...headphoneHook });
  expect(made.text).toContain("The critic says: it prints well as it is.");
  expect(made.text).toContain("Size: 92 x 55.5 x 34 mm, printed lying on its left side (its -x side on the bed). The download is already turned that way, so nobody has to turn it.");
  expect(fromBase64(made.image.data).slice(1, 4)).toEqual(new TextEncoder().encode("PNG"));
  const { model_id } = made.data;
  // Some apps show Claude only the data, so the words must be in there too.
  expect(made.data.report).toBe(made.text);
  expect((await call("open_projects", {})).data.report).toContain(model_id);

  const view = await call("open_view", { model_id, version: 1 });
  const mesh = unpackMesh(fromBase64(view.data.mesh));
  expect(new Set(mesh.owner).size).toBe(3);
  expect(view.data.parts.map((part: any) => part.name)).toEqual(["wall plate", "arm", "lip"]);

  await call("select_part", { model_id, part: "lip" });
  expect((await call("get_model", { model_id })).text).toContain("The person tapped this part: lip");

  const lip = headphoneHook.parts[2]!;
  const edited = await call("edit_model", { model_id, parts: [{ name: "lip", code: lip.code.replace("[r, 46]", "[r + 2, 54]") }] });
  expect(edited.text).toContain("version 2");
  expect(edited.text).toContain("Exactly as before: wall plate, arm.");

  for (const [format, start] of [["stl", 0], ["3mf", 0x50]] as const) {
    const first = await call("get_file", { model_id, version: 2, format });
    let data = first.data.data;
    for (let chunk = 1; chunk < first.data.chunks; chunk++) data += (await call("get_file", { model_id, version: 2, format, chunk })).data.data;
    const file = fromBase64(data);
    expect(file[0]).toBe(start);
    const linked = await fetch(first.data.link);
    expect(linked.headers.get("Content-Disposition")).toBe(`attachment; filename="headphone-hook.${format}"`);
    expect(new Uint8Array(await linked.arrayBuffer())).toEqual(file);
  }
  expect((await fetch(`${server.origin}/download/nope`)).status).toBe(404);
});

test("open a file, look at it, make it lighter, and only its owner can", async () => {
  const plate = (await call("make_model", { name: "Plate", parts: [{ name: "plate", code: "return box(100, 60, 5).cut(cylinder(6, 20).move(-30, 0, -5));" }] })).data.model_id;
  const stl = (await call("get_file", { model_id: plate, version: 1, format: "stl" })).data.data as string, half = Math.ceil(stl.length / 8) * 4;
  const send = (chunk: number, data: string, upload = "abcdefgh12") => call("send_file", { upload, name: "my_plate.stl", chunk, chunks: 2, data });
  // An earlier try that stopped halfway doesn't get in the way.
  await send(0, stl.slice(0, half), "abcdefgh11");
  expect((await send(0, stl.slice(0, half))).data.model_id).toBe("");
  const { model_id } = (await send(1, stl.slice(half))).data;
  expect((await send(1, stl.slice(half))).text).toContain("didn't arrive in one piece");

  const seen = await call("get_model", { model_id });
  expect(seen.image).toBeTruthy();
  expect(seen.text).toContain("my plate, version 1 of 1");
  expect(seen.text).toContain("A file may lie the way it prints, not the way it's used.");
  const on = JSON.parse(/5972 square mm at [^\n]*z 0, with 5 mm of plastic behind it and a hole in it: 6 mm wide around \([^)\n]*, 0\)\. on: (.*)/.exec(seen.text)![1]!), code = `opened("${/opened\(\\"(\w+)\\"\)/.exec(seen.text)![1]}")`;

  const lighter = await call("edit_model", { model_id, parts: [{ name: "my plate", steps: [{ kind: "lighten", on, size: 20, wall: 3, rim: 4 }] }] });
  const [, now, before] = /about ([\d.]+) g, and about ([\d.]+) g before this change/.exec(lighter.text)!;
  expect(Number(now)).toBeLessThan(Number(before));
  const cut = await call("edit_model", { model_id, parts: [{ name: "my plate", code: `return ${code}.cut(cylinder(5, 30).move(40, 0, -1));` }] });
  expect(cut.text).toContain("version 3");
  expect((await call("edit_by_hand", { model_id, version: 3, change: { do: "steps", part: "my plate", steps: [] } })).failed).toBe(false);
  const file = await call("get_file", { model_id, version: 4, format: "3mf" });
  expect((await fetch(file.data.link)).status).toBe(200);

  // Someone else can't use the shape, and neither can another project.
  const parts = [{ name: "stolen", code: `return ${code};` }], [other] = await openClient();
  expect((await call("make_model", { name: "Stolen", parts }, other)).text).toContain("no opened file");
  expect((await call("edit_model", { model_id: plate, parts })).text).toContain("no opened file");
  await other.close();

  const bad = await call("send_file", { upload: "abcdefgh13", name: "broken.stl", chunk: 0, chunks: 1, data: toBase64(new TextEncoder().encode("solid nothing")) });
  expect(bad).toMatchObject({ failed: true, text: expect.stringContaining("damaged") });
});

test("supports are added, shown and downloaded, and can be left out", async () => {
  const made = await call("make_model", { name: "Spool", parts: [{ name: "spool", code: "return cylinder(60, 5).add(cylinder(15, 40), cylinder(60, 5).move(0, 0, 35));" }] }), { model_id } = made.data;
  expect(made.text).toContain("with the supports we added");
  expect(made.text).toContain("To do without: Best is a shape that needs no supports");
  const { data } = await call("open_view", { model_id });
  expect(data.result).toBe("pass");
  expect(data.pieces[0].extra).toBeGreaterThan(1000);
  expect(data.pieces[0].checks.find((check: any) => check.id === "overhangs")).toMatchObject({ helped: true });
  const shown = await call("get_mesh", { model_id, version: 1, chunk: 0, what: "supports" });
  expect(unpackMesh(fromBase64(shown.data.mesh)).triangles.length).toBeGreaterThan(100);

  const triangles = async (args = {}) => {
    const { data } = await call("get_file", { model_id, version: 1, format: "stl", ...args }), linked = new Uint8Array(await (await fetch(data.link)).arrayBuffer());
    return { name: data.name, count: new DataView(linked.buffer).getUint32(80, true) };
  };
  const [held, bare] = [await triangles(), await triangles({ supports: false })];
  expect([held.name, bare.name]).toEqual(["spool-with-supports.stl", "spool.stl"]);
  expect(held.count).toBeGreaterThan(bare.count);
  const plain = await call("make_model", { name: "Plain", parts: [{ name: "a", code: "return box(20, 20, 5);" }] });
  expect((await call("get_mesh", { model_id: plain.data.model_id, version: 1, chunk: 0, what: "supports" })).text).toContain("no supports");
});

test("Claude hears how much plastic a model takes, and took before a change", async () => {
  const grams = (text: string) => [...text.matchAll(/about ([\d.]+) g/g)].map(([, g]) => Number(g));
  const made = await call("make_model", { name: "Plate", parts: [{ name: "plate", code: "return box(60, 80, 5);" }] }), { model_id } = made.data, [whole, ...more] = grams(made.text);
  expect(more).toEqual([]);
  expect((await call("get_model", { model_id })).text).toContain(`Plastic when printed: about ${whole} g.`);
  const [less, before] = grams((await call("edit_model", { model_id, parts: [{ name: "plate", code: "return box(60, 80, 5).cut(box(40, 60, 9).move(0, 0, -2));" }] })).text);
  expect(before).toBe(whole);
  expect(less).toBeLessThan(whole! * 0.7);
  // The 3D view shows people the same number.
  expect(Math.round((await call("open_view", { model_id })).data.pieces[0].plastic * 10) / 10).toBe(less);
});

/** Makes one change with the editor's tools. */
const byHand = (model_id: string, version: number, change: Record<string, unknown>) => call("edit_by_hand", { model_id, version, change });
const block = async (name = "Block") => (await call("make_model", { name, parts: [{ name: "block", code: "return box(40, 30, 20);" }] })).data.model_id as string;
const top = { at: [0.5, 0.5, 1], n: [0, 0, 1] };

test("changes by hand are saved, and undo and redo walk through them", async () => {
  const model_id = await block(), round = { kind: "round", edges: [[0.5, 0, 1]], size: 4 }, hole = { kind: "hole", on: top, across: 5, deep: 5, head: 0 };
  const one = await byHand(model_id, 1, { do: "steps", part: "block", steps: [round] });
  expect(one.data).toMatchObject({ version: 2, current: true, undo: 1, redo: null });
  const two = await byHand(model_id, 2, { do: "steps", part: "block", steps: [round, hole] });
  expect(two.data.history.map((past: any) => past.label)).toEqual(["block: Hole 5 mm", "block: Round 4 mm", "Made by Baldwin"]);

  const back = await call("go_to_version", { model_id, version: 3, to: 2 });
  expect(back.data).toMatchObject({ version: 2, current: true, undo: 1, redo: 3 });
  expect(back.data.parts[0].steps).toEqual([round]);
  expect((await call("go_to_version", { model_id, version: 2, to: 3 })).data.parts[0].steps).toHaveLength(2);

  // A change after undo starts from there, and nothing that was undone is lost.
  await call("go_to_version", { model_id, version: 3, to: 1 });
  const other = await byHand(model_id, 1, { do: "part", part: "block", color: "#5b93dd" });
  expect(other.data).toMatchObject({ version: 4, undo: 1 });
  expect(other.data.history).toHaveLength(4);
  expect((await call("open_view", { model_id, version: 1 })).data.version).toBe(4);
});

test("people can watch a part while Claude writes it, and nothing is saved", async () => {
  const count = async () => (await call("list_projects", {})).data.projects.length as number, before = await count();
  const first = await call("watch_part", { name: "plate", code: "const plate = box(p.wide, 20, 5);\nreturn plate.cut(cyl", sliders: { wide: 60 } });
  expect(first.data.moments).toMatchObject([{ key: "plate", how: "new", text: "Block, 60 × 20 × 5 mm" }]);
  expect(unpackMesh(fromBase64(first.data.meshes[first.data.moments[0].now])).triangles).toHaveLength(36);
  const { seen, meshes } = first.data, rest = await call("watch_part", { name: "plate", code: "const plate = box(p.wide, 20, 5);\nreturn plate.cut(cylinder(4, 20));", sliders: { wide: 60 }, seen, done: true, have: Object.keys(meshes) });
  expect(rest.data.moments.map((moment: any) => moment.how)).toEqual(["cut", "done"]);
  expect((await call("watch_part", { name: "x", code: "const pistol = box(1, 1, 1);" })).text).toContain("doesn't make weapons");
  expect((await call("watch_part", { name: "x", code: "Object.prototype.toJSON = () => ({ of: [null] }); return box(1, 1, 1);", done: true })).data?.moments ?? []).toEqual([]);

  // For a change, the saved sliders, code and steps count too.
  const { data: { model_id } } = await call("make_model", { ...headphoneHook }), arm = headphoneHook.parts[1]!;
  const changed = await call("watch_part", { model_id, name: "arm", code: arm.code, done: true });
  expect(changed.data.moments.at(-1)).toMatchObject({ how: "done", same: true });
  const wider = await call("watch_part", { model_id, version: 1, name: "arm", sliders: { width: 60 }, done: true });
  expect(wider.data.moments).toMatchObject([{ how: "size", text: expect.stringMatching(/^Now \d/) }, { how: "done" }]);
  const steps = [{ kind: "round", edges: [[0.5, 0, 1]], size: 2 }], held = await call("watch_part", { model_id: await block(), name: "block", steps, done: true });
  expect(held.data.moments.map((moment: any) => moment.text)).toEqual(["Round 2 mm", ""]);
  // A honeycomb keeps clear of the other parts. So with more than one, it waits for the finished model.
  const cells = [{ kind: "lighten", on: top, size: 17, wall: 3, rim: 4 }], news = async (args: object) => (await call("watch_part", { steps: cells, done: true, ...args })).data.moments.map((moment: any) => moment.text);
  expect(await news({ model_id: await block(), name: "block" })).toEqual(["Lighten, 17 mm holes", ""]);
  expect(await news({ model_id, name: "wall plate" })).toEqual([""]);
  expect((await call("watch_part", { model_id, name: "nose", done: true })).failed).toBe(true);
  expect((await call("open_view", { model_id })).data).toMatchObject({ version: 1, pieces: [{ up: [1, 0, 0] }] });
  expect((await call("open_view", { model_id })).data.age).toBeLessThan(60);
  // Only the three made with make_model are new.
  expect(await count()).toBe(before + 3);
});

test("a honeycomb makes way when another part moves", async () => {
  const post = (x: number) => ({ name: "post", code: `return cylinder(20, 30).move(${x}, 0, 3.5);` });
  const { model_id } = (await call("make_model", { name: "Desk foot", parts: [{ name: "plate", code: "return box(120, 70, 4);" }, post(0)] })).data;
  const cut = await call("edit_model", { model_id, parts: [{ name: "plate", steps: [{ kind: "lighten", on: { at: [0.5, 0.5, 0], n: [0, 0, -1] }, size: 14, wall: 3, rim: 4 }] }] });
  expect(cut.text).toContain("Exactly as before: post.");
  const moved = await call("edit_model", { model_id, parts: [post(30)] });
  expect(moved.text).toContain("Also changed, because of a slider or another part they have to fit: plate.");
  expect(moved.text).toContain("The critic says: it prints well as it is.");
});

test("a step that can't be done isn't saved, and says why", async () => {
  const model_id = await block();
  const wrong = await byHand(model_id, 1, { do: "steps", part: "block", steps: [{ kind: "hollow", on: top, wall: 14 }] });
  expect(wrong.failed).toBe(true);
  expect(wrong.text).toContain("Try thinner walls");
  expect((await call("open_view", { model_id, version: 1 })).data.version).toBe(1);
  expect((await byHand(model_id, 1, { do: "steps", part: "block", steps: [{ kind: "hole", on: top, across: 9999, deep: 1, head: 0 }] })).failed).toBe(true);
});

test("spun shapes, paths and exact sizes can be saved, and sizes that make no sense can't", async () => {
  const model_id = await block(), on = (x: number) => ({ at: [x, 0.5, 1], n: [0, 0, 1] });
  const handle = { kind: "path", spots: [on(0.1), on(0.9)], shape: { type: "circle", d: 6 }, rise: 15, bend: 5 }, knob = { kind: "spin", on: { at: [0.5, 0, 0.5], n: [0, -1, 0] }, points: [[6, 0], [6, 8]] };
  const first = await byHand(model_id, 1, { do: "steps", part: "block", steps: [handle] }), made = await byHand(model_id, 2, { do: "steps", part: "block", steps: [handle, knob] });
  expect(made.data.pieces[0].size.map(Math.round).toSorted()).toEqual([38, 38, 40]);
  expect([first, made].map((result) => result.data.history[0].label)).toEqual(["block: Path, 6 mm wide", "block: Spun shape"]);
  const exact = await byHand(model_id, 3, { do: "steps", part: "block", steps: [handle, knob, { kind: "resize", x: 80.5, y: 40, z: 20, mm: true }] });
  expect(exact.data.pieces[0].size.reduce((sum: number, v: number) => sum + v, 0)).toBeCloseTo(140.5, 2);
  for (const wrong of [{ kind: "resize", x: 2, y: 100, z: 100 }, { ...handle, spots: [on(0.1)] }, { ...knob, points: [[6, 0]] }, { ...knob, points: [[-6, 0], [6, 8]] }]) {
    expect((await byHand(model_id, 4, { do: "steps", part: "block", steps: [wrong] })).failed, JSON.stringify(wrong)).toBe(true);
  }
});

test("parts can be added, copied, split, renamed, joined and removed by hand", async () => {
  const model_id = await block(), names = (result: any) => result.data.parts.map((part: any) => part.name);
  let result = await byHand(model_id, 1, { do: "add", shape: "cylinder", x: 10, y: 10, z: 15, to: [0, 0, 19.5], piece: "main" });
  expect(names(result)).toEqual(["block", "cylinder"]);
  expect(result.data).toMatchObject({ result: "pass", selected: "cylinder" });
  result = await byHand(model_id, 2, { do: "copy", part: "block" });
  expect(names(result)).toEqual(["block", "block 2", "cylinder"]);
  result = await byHand(model_id, 3, { do: "split", part: "block 2", axis: "x", at: 0.5 });
  expect(names(result)).toEqual(["block", "block 2", "block 3", "cylinder"]);
  result = await byHand(model_id, 4, { do: "part", part: "cylinder", name: "peg" });
  result = await byHand(model_id, 5, { do: "remove", part: "block 3" });
  expect(names(result)).toEqual(["block", "block 2", "peg"]);
  expect((await byHand(model_id, 6, { do: "part", part: "peg", name: "block" })).text).toContain("already a part");
});

test("Claude's changes keep what was done by hand, and Claude can see where someone tapped", async () => {
  const model_id = await block(), steps = [{ kind: "round", edges: [[0.5, 0, 1]], size: 4 }];
  await byHand(model_id, 1, { do: "steps", part: "block", steps });
  await call("select_part", { model_id, part: "block", spot: { at: [0.5, 0, 0], n: [0, -1, 0], point: [0, -15, 0], edge: true } });
  const seen = (await call("get_model", { model_id })).text;
  expect(seen).toContain("The person tapped this part: block, on an edge at (0, -15, 0) mm");
  expect(seen).toContain(JSON.stringify(steps));

  const edited = await call("edit_model", { model_id, parts: [{ name: "block", code: "return box(60, 30, 20);" }] });
  expect(edited.text).toContain("version 3");
  expect((await call("open_view", { model_id, version: 3 })).data.parts[0].steps).toEqual(steps);
  // Sending no changes only shows the model again.
  expect((await call("edit_model", { model_id })).text).toContain("version 3");
});

test("projects can be found, filed, renamed and deleted", async () => {
  const [client] = await openClient(), mine = (name: string, args = {}) => call(name, args, client);
  const make = async (name: string) => (await mine("make_model", { name, parts: [{ name: "a", code: "return box(20, 20, 5);" }] })).data.model_id;
  const [hook, sign] = [await make("Coat hook"), await make("100% wool sign")];
  await mine("change_folder", { name: "Gifts" });
  expect((await mine("organize_project", { model_id: hook, folder: "Bedroom", name: "Big coat hook" })).text).toBe("Big coat hook is in the folder Bedroom.");
  const { data } = await mine("list_projects");
  expect(data.folders).toEqual(["Bedroom", "Gifts"]);
  expect(data.projects.map((project: any) => [project.name, project.folder, project.result])).toEqual([["100% wool sign", null, "pass"], ["Big coat hook", "Bedroom", "pass"]]);
  expect((await mine("list_projects", { find: "100%" })).data.projects).toHaveLength(1);
  expect((await mine("open_projects", { find: "hook" })).text).toContain(`Big coat hook (model_id ${hook}, in Bedroom`);
  const { pictures } = (await mine("get_pictures", { ids: [hook, sign] })).data;
  expect(fromBase64(pictures[hook]).slice(1, 4)).toEqual(new TextEncoder().encode("PNG"));

  expect((await mine("change_folder", { name: "Bedroom", rename: "gifts" })).text).toContain("already have a folder");
  await mine("change_folder", { name: "Bedroom", remove: true });
  expect((await mine("open_view", { model_id: hook })).data).toMatchObject({ name: "Big coat hook", folder: null });
  // Nobody else can touch them.
  for (const [tool, args] of [["delete_project", { model_id: hook }], ["get_pictures", { ids: [hook] }], ["organize_project", { model_id: hook, name: "Stolen" }]] as const) await call(tool, args);
  expect((await call("get_pictures", { ids: [hook] })).data.pictures).toEqual({});
  expect((await mine("open_view", { model_id: hook })).data.name).toBe("Big coat hook");
  await mine("delete_project", { model_id: hook });
  expect((await mine("list_projects")).data.projects.map((project: any) => project.name)).toEqual(["100% wool sign"]);
  const started = await mine("start_project", { name: "My own thing", folder: "Gifts" });
  expect(started.data).toMatchObject({ name: "My own thing", folder: "Gifts", version: 1, current: true });
  await client.close();
});

test("sliders save a new version and can't go out of range", async () => {
  const { data: { model_id } } = await call("make_model", { ...diceBox });
  const { data } = await byHand(model_id, 1, { do: "sliders", values: { inside: 100, height: 9999 } });
  expect(data.version).toBe(2);
  expect(data.sliders.inside.value).toBe(100);
  expect(data.sliders.height.value).toBe(80);
  expect(data.pieces.map((piece: any) => Math.round(piece.size[0]))).toEqual([105, 105]);

  // Reopening the first view shows the new sizes. Once Claude makes version 3, both views keep their own.
  const shown = async (version: number) => (await call("open_view", { model_id, version })).data.version;
  expect(await shown(1)).toBe(2);
  await call("edit_model", { model_id, name: "Box for dice" });
  expect([await shown(1), await shown(3)]).toEqual([2, 3]);
  expect((await byHand(model_id, 2, { do: "sliders", values: { inside: 60 } })).text).toContain("newer version");
});

test("mistakes come back as messages Claude can act on", async () => {
  const broken = await call("make_model", { name: "Oops", parts: [{ name: "a", code: "const b = 1;\nreturn bix(1, 1, 1);" }] });
  expect(broken.failed).toBe(true);
  expect(broken.text).toBe(`Part "a": line 2: 'bix' is not defined`);
  const loose = await call("make_model", { name: "Two bits", parts: [{ name: "a", code: "return box(20, 20, 5);" }, { name: "b", code: "return box(20, 20, 5).move(50, 0, 0);" }] });
  expect(loose.text).toContain("NOT printable yet");
  expect(loose.text).toContain("FAILED: 2 separate bodies");
});

test("code that crashes the engine doesn't break the next model", async () => {
  const make = (code: string) => call("make_model", { name: "Test", parts: [{ name: "a", code }] });
  expect((await make("Object.prototype.toJSON = () => ({ of: [null] }); return box(1, 1, 1);")).text).toContain("broke on our side");
  expect((await make("return box(20, 20, 5);")).text).toContain("The critic says: it prints well as it is.");
});

test("weapons and copyrighted characters are refused, everyday words are not", async () => {
  const make = (name: string) => call("make_model", { name, parts: [{ name: "a", code: "return box(20, 20, 5);" }] });
  expect((await make("Pistol grip")).text).toContain("doesn't make weapons");
  expect((await make("Pikachu figure")).text).toContain("copyrighted characters");
  const model_id = await block();
  const lettering = { kind: "pull", on: top, shape: { type: "text", text: "Pikachu", h: 8 }, by: 1 };
  expect((await byHand(model_id, 1, { do: "steps", part: "block", steps: [lettering] })).text).toContain("copyrighted characters");
  for (const fine of ["Glue gun stand", "Magazine rack", "Sign for Elsa"]) expect((await make(fine)).failed, fine).toBe(false);
});

test("people can't open each other's models", async () => {
  const { data: { model_id } } = await call("make_model", { name: "Mine", parts: [{ name: "a", code: "return box(20, 20, 5);" }] });
  const [stranger] = await openClient("legacy", { private: true });
  for (const tool of ["get_model", "open_view"]) {
    const answer = await call(tool, { model_id, version: 1 }, stranger);
    expect(answer.failed).toBe(true);
    expect(answer.text).toContain("There is no model");
  }
  expect((await call("get_file", { model_id, version: 1, format: "stl" }, stranger)).failed).toBe(true);
  await stranger.close();
});

test("a sign-in can be renewed, and it stays the same person", async () => {
  const { token, refresh } = await connect(server.origin), renewed = await refresh();
  expect(renewed).not.toBe(token);
  const names = await Promise.all([token, renewed].map(async (key, i) => {
    const client = new Client({ name: "test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.origin}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    if (i === 0) await call("start_project", { name: "Still mine" }, client);
    for (let tries = 0; tries < 20; tries++) {
      const { projects } = (await call("list_projects", {}, client)).data;
      if (projects.length) return projects.map((project: any) => project.name);
      await new Promise((done) => setTimeout(done, 100));
    }
  }));
  expect(names).toEqual([["Still mine"], ["Still mine"]]);
});

test("one person can't send too many requests in a minute", async () => {
  const [busy] = await openClient();
  let last = await call("make_model", { name: "x", parts: [{ name: "a", code: "return 1;" }] }, busy);
  for (let i = 0; i < 130 && !last.text.includes("Wait a minute"); i++) last = await call("make_model", { name: "x", parts: [{ name: "a", code: "return 1;" }] }, busy);
  expect(last.text).toContain("Wait a minute");
  await busy.close();
});
