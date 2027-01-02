// The copy that runs on someone's own computer, driven the way their app drives it.
// ITD_SERVER points it at a packed copy instead of the source.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, beforeAll, expect, test } from "vitest";

const home = mkdtempSync(join(tmpdir(), "itd-local-"));
const client = new Client({ name: "test", version: "1" });
const connect = (to = client) => to.connect(new StdioClientTransport({ command: process.execPath, args: [process.env.ITD_SERVER ?? "src/local/start.ts"], env: { ...(process.env as Record<string, string>), ANY3D_FOLDER: home, HOME: home, USERPROFILE: home } }));

beforeAll(() => connect(), 60_000);
afterAll(async () => {
  await client.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

async function call(name: string, args: Record<string, unknown> = {}, from = client) {
  const result: any = await from.callTool({ name, arguments: args });
  return { text: result.content.find((item: any) => item.type === "text")?.text as string, data: result.structuredContent, failed: !!result.isError };
}

const box = { name: "Block", parts: [{ name: "block", code: "return box(40, 30, 20);" }] };

test("it has the 3D view and the tools", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["make_model", "edit_model", "print_price", "save_files", "open_file", "send_file", "get_file", "get_price", "rate_price"]));
  const { resourceUri: uri } = tools.find((tool) => tool.name === "make_model")!._meta!.ui as { resourceUri: string };
  for (const address of [uri, "ui://any3d/model.html"]) expect(((await client.readResource({ uri: address })) as any).contents[0].text).toContain("<title>ANY3D</title>");
});

test("one view hears what another one passes on", async () => {
  const { since } = (await call("follow_design")).data, input = { name: "Block", plan: "A plain block." };
  expect((await call("share_progress", { call: "abcdefgh01", input })).data).toEqual({ wanted: true });
  expect((await call("follow_design", { since })).data.writing).toMatchObject({ call: "abcdefgh01", input });
});

test("a model is made, changed, undone, filed and saved as files", async () => {
  const made = await call("make_model", box), { model_id } = made.data;
  expect(made.failed).toBe(false);
  const round = { kind: "round", edges: [[0.5, 0, 1]], size: 4 };
  expect((await call("edit_by_hand", { model_id, version: 1, change: { do: "steps", part: "block", steps: [round] } })).failed).toBe(false);
  expect((await call("go_to_version", { model_id, version: 2, to: 1 })).data.version).toBe(1);
  expect((await call("organize_project", { model_id, folder: "Desk" })).data.folder).toBe("Desk");
  expect((await call("open_projects")).text).toContain("Block");

  const saved = await call("save_files", { model_id });
  expect(saved.data.paths).toHaveLength(2);
  for (const path of saved.data.paths) expect(statSync(path).size).toBeGreaterThan(100);

  // An app that can't save files gets the file written to the folder instead of a link. It's never written over.
  const file = await call("get_file", { model_id, version: 1, format: "stl", keep: true });
  expect(file.data.link).toBeUndefined();
  expect(file.data.kept).toContain("block 2.stl");
  expect(statSync(file.data.kept).size).toBeGreaterThan(100);
}, 60_000);

test("a file on this computer is opened by its path or its name, and nothing else is read", async () => {
  const { model_id } = (await call("make_model", { ...box, name: "Brick" })).data, paths: string[] = (await call("save_files", { model_id })).data.paths;
  for (const path of paths) expect((await call("open_file", { path })).text).toContain("fills x -20 to 20, y -15 to 15, z 0 to 20");
  mkdirSync(join(home, "Downloads"));
  copyFileSync(paths.find((path) => path.endsWith(".stl"))!, join(home, "Downloads", "my brick.stl"));
  const opened = await call("open_file", { path: "my brick.stl" });
  expect(opened.data).toMatchObject({ version: 1, model_id: expect.any(String) });
  expect(opened.text).toContain("An STL has no units");
  writeFileSync(join(home, "secret.txt"), "secret");
  for (const path of [join(home, "secret.txt"), "gone.stl", "\\\\elsewhere\\share\\a.stl"]) expect((await call("open_file", { path })).failed, path).toBe(true);
}, 60_000);

test("no file comes out of a model that can't be printed", async () => {
  const apart = { name: "Apart", parts: [{ name: "a", code: "return box(20, 20, 5);" }, { name: "b", code: "return box(20, 20, 5).move(50, 0, 0);" }] };
  const { model_id } = (await call("make_model", apart)).data;
  for (const tool of ["save_files", "print_price"]) expect((await call(tool, { model_id })).failed).toBe(true);
  expect((await call("get_file", { model_id, version: 1, format: "3mf", keep: true })).text).toContain("can't be printed");
}, 60_000);

test("a second copy running beside the first sees the same projects", async () => {
  const other = new Client({ name: "test-2", version: "1" });
  await connect(other);
  expect((await call("open_projects", {}, other)).text).toContain("Block");
  await other.close();
}, 60_000);

test("models from before 0.3.6 were saved without their plastic, and still say how much they take", async () => {
  const [old, broken] = [await call("make_model", box), await call("make_model", box)].map(({ data }) => data.model_id as string);
  const db = new DatabaseSync(join(home, "projects.db"));
  db.exec("UPDATE versions SET outcome = json_remove(outcome, '$.plastic')");
  db.prepare("UPDATE versions SET design = json_set(design, '$.parts[0].code', 'return nope;') WHERE model = ?").run(broken!);
  db.close();
  // A new copy, because the first one still remembers what it built.
  const other = new Client({ name: "test-3", version: "1" });
  await connect(other);
  expect((await call("get_model", { model_id: old }, other)).text).toMatch(/Plastic when printed: about [\d.]+ g\./);
  expect((await call("edit_model", { model_id: old, parts: [{ name: "block", code: "return box(40, 30, 10);" }] }, other)).text).toMatch(/about [\d.]+ g, and about [\d.]+ g before this change/);
  // One that can't be built any more can still be looked at and repaired.
  const looked = await call("get_model", { model_id: broken }, other);
  expect(looked.failed).toBe(false);
  expect(looked.text).not.toContain("Plastic when printed");
  expect((await call("edit_model", { model_id: broken, parts: box.parts }, other)).text).toMatch(/Plastic when printed: about [\d.]+ g\./);
  await other.close();
}, 60_000);
