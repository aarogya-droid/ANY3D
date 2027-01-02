import { expect, test } from "vitest";
import { plasticFor } from "../src/engine/checks.ts";
import { Edges } from "../src/engine/edges.ts";
import type { Built, Model } from "../src/engine/engine.ts";
import { bigFaces } from "../src/engine/faces.ts";
import { nodeEngine } from "../src/engine/node.ts";
import { crossesItself, outlinePoints, placeOf, placements, spotIn, stepName, type Spot, type Step } from "../src/engine/steps.ts";
import type { Box, Vec3 } from "../src/engine/vec.ts";
import { defaults, makeStep, readStep, toolNamed } from "../src/view/tools.ts";
import { headphoneHook, phoneStand } from "./models.ts";

const engine = await nodeEngine();
const top: Spot = { at: [0.5, 0.5, 1], n: [0, 0, 1] }, front: Spot = { at: [0.5, 0, 0.5], n: [0, -1, 0] };
const block = (steps: Step[], code = "return box(40, 30, 20);"): Model => ({ name: "Test", sliders: {}, parts: [{ name: "block", code, steps }] });
const volume = (built: Built) => built.pieces.reduce((sum, piece) => sum + piece.volume, 0);
const solid = (built: Built) => expect(built.pieces.flatMap((piece) => piece.checks).find((check) => check.id === "solid")!.result).toBe("pass");
const FULL = 40 * 30 * 20;
/** A place on the top of the block, from its left end (0) to its right end (1). */
const spot = (x: number, y = 0.5): Spot => ({ at: [x, y, 1], n: [0, 0, 1] });

test.each<[string, Step[], number, number]>([
  ["rounds one edge", [{ kind: "round", edges: [[0.5, 0, 1]], size: 5 }], FULL - (1 - Math.PI / 4) * 25 * 40, 8],
  ["bevels two edges", [{ kind: "bevel", edges: [[0, 0, 0.5], [1, 0, 0.5]], size: 6 }], FULL - 2 * 18 * 20, 4],
  ["drills a hole through", [{ kind: "hole", on: top, across: 5, deep: 1, head: 0, through: true }], FULL - Math.PI * 6.25 * 20, 3],
  ["hollows it out", [{ kind: "hollow", on: top, wall: 2 }], FULL - 36 * 26 * 18, 5],
  ["cuts one hexagon through the middle", [{ kind: "lighten", on: top, size: 17, wall: 30, rim: 4 }], FULL - (Math.sqrt(3) / 2) * 289 * 20, 1],
  ["pulls a square out", [{ kind: "pull", on: front, shape: { type: "rectangle", w: 10, h: 10 }, by: 5 }], FULL + 500, 1],
  ["cuts a slot in", [{ kind: "pull", on: top, shape: { type: "slot", w: 20, h: 6 }, by: -4 }], FULL - (14 * 6 + Math.PI * 9) * 4, 3],
  ["cuts a drawing through", [{ kind: "pull", on: top, shape: { type: "drawn", points: [[0, 0], [10, 0], [0, 10]] }, by: -1, through: true }], FULL - 50 * 20, 1],
  ["resizes", [{ kind: "resize", x: 50, y: 100, z: 200 }], FULL, 1],
  ["copies in a row", [{ kind: "row", axis: "x", copies: 3, every: 40 }], FULL * 3, 1],
  ["copies in a circle", [{ kind: "ring", axis: "z", copies: 4, angle: 360, around: [60, 0, 0] }], FULL * 4, 1],
  ["mirrors", [{ kind: "mirror", axis: "x", at: 20, keep: true }], FULL * 2, 1],
  ["resizes to exact mm", [{ kind: "resize", x: 55, y: 30, z: 12.5, mm: true }], 55 * 30 * 12.5, 0.1],
  ["spins a half outline into a knob", [{ kind: "spin", on: top, points: [[8, 0], [8, 12]] }], FULL + Math.PI * 64 * 12, 5],
  ["spins a dent into a face", [{ kind: "spin", on: top, points: [[10, 0], [0, 10]], cut: true }], FULL - (Math.PI * 100 * 10) / 3, 3],
  ["spins a shape with a point on top", [{ kind: "spin", on: front, points: [[6, 0], [0, 9]] }], FULL + Math.PI * 36 * 3, 2],
  ["makes a square handle", [{ kind: "path", spots: [spot(0.1), spot(0.9)], shape: { type: "rectangle", w: 10, h: 4 }, rise: 20, bend: 0 }], FULL + 40 * (20 + 32 + 20), 1],
  ["makes a hook that ends in the air", [{ kind: "path", spots: [spot(0.1), spot(0.9)], shape: { type: "rectangle", w: 10, h: 4 }, rise: 20, bend: 0, open: true }], FULL + 40 * (20 + 32), 1],
  ["cuts a flat groove", [{ kind: "path", spots: [spot(0.25), spot(0.75)], shape: { type: "rectangle", w: 6, h: 3 }, rise: 0, bend: 0, cut: true }], FULL - 6 * 3 * 20, 1],
  ["cuts a round groove with round ends", [{ kind: "path", spots: [spot(0.25), spot(0.75)], shape: { type: "circle", d: 6 }, rise: 0, bend: 0, cut: true }], FULL - (Math.PI * 9 * 20 + (4 / 3) * Math.PI * 27) / 2, 6],
  ["lays a flat rib on a face", [{ kind: "path", spots: [spot(0.25), spot(0.75)], shape: { type: "rectangle", w: 6, h: 3 }, rise: 0, bend: 0 }], FULL + 6 * 3 * 20, 1],
  ["digs a cable tunnel", [{ kind: "path", spots: [spot(0.2), spot(0.8)], shape: { type: "rectangle", w: 4, h: 4 }, rise: 10, bend: 0, cut: true }], FULL - 16 * (10 + 24 + 10), 1],
  ["skips a step that's turned off", [{ kind: "hollow", on: top, wall: 2, off: true }], FULL, 1],
])("%s", (_, steps, expected, slack) => {
  const built = engine.build(block(steps));
  expect(built.parts[0]!.remarks).toEqual([]);
  expect(Math.abs(volume(built) - expected)).toBeLessThan(slack);
  solid(built);
});

test("holes stay clear of edges, screw holes and what stands on the face", () => {
  const plate = "return box(100, 60, 4).cut(cylinder(6, 20).move(-30, 0, -5)).add(box(8, 30, 20).move(25, 0, 0));", lighten: Step = { kind: "lighten", on: { at: [0.5, 0.3, 0], n: [0, 0, -1] }, size: 10, wall: 2, rim: 4 };
  const before = engine.build(block([], plate)), after = engine.build(block([lighten], plate));
  solid(after);
  expect(after.parts[0]!.remarks).toEqual([]);
  expect(volume(after)).toBeLessThan(volume(before) * 0.75);
  const places = ({ mesh }: Built) => Array.from({ length: mesh.positions.length / 3 }, (_, i) => [...mesh.positions.slice(i * 3, i * 3 + 3)].map((v) => Math.round(v * 100) / 100) as Vec3);
  const old = new Set(places(before).map(String)), fresh = places(after).filter((place) => !old.has(String(place)));
  expect(fresh.length).toBeGreaterThan(100);
  for (const [x, y] of fresh) {
    expect(Math.min(50 - Math.abs(x), 30 - Math.abs(y)), "the edge").toBeGreaterThan(3.9);
    expect(Math.hypot(x + 30, y) - 3, "the screw hole").toBeGreaterThan(3.9);
    expect(Math.hypot(Math.max(0, Math.abs(x - 25) - 4), Math.max(0, Math.abs(y) - 15)), "the block").toBeGreaterThan(3.9);
  }
});

test("holes stay clear of the parts joined to the wall, and not of pieces that print apart", () => {
  const lighten: Step = { kind: "lighten", on: { at: [0.1, 0.5, 0], n: [0, 0, -1] }, size: 14, wall: 3, rim: 4 };
  // A post that stands on the plate, and one as thick as the plate that lies inside it, like a letter in another colour.
  for (const post of ["return cylinder(30, 20).move(0, 0, 3.8);", "return cylinder(30, 4);"]) for (const piece of ["main", "post"]) {
    const built = engine.build({ name: "Test", sliders: {}, parts: [{ name: "plate", code: "return box(120, 70, 4);", steps: [lighten] }, { name: "post", code: post, piece }] });
    expect(built.parts[0]!.remarks).toEqual([]);
    // Everything on the underside of the plate that isn't a corner belongs to a hole, except the edge of the post itself.
    const { positions, triangles, owner } = built.mesh, holes: number[] = [];
    for (let t = 0; t < owner.length; t++) for (let k = 0; k < 3; k++) {
      const [x, y, z] = positions.slice(triangles[t * 3 + k]! * 3, triangles[t * 3 + k]! * 3 + 3), far = Math.hypot(x!, y!);
      if (owner[t] === 0 && z === 0 && Math.abs(x!) < 59 && Math.abs(far - 15) > 0.1) holes.push(far);
    }
    expect(holes.length).toBeGreaterThan(60);
    if (piece === "main") expect(Math.min(...holes)).toBeGreaterThan(18.9); else expect(Math.min(...holes)).toBeLessThan(15);
  }
});

test("a honeycomb saves plastic without supports, whichever way up it prints", () => {
  const lighten = (on: Spot) => makeStep("lighten", defaults(toolNamed("lighten")), { on }) as Step, box = (w: number, h: number) => `return box(${w}, 50, ${h}).cut(box(${w - 5}, 45, ${h}).move(0, 0, 3));`;
  const stand: Model = { ...phoneStand, sliders: { width: { ...phoneStand.sliders.width!, value: 110 }, lean: { ...phoneStand.sliders.lean!, value: 50 } } }, [back] = bigFaces(engine.build(stand).mesh, 0, engine.build(stand).parts[0]!.box, 1);
  // Boxes print standing up, where a hole cut off straight would get a flat top. The phone stand prints on its side.
  for (const [model, on, pose] of [[block([], box(110, 93)), front, "standing"], [block([], box(99, 79)), front, "standing"], [stand, back!.on, "side"]] as const) {
    const before = engine.build(model), after = engine.build({ ...model, parts: [{ ...model.parts[0]!, steps: [lighten(on)] }] });
    expect(after.parts[0]!.remarks).toEqual([]);
    expect(after.pieces[0]!.pose).toContain(pose);
    expect([before, after].map(({ result, pieces }) => [result, pieces[0]!.extra])).toEqual([["pass", null], ["pass", null]]);
    expect(plasticFor(after.pieces)).toBeLessThan(plasticFor(before.pieces) * 0.97);
  }
});

test("says so when there's no room for holes or they'd cost plastic, and leaves the part alone", () => {
  for (const [size, why] of [[60, "no room"], [8, "more plastic than they save"]] as const) {
    const built = engine.build(block([{ kind: "lighten", on: top, size, wall: 3, rim: 4 }]));
    expect(built.parts[0]!.remarks[0]).toMatchObject({ skipped: true, text: expect.stringContaining(why) });
    expect(volume(built)).toBeCloseTo(FULL, 0);
  }
});

test("adds text and keeps the part in one piece", () => {
  const built = engine.build(block([{ kind: "pull", on: front, shape: { type: "text", text: "Hi", h: 10 }, by: 2 }]));
  expect(volume(built)).toBeGreaterThan(FULL + 30);
  expect(built.result).toBe("pass");
});

test("a step that no longer fits is left out, and the others still work", () => {
  const built = engine.build(block([
    { kind: "round", edges: [[0.5, 0.5, 0.5]], size: 3 },
    { kind: "pull", on: top, shape: { type: "drawn", points: [[0, 0], [10, 10], [10, 0], [0, 10]] }, by: 3 },
    { kind: "hollow", on: top, wall: 14 },
    { kind: "cutaway", part: "ghost", gap: 0 },
    { kind: "bevel", edges: [[0.5, 0, 1]], size: 2 },
  ]));
  expect(built.parts[0]!.remarks.map(({ step, skipped }) => [step, skipped])).toEqual([[0, true], [1, true], [2, true], [3, true]]);
  expect(built.parts[0]!.remarks[1]!.text).toContain("crosses over itself");
  expect(Math.abs(volume(built) - (FULL - 2 * 40))).toBeLessThan(2);
});

test("a round that's too big shrinks to fit and says so", () => {
  const { remarks } = engine.build(block([{ kind: "round", edges: [[0.5, 0, 1]], size: 40 }])).parts[0]!;
  expect(remarks).toHaveLength(1);
  expect(remarks[0]!.skipped).toBe(false);
  expect(remarks[0]!.text).toContain("didn't fit");
});

test("steps stay in place when a slider changes the size", () => {
  const model = (width: number): Model => ({
    name: "Test", sliders: { width: { label: "Width", value: width, min: 10, max: 200 } },
    parts: [{ name: "block", code: "return box(p.width, 30, 20);", steps: [{ kind: "round", edges: [[1, 0.5, 1]], size: 4 }, { kind: "hole", on: { at: [0.9, 0.5, 1], n: [0, 0, 1] }, across: 4, deep: 1, head: 8, through: true }] }],
  });
  for (const width of [40, 90, 150]) {
    const built = engine.build(model(width));
    expect(built.parts[0]!.remarks, `${width} mm`).toEqual([]);
    solid(built);
  }
});

test("one part can be cut out of another with a gap", () => {
  const model: Model = { name: "Test", sliders: {}, parts: [
    { name: "block", code: "return box(40, 30, 20);", steps: [{ kind: "cutaway", part: "peg", gap: 0.5 }] },
    { name: "peg", code: "return cylinder(10, 60).move(0, 0, -20);", piece: "peg" },
  ] };
  const built = engine.build(model);
  expect(built.parts[0]!.remarks).toEqual([]);
  expect(Math.abs(built.pieces.find((piece) => piece.name === "main")!.volume - (FULL - Math.PI * 5.5 ** 2 * 20))).toBeLessThan(40);
});

test("both halves of a split add up to the whole", () => {
  const half = (side: 1 | -1) => ({ name: `half ${side}`, piece: `half ${side}`, code: "return box(40, 30, 20);", steps: [{ kind: "slice" as const, axis: "x" as const, at: 0.25, side }] });
  const built = engine.build({ name: "Test", sliders: {}, parts: [half(-1), half(1)] });
  expect(built.pieces.map((piece) => Math.round(piece.volume)).sort((a, b) => a - b)).toEqual([FULL / 4, (FULL * 3) / 4]);
});

test("softens every edge around a face on the real models", () => {
  for (const model of [headphoneHook, phoneStand]) {
    const before = engine.build(model), part = 0, box = before.parts[part]!.box, edges = new Edges(before.mesh);
    // Tap the biggest flat face of the first part that still has sharp edges, the way the editor does.
    const { triangles, owner } = before.mesh, faces: { t: number; size: number }[] = [];
    for (let t = 0; t < triangles.length / 3; t++) {
      if (owner[t] !== part) continue;
      const [a, b, c] = [0, 1, 2].map((i) => edges.point(triangles[t * 3 + i]!)) as [Vec3, Vec3, Vec3];
      const size = Math.hypot(...([0, 1, 2].map((i) => { const j = (i + 1) % 3, k = (i + 2) % 3; return (b[j]! - a[j]!) * (c[k]! - a[k]!) - (b[k]! - a[k]!) * (c[j]! - a[j]!); }) as Vec3));
      faces.push({ t, size });
    }
    const best = faces.sort((a, b) => b.size - a.size).find(({ t }) => edges.around(t).length)!.t;
    const seen = new Set<number>(), anchors: Vec3[] = [];
    for (const i of edges.around(best)) {
      if (seen.has(i)) continue;
      edges.follow(i).stretches.forEach((s) => seen.add(s));
      const { a, b } = edges.stretches[i]!, [p, q] = [edges.point(a), edges.point(b)];
      anchors.push(spotIn(box, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]));
    }
    const steps: Step[] = [{ kind: "round", edges: anchors.slice(0, 40), size: 0.6 }];
    const built = engine.build({ ...model, parts: model.parts.map((p, i) => (i === part ? { ...p, steps } : p)) });
    expect(built.parts[part]!.remarks.filter((remark) => remark.skipped), model.name).toEqual([]);
    expect(built.parts[1]?.fingerprint).toBe(before.parts[1]?.fingerprint);
    solid(built);
  }
});

test("tells round surfaces from flat faces", () => {
  const cone = "return cylinder(60, 50, { d2: 5 });";
  for (const [code, sideIsRound] of [["return box(40, 30, 20);", false], ["return box(40, 30, 20, { round: 6, edge: 2 });", false], ["return cylinder(40, 20);", true], ["return cylinder(40, 20, { edge: 2 });", true], [cone, true]] as const) {
    const { mesh } = engine.build({ name: "Test", sliders: {}, parts: [{ name: "shape", code }] }), edges = new Edges(mesh), all = Array.from({ length: mesh.triangles.length / 3 }, (_, t) => t);
    const biggest = (fits: (n: Vec3) => boolean) => all.filter((t) => fits(edges.normal(t))).map((t) => ({ t, size: edges.face(t).size, tall: Math.max(...[0, 1, 2].map((k) => edges.point(mesh.triangles[t * 3 + k]!)[2])) - Math.min(...[0, 1, 2].map((k) => edges.point(mesh.triangles[t * 3 + k]!)[2])) })).sort((a, b) => b.tall - a.tall || b.size - a.size)[0]!.t;
    expect(edges.round(biggest((n) => n[2] < -0.999))).toBe(false);
    expect(edges.round(biggest((n) => code === cone ? n[2] > 0.3 && n[2] < 0.9 : Math.abs(n[0]) > 0.999 || (sideIsRound && Math.abs(n[2]) < 0.01)))).toBe(sideIsRound);
  }
});

test("a face stops where a soft edge starts", () => {
  for (const code of ["return box(40, 30, 20);", "return box(40, 30, 20, { round: 6, edge: 2 });"]) {
    const { mesh } = engine.build({ name: "Test", sliders: {}, parts: [{ name: "block", code }] }), edges = new Edges(mesh);
    const top = Array.from({ length: mesh.triangles.length / 3 }, (_, t) => t).find((t) => edges.normal(t)[2] > 0.999)!;
    const face = edges.face(top);
    expect([...face].every((t) => edges.normal(t)[2] > 0.999)).toBe(true);
    expect(face.size).toBeLessThan(mesh.triangles.length / 3);
    expect(edges.around(top).length > 0).toBe(!code.includes("edge"));
  }
});

test("a handle joins a round side without a gap, and keeps its shape in every direction", () => {
  const mug = "return cylinder(24, 60).cut(cylinder(19, 60).move(0, 0, 3));", side = (z: number): Spot => ({ at: [1, 0.5, z], n: [1, 0, 0] });
  for (const shape of [{ type: "circle", d: 7 }, { type: "rectangle", w: 9, h: 4 }] as const) for (const bend of [0, 6, 100]) {
    const built = engine.build(block([{ kind: "path", spots: [side(0.2), side(0.8)], shape, rise: 18, bend }], mug));
    expect(built.parts[0]!.remarks, `${shape.type} ${bend}`).toEqual([]);
    solid(built);
    // The room inside the mug stays free: nothing pokes through its thin wall.
    const inside = Array.from({ length: built.mesh.positions.length / 3 }, (_, i) => built.mesh.positions.slice(i * 3, i * 3 + 3)).filter(([x, y, z]) => Math.hypot(x!, y!) < 9.4 && z! > 3.1 && z! < 59.9);
    expect(inside, `${shape.type} ${bend}`).toEqual([]);
  }
  // Around a corner of the block, from the top to the front.
  const around = engine.build(block([{ kind: "path", spots: [spot(0.5), { at: [0.5, 0, 0.5], n: [0, -1, 0] }], shape: { type: "circle", d: 5 }, rise: 12, bend: 8 }]));
  expect(around.parts[0]!.remarks).toEqual([]);
  solid(around);
});

test("a path or spun shape that can't be made says why", () => {
  const bar = { type: "circle", d: 5 } as const, why = (step: Step) => engine.build(block([step])).parts[0]!.remarks.map(({ skipped, text }) => [skipped, text]);
  expect(why({ kind: "path", spots: [spot(0.5), spot(0.5)], shape: bar, rise: 10, bend: 0 })).toEqual([[true, "Tap two places that are further apart."]]);
  expect(why({ kind: "path", spots: [spot(0.1), spot(0.9), spot(0.1, 0.52)], shape: bar, rise: 0, bend: 0 })[0]![1]).toContain("turns back on itself");
  expect(why({ kind: "spin", on: top, points: [[10, 0], [2, 10], [12, 10], [2, 4]] })[0]![1]).toContain("crosses over itself");
});

test.each<Step>([
  { kind: "lighten", on: top, size: 14, wall: 2.5, rim: 5 },
  { kind: "spin", on: top, points: [[10, 0], [6.5, 8], [0, 24]], smooth: true },
  { kind: "spin", on: front, points: [[14, 0], [0, 7]], cut: true },
  { kind: "path", spots: [spot(0.1), spot(0.9)], shape: { type: "circle", d: 8 }, rise: 20, bend: 10 },
  { kind: "path", spots: [spot(0.1), spot(0.9)], shape: { type: "rectangle", w: 12, h: 4 }, rise: 20, bend: 0, open: true },
  { kind: "path", spots: [spot(0.1), spot(0.5), spot(0.9)], shape: { type: "circle", d: 6 }, rise: 0, bend: 5, cut: true },
  { kind: "resize", x: 80, y: 25.4, z: 10, mm: true },
  { kind: "resize", x: 50, y: 50, z: 50 },
  { kind: "resize", x: 50, y: 100, z: 200 },
])("a saved step opens in the editor and saves the same again: $kind", (step) => {
  const { tool, values } = readStep(step)!, points = step.kind === "spin" ? step.points : [];
  expect(makeStep(tool.id, values, { on: step.kind === "spin" || step.kind === "lighten" ? step.on : undefined, points, spots: step.kind === "path" ? step.spots : [] })).toEqual(step);
});

test("an exact size stays the same when a slider changes the part", () => {
  const model = (width: number): Model => ({ name: "Test", sliders: { width: { label: "Width", value: width, min: 10, max: 200 } }, parts: [{ name: "block", code: "return box(p.width, 30, 20);", steps: [{ kind: "resize", x: 80, y: 25.4, z: 10, mm: true }] }] });
  for (const width of [30, 120]) engine.build(model(width)).pieces[0]!.size.forEach((v, i) => expect(v).toBeCloseTo([80, 25.4, 10][i]!, 3));
});

test("small helpers", () => {
  const box: Box = { min: [0, 0, 0], max: [10, 20, 40] };
  expect(placeOf(box, spotIn(box, [2.5, 5, 30]))).toEqual([2.5, 5, 30]);
  expect(outlinePoints({ type: "polygon", d: 10, sides: 6 })).toHaveLength(6);
  expect(crossesItself([[0, 0], [10, 0], [10, 10], [0, 10]])).toBe(false);
  expect(placements({ kind: "mirror", axis: "x", at: 5, keep: true }, box)).toHaveLength(2);
  expect(stepName({ kind: "pull", on: top, shape: { type: "text", text: "Mia", h: 8 }, by: 2 })).toBe("“Mia”, out 2 mm");
});
