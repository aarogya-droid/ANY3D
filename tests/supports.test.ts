import loadManifold, { type Manifold, type ManifoldToplevel } from "manifold-3d";
import { beforeAll, expect, test } from "vitest";
import { plasticFor, wasted } from "../src/engine/checks.ts";
import { join, type Engine, type Mesh, type Model } from "../src/engine/engine.ts";
import { toStl } from "../src/engine/files.ts";
import { nodeEngine } from "../src/engine/node.ts";
import { cross, sub } from "../src/engine/supports.ts";
import * as models from "./models.ts";

let engine: Engine, wasm: ManifoldToplevel;
beforeAll(async () => { [engine, wasm] = await Promise.all([nodeEngine(), loadManifold()]); wasm.setup(); });

const SPOOL = "return cylinder(60, 5).add(cylinder(15, 40), cylinder(60, 5).move(0, 0, 35));";
/** Three discs on one post, off centre, so some supports start on the bed and others on a disc below. */
const SHELVES = "return cylinder(14, 60).add(cylinder(70, 4), box(50, 50, 4, { round: 8 }).move(14, 6, 28), cylinder(80, 4).move(-6, 0, 56));";
const build = (code: string) => engine.build({ name: "test", sliders: {}, parts: [{ name: "thing", code }] });
const solid = ({ positions, triangles }: Mesh): Manifold => new wasm.Manifold(new wasm.Mesh({ numProp: 3, vertProperties: positions, triVerts: triangles }));
const check = (built: ReturnType<typeof build>, id: string) => built.pieces[0]!.checks.find((c) => c.id === id)!;

test("good designs get no supports", () => {
  for (const model of Object.values(models as Record<string, Model>)) for (const piece of engine.build(model).pieces) {
    expect(piece.extra, `${model.name}: ${piece.name}`).toBeNull();
  }
});

test("supports are close under what hangs, but never touch the model", () => {
  const shapes = {
    spool: SPOOL, shelves: SHELVES,
    mushroom: "return cylinder(30, 30).add(ball(70).cut(box(100, 100, 50).move(0, 0, -50)).move(0, 0, 28));",
    ball: "return ball(90);",
    window: "return box(60, 60, 40).cut(box(54, 54, 34).move(0, 0, 3), box(20, 20, 20).move(0, -30, 8));",
  };
  for (const [name, code] of Object.entries(shapes)) {
    const built = build(code), { print, extra } = built.pieces[0]!;
    expect(check(built, "overhangs"), name).toMatchObject({ result: "pass", helped: true });
    const thing = solid(print), held = solid(extra!.print);
    expect(held.status(), name).toBe("NoError");
    expect(thing.intersect(held).volume(), name).toBeLessThan(0.001);
    // The rim is meant to touch, so leave it out here.
    const gap = thing.minGap(held.trimByPlane([0, 0, 1], 0.26), 5);
    expect(gap, name).toBeGreaterThan(0.15);
    expect(gap, name).toBeLessThan(0.35);
    // Shown around the model as people see it, they don't cut into it either.
    expect(solid(built.mesh).intersect(solid(extra!.shown)).volume(), name).toBeLessThan(0.001);
  }
});

test("no spot under an overhang is left hanging further than a printer can bridge", () => {
  const built = build(SPOOL), just = solid(built.pieces[0]!.extra!.print).slice(34.5);
  const under = new wasm.CrossSection([[[0, 0]]]).add(wasm.CrossSection.circle(29, 64)).subtract(wasm.CrossSection.circle(9, 64));
  expect(under.subtract(just.offset(2.1, "Round")).area()).toBeLessThan(under.area() * 0.01);
  // And they're mostly air, so they snap off and don't waste plastic.
  expect(just.area()).toBeLessThan(under.area() * 0.25);
});

test("supports count in the plastic a print takes", () => {
  const { pieces } = build(SPOOL);
  expect(wasted(pieces)).toBeGreaterThan(1);
  expect(plasticFor(pieces)).toBeCloseTo(pieces[0]!.plastic + wasted(pieces), 0);
});

test("supports stand on the print bed or on the model, not in the air", () => {
  const { print, extra } = build(SHELVES).pieces[0]!, thing = solid(print);
  for (const bit of solid(extra!.print).decompose()) {
    const low = bit.boundingBox().min[2];
    if (low > 0.01) expect(bit.translate(0, 0, -0.25).intersect(thing).volume()).toBeGreaterThan(0.01);
  }
});

test("a closed-in space gets no supports, because nobody could take them out", () => {
  const built = build("return box(60, 60, 40).cut(box(54, 54, 34).move(0, 0, 3));");
  expect(check(built, "overhangs").result).toBe("warn");
  expect(check(built, "overhangs").detail).toContain("could never be taken out");
  expect(built.pieces[0]!.extra).toBeNull();
});

test("something with little to stand on gets a rim that touches it", () => {
  const built = build("return box(5, 5, 5);"), { print, extra } = built.pieces[0]!;
  expect(check(built, "stands")).toMatchObject({ result: "pass", helped: true });
  const thing = solid(print), rim = solid(extra!.print);
  expect(thing.minGap(rim, 5)).toBeLessThan(0.001);
  expect(thing.add(rim).decompose()).toHaveLength(1);
});

test("a side it can stand on comes before a side with less hanging in the air", () => {
  // Lying down, much less of this mushroom hangs in the air, but it would balance on the edge of its cap.
  const built = build("return cylinder(56, 7).add(cylinder(12, 62), ball(100).scale(1, 1, 0.4).cut(box(120, 120, 60).move(0, 0, -60)).move(0, 0, 60));");
  expect(built.pieces[0]!.pose).toBe("standing as shown");
  expect(check(built, "stands")).toMatchObject({ result: "pass" });
  expect(check(built, "stands").helped).toBeUndefined();
  // The place is given on the model itself, also when it's printed another way up. This one lies on its big disc.
  const turned = "cylinder(120, 5).add(cylinder(12, 50), cylinder(60, 5).move(10, 0, 45))";
  for (const [how, middle] of [["", [10, 0, 45]], [".turn({ x: 180 }).move(0, 0, 60)", [10, 0, 15]], [".turn({ x: 90 })", [10, -45, 0]], [".turn({ y: 90 })", [45, 0, -10]]] as const) {
    const place = /around \((.+)\)/.exec(check(build(`return ${turned}${how};`), "overhangs").detail)![1]!.split(", ").map(Number);
    place.forEach((v, i) => expect(Math.abs(v - middle[i]!), `${how} ${place}`).toBeLessThan(0.6));
  }
});

test("a tall thin pole gets a rim", () => {
  expect(check(build("return cylinder(12, 60);"), "stands").helped).toBeUndefined();
  expect(check(build("return cylinder(12, 60).add(ball(20).move(0, 0, 60), cylinder(12, 200));"), "stands")).toMatchObject({ result: "pass", helped: true });
});

test("only the undersides that need it get supports", () => {
  // Small windows, high above a wide pocket in the bottom.
  const windows = "cylinder(8, 20).turn({ x: 90 }).move(-12, 10, 30), cylinder(8, 20).turn({ x: 90 }).move(12, 10, 30)";
  const built = build(`return box(60, 60, 6).add(box(50, 8, 45)).cut(${windows}, box(30, 30, 4).move(0, 0, -1));`);
  expect(built.pieces[0]!.pose).toBe("standing as shown");
  const area = Number(/about (\d+) square mm/.exec(check(built, "overhangs").detail)![1]);
  expect(Math.abs(area - 900)).toBeLessThan(20);
  expect(solid(built.pieces[0]!.extra!.print).boundingBox().max[2]).toBeLessThan(3.1);
  // A ceiling with a small step in it still counts as one.
  const step = build("return box(60, 60, 20).add(box(20, 8, 45)).cut(box(8, 80, 10).move(-4, 0, -1), box(8, 80, 10.6).move(4, 0, -1));");
  expect(check(step, "overhangs")).toMatchObject({ helped: true });
});

test("one part of a model can be downloaded with its own supports", () => {
  const built = engine.build({ name: "test", sliders: {}, parts: [{ name: "spool", code: SPOOL }, { name: "block", code: "return box(20, 20, 20).move(0, 0, 40);" }] });
  const [spool, block] = built.parts;
  expect(spool!.extra).not.toBeNull();
  expect(block!.extra).toBeNull();
});

test("a file with supports keeps them in place around the model", () => {
  const { print, extra } = build(SPOOL).pieces[0]!, both = join([print, extra!.print]);
  expect(new DataView(toStl([both]).buffer).getUint32(80, true)).toBe((print.triangles.length + extra!.print.triangles.length) / 3);
  expect(solid(both).volume()).toBeCloseTo(solid(print).volume() + extra!.volume, 0);
});

/** The area of triangles that face straight enough down to pass `down`, at heights that pass `where`. */
function facingDown({ positions, triangles }: Mesh, down: number, where: (low: number, high: number) => boolean): number {
  let area = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [...positions.subarray(triangles[t + k]! * 3, triangles[t + k]! * 3 + 3)]);
    const n = cross(sub(b!, a!), sub(c!, a!)), size = Math.hypot(...n), heights = [a![2]!, b![2]!, c![2]!];
    if (n[2]! < -down * size && where(Math.min(...heights), Math.max(...heights))) area += size / 2;
  }
  return area;
}
/** Sides that a slicer, which only sees where corners are, would not find exactly one neighbour for. */
function seams({ positions, triangles }: Mesh): number {
  const sides = new Map<string, number>();
  const at = (i: number) => positions.subarray(i * 3, i * 3 + 3).join();
  for (let t = 0; t < triangles.length; t += 3) for (const k of [0, 1, 2]) {
    const side = `${at(triangles[t + k]!)} ${at(triangles[t + ((k + 1) % 3)]!)}`;
    sides.set(side, (sides.get(side) ?? 0) + 1);
  }
  return [...sides].filter(([side, count]) => count !== 1 || sides.get(side.split(" ").reverse().join(" ")) !== 1).length;
}
const CURLING = (mesh: Mesh) => facingDown(mesh, 0.72, (_, high) => high > 0.01 && high < 0.99);

test("an edge that would curve up from the bed is filled in", () => {
  // A lid prints upside down, so its soft top edge lands on the bed. A rounded side view curves up standing.
  const lid = "const top = box(60, 40, 3, { round: 6, edge: 1 }).move(0, 0, 6).cut(cylinder(6, 2).move(0, 0, 8)); return top.add(box(52, 32, 4).cut(box(47, 27, 9).move(0, 0, -1)).move(0, 0, 2));";
  for (const code of [lid, "return rect(60, 12, { round: 3 }).move(0, 6).stand(30, { edge: 1.5 });"]) {
    const built = build(code), { print, volume } = built.pieces[0]!, added = volume - solid(built.mesh).volume();
    expect(CURLING(print), code).toBe(0);
    expect(seams(print), code).toBe(0);
    expect(added, code).toBeGreaterThan(5);
    expect(added, code).toBeLessThan(80);
  }
  // The dimple in the lid is a flat ceiling just above the bed, not a curve. It stays.
  const { pose, print } = build(lid).pieces[0]!;
  expect(pose).toBe("upside down");
  expect(facingDown(print, 0.99, (low, high) => low > 0.99 && high < 1.01)).toBeCloseTo(Math.PI * 9, 0);
});

test("a 45 degree bottom edge is left as it is", () => {
  const built = build("return box(40, 40, 10, { edge: 2 });");
  expect(built.pieces[0]!.volume).toBeCloseTo(solid(built.mesh).volume(), 3);
});

test("a big, detailed model stays quick", () => {
  build("return ball(120);");
  const start = performance.now();
  build("return cylinder(210, 6).move(0, 0, 90).add(cylinder(150, 92, { d2: 30 }).turn({ x: 180 }).move(0, 0, 92), cylinder(120, 6));");
  expect(performance.now() - start).toBeLessThan(5000);
});
