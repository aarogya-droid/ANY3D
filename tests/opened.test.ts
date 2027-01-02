import { strToU8, zipSync } from "fflate";
import { expect, test } from "vitest";
import { bigFaces } from "../src/engine/faces.ts";
import { to3mf, toStl } from "../src/engine/files.ts";
import { nodeEngine } from "../src/engine/node.ts";
import { opensFiles, packShape, plainName, unpackShape, type Opened } from "../src/engine/opened.ts";
import type { Step } from "../src/engine/steps.ts";
import type { Vec3 } from "../src/engine/vec.ts";
import { diceBox } from "./models.ts";

const engine = await nodeEngine();
const make = (code: string, opened?: Opened) => engine.build({ name: "Test", sliders: {}, parts: [{ name: "part", code }] }, new Map(opened?.objects.map(({ shape }, i) => [`f${i}`, unpackShape(packShape(shape))])));
const volume = (built: ReturnType<typeof make>) => built.pieces.reduce((sum, piece) => sum + piece.volume, 0);
const block = make("return box(40, 30, 20).cut(cylinder(8, 50).move(0, 0, -5));"), stl = toStl([block.pieces[0]!.print]);

/** A cube in a 3MF, written the way other programs do it. */
const cube = `<mesh><vertices>${[0, 1].flatMap((z) => [0, 1].flatMap((y) => [0, 1].map((x) => `<vertex z="${z * 10}" x='${x * 10}' y="${y * 10}"/>`))).join("")}</vertices><triangles>${["0 2 1", "1 2 3", "4 5 6", "5 7 6", "0 1 4", "1 5 4", "2 6 3", "3 6 7", "0 4 2", "2 4 6", "1 3 5", "3 7 5"].map((t) => t.split(" ")).map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join("")}</triangles></mesh>`;
const model = (objects: string, items: string, unit = "millimeter") => strToU8(`<?xml version="1.0"?><model unit="${unit}" xmlns:p="x"><resources>${objects}</resources><build p:UUID="1">${items}</build></model>`);
const zip = (main: Uint8Array, more: Record<string, Uint8Array> = {}) => zipSync({ "3D/3dmodel.model": main, ...more });

test("an STL comes back the same, standing in the middle of the bed", () => {
  const opened = engine.open("C:\\files\\my_block-v2.STL", stl), built = make(`return opened("f0");`, opened);
  expect(opened.objects.map(({ name }) => name)).toEqual(["my block v2"]);
  expect(opened.notes[0]).toContain("no units");
  expect(volume(built) / volume(block)).toBeCloseTo(1, 4);
  expect(built.parts[0]!.box.min.map((v) => Math.round(v * 1000) / 1000 + 0)).toEqual([-20, -15, 0]);
  expect(built.result).toBe("pass");
});

test("text STLs, inside-out ones and ones with tiny gaps work too", () => {
  const view = new DataView(stl.buffer), at = (t: number, c: number, i: number) => view.getFloat32(84 + t * 50 + 12 + c * 12 + i * 4, true), count = view.getUint32(80, true);
  const words = (order: number[], off = 0) => strToU8(`solid test\n${Array.from({ length: count }, (_, t) => `facet normal 0 0 0\nouter loop\n${order.map((c) => `vertex ${[0, 1, 2].map((i) => (at(t, c, i) + ((t * 7 + c) % 3) * off).toExponential(7)).join(" ")}`).join("\n")}\nendloop\nendfacet`).join("\n")}\nendsolid`);
  for (const file of [words([0, 1, 2]), words([1, 0, 2]), words([0, 1, 2], 2e-6)]) expect(volume(make(`return opened("f0");`, engine.open("a.stl", file))) / volume(block)).toBeCloseTo(1, 3);
});

test("it can be cut, added to and resized like any other part", () => {
  const opened = engine.open("a.stl", stl), full = volume(block);
  expect(volume(make(`return opened("f0").cut(box(10, 10, 50).move(15, 0, -5));`, opened))).toBeCloseTo(full - 2000, 0);
  expect(volume(make(`return opened("f0").add(box(10, 30, 20).move(24, 0, 0));`, opened))).toBeCloseTo(full + 9 * 600, 0);
  expect(volume(make(`return opened("f0").scale(2);`, opened)) / full).toBeCloseTo(8, 3);
  expect(() => make(`return opened("gone");`, opened)).toThrow("no opened file");
  expect(opensFiles(`return opened("f0").add(opened( 'abc' ), reopened("no"));`)).toEqual(["f0", "abc"]);
});

test("things that don't touch become pieces of their own, and overlapping ones become one", () => {
  const box = engine.build(diceBox);
  expect(engine.open("dice.stl", toStl(box.pieces.map((piece) => piece.print))).objects.map(({ name }) => name)).toEqual(["dice", "dice 2"]);
  expect(engine.open("dice.3mf", to3mf("Dice", box.pieces.map((piece) => ({ name: piece.name, mesh: piece.print })))).objects.map(({ name }) => name)).toEqual(box.pieces.map((piece) => piece.name));
  const both = zip(model(`<object id="1">${cube}</object><object id="2" name="Two &amp; a half"><components><component objectid="1"/><component objectid="1" transform="1 0 0 0 1 0 0 0 1 5 0 0"/></components></object>`, `<item objectid="2"/>`)), opened = engine.open("x.3mf", both);
  expect(opened.objects.map(({ name }) => name)).toEqual(["Two & a half"]);
  expect(volume(make(`return opened("f0");`, opened))).toBeCloseTo(1500, 1);
});

test("3MF units, places, mirrors, parts in other files and a slicer's own supports", () => {
  const far = strToU8(`<model unit="millimeter"><resources><object id="7">${cube}</object><object id="8" type="support">${cube}</object></resources><build/></model>`);
  const main = model(`<object id="1"><components><component p:path="/3D/Objects/a.model" objectid="7" transform="-2 0 0 0 1 0 0 0 1 3 4 5"/><component p:path="/3D/Objects/a.model" objectid="8" transform="1 0 0 0 1 0 0 0 1 50 0 0"/></components></object>`, `<item objectid="1" transform="0 1 0 -1 0 0 0 0 1 100 100 0" printable="1"/><item objectid="1" printable="0"/>`, "centimeter");
  const built = make(`return opened("f0");`, engine.open("x.3mf", zip(main, { "3D/Objects/a.model": far })));
  expect(volume(built)).toBeCloseTo(2_000_000, -1);
  expect(built.parts[0]!.box.max.map(Math.round)).toEqual([50, 100, 100]);
});

test.each<[string, string, Uint8Array, string]>([
  ["other kinds of files", "a.step", strToU8("ISO-10303-21;"), "Only STL and 3MF"],
  ["a zip without a model", "a.3mf", zipSync({ "a.txt": strToU8("hi") }), "Only STL and 3MF"],
  ["a cut-off STL", "a.stl", stl.slice(0, 500), "not complete"],
  ["a surface with a hole in it", "a.stl", (() => { const open = stl.slice(0, stl.length - 50 * 3); new DataView(open.buffer).setUint32(80, (open.length - 84) / 50, true); return open; })(), "holes or loose faces"],
  ["numbers that aren't numbers", "a.stl", (() => { const bad = stl.slice(); new DataView(bad.buffer).setFloat32(100, NaN, true); return bad; })(), "damaged"],
  ["corners that don't exist", "a.3mf", zip(model(`<object id="1">${cube.replace('v1="0"', 'v1="99"')}</object>`, `<item objectid="1"/>`)), "damaged"],
  ["an object inside itself", "a.3mf", zip(model(`<object id="1"><components><component objectid="1"/></components></object>`, `<item objectid="1"/>`)), "damaged"],
  ["something huge", "a.3mf", zip(model(`<object id="1">${cube}</object>`, `<item objectid="1"/>`, "meter")), "10000 mm long"],
])("refuses %s", (_, name, bytes, why) => {
  expect(() => engine.open(name, bytes)).toThrow(why);
});

test("says when an STL was probably made in inches", () => {
  expect(engine.open("a.stl", toStl([make("return box(3, 2, 1);").pieces[0]!.print])).notes[0]).toContain("inches");
  expect(plainName("/a/b/.stl")).toBe("Opened model");
});

test("finds the big flat faces, with a place on them that isn't over a hole", () => {
  const faces = bigFaces(block.mesh, 0, block.parts[0]!.box, 10), bottom = faces.find(({ on }) => on.n[2] === -1)!;
  expect(faces).toHaveLength(6);
  expect(bottom.area).toBeCloseTo(1200 - Math.PI * 16, 0);
  expect(bottom.thick).toBeCloseTo(20, 2);
  expect(Math.hypot((bottom.on.at[0] - 0.5) * 40, (bottom.on.at[1] - 0.5) * 30)).toBeGreaterThan(4);
});

test("says where the holes in a face are and how wide, and what stands on it isn't one", () => {
  const tenths = (v: number) => Math.round(v * 10) / 10 + 0;
  const holes = (code: string, up: Vec3 = [0, 0, 1], steps: Step[] = []) => {
    const { mesh, parts } = engine.build({ name: "Test", sliders: {}, parts: [{ name: "part", code, steps }] });
    return bigFaces(mesh, 0, parts[0]!.box, 10).find(({ on }) => on.n.every((v, i) => Math.abs(v - up[i]!) < 0.01))!.holes.map(({ wide, at }) => [tenths(wide), at.map(tenths)]);
  };
  expect(holes("return box(60, 40, 5).cut(cylinder(8, 20).move(-15, 5, -5), cylinder(4, 20).move(15, 0, -5));")).toEqual([[8, [-15, 5, 5]], [4, [15, 0, 5]]]);
  // A dent counts too, and so does a hole that isn't round. Then it's as wide as what fits through.
  expect(holes("return box(60, 40, 5).cut(box(20, 6, 4).turn({ z: 45 }).move(-10, 0, 3), cylinder(4, 20).move(20, 0, 3));")).toEqual([[6, [-10, 0, 5]], [4, [20, 0, 5]]]);
  expect(holes("return box(60, 40, 5).add(cylinder(10, 20));")).toEqual([]);
  // A rounded rim starts almost flat. It makes the hole wider at the face.
  expect(holes("return box(60, 40, 5).cut(cylinder(8, 20).move(0, 0, -5));", [0, 0, 1], [{ kind: "round", edges: [[34 / 60, 0.5, 1]], size: 1 }])).toEqual([[10, [0, 0, 5]]]);
  // A wall that leans. Before it was turned, this hole was at y -2.5 and z 20.
  expect(holes("return box(60, 5, 40).cut(cylinder(8, 20).turn({ x: 90 }).move(0, 10, 20)).turn({ x: 30 });", [0, -Math.cos(Math.PI / 6), -0.5])).toEqual([[8, [0, -12.2, 16.1]]]);
});
