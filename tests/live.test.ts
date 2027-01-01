import { beforeAll, expect, test } from "vitest";
import type { Engine } from "../src/engine/engine.ts";
import type { Look, Moment } from "../src/engine/live.ts";
import { nodeEngine } from "../src/engine/node.ts";
import { beginnings, partsSoFar, removedSoFar, settled, sizesIn, slidersSoFar, words } from "../src/engine/reading.ts";
import * as models from "./models.ts";

let engine: Engine;
beforeAll(async () => { engine = await nodeEngine(); });

const watch = (code: string, more: Partial<Look> = {}) => engine.watch({ code, params: {}, steps: [], seen: 0, done: true, have: [], ...more });
const story = (moments: Moment[]) => moments.map(({ key, text, how }) => (how === "done" ? "done" : `${key && `${key}: `}${text}`));

/** Types the code a few letters at a time, the way the view gets it from Claude. */
function typed(code: string, params: Record<string, number> = {}, letters = 23) {
  const moments: Moment[] = [], have = new Set<string>();
  let seen = 0;
  for (let end = letters; ; end += letters) {
    const done = end >= code.length, next = engine.watch({ code: code.slice(0, end), params, steps: [], seen, done, have: [...have] });
    for (const id of next.meshes.keys()) have.add(id);
    for (const moment of next.moments) {
      for (const id of [moment.from, moment.with]) if (id) expect(have.has(id), `${moment.text} needs a mesh the view never got`).toBe(true);
      // A moved or added-to shape has no mesh of its own, because the view can work it out.
      expect(have.has(moment.now) || ["move", "add"].includes(moment.how), moment.text).toBe(true);
      have.add(moment.now);
    }
    moments.push(...next.moments);
    seen = next.seen;
    if (done) return moments;
  }
}

test("finds the places where half-written code can run, and what has a name there", () => {
  const code = `// a (tricky) one\nconst plate = box(1, "(;", 3), n = 2;\nfor (let i = 0; i < n; i++) { const inner = 1; }\nreturn plate.move(1`;
  const found = beginnings(code).map(({ end, names }) => [code.slice(0, end).split("\n").at(-1), names]);
  expect(found).toEqual([
    [`const plate = box(1, "(;", 3)`, ["plate"]], [`const plate = box(1, "(;", 3), n = 2;`, ["plate", "n"]],
    ["for (let i = 0; i < n; i++)", ["plate", "n"]], ["for (let i = 0; i < n; i++) { const inner = 1; }", ["plate", "n"]],
  ]);
  expect(["cableSlot", "left_leg", "s", "tmp", "side2"].map(words)).toEqual(["cable slot", "left leg", "", "", "side 2"]);
});

test("reads a half-written request without trusting what can still change", () => {
  expect([settled({ a: 1, b: 2 }, "a", false), settled({ a: 1, b: 2 }, "b", false), settled({ a: 1, b: 2 }, "b", true), settled({ a: 1 }, "c", true)]).toEqual([true, false, true, false]);

  const tray = { name: "tray", color: "#5b8def", code: "return box(60, 40, 6);" }, parts = (last: unknown, more = {}) => partsSoFar({ parts: [tray, last], ...more }, false).slice(1);
  expect(partsSoFar({ parts: [tray, { name: "kn" }] }, false)).toEqual([{ ...tray, ready: true }]);
  expect(parts({ name: "knob", color: "#f0" })).toEqual([{ name: "knob", ready: false }]);
  expect(parts({ name: "knob", color: "#f0a63a", code: "return cyl" })).toEqual([{ name: "knob", color: "#f0a63a", code: "return cyl", ready: false }]);
  expect(parts({ name: "knob", steps: [{ kind: "round" }] })).toEqual([{ name: "knob", ready: false }]);
  // Something after the list means the list is finished.
  expect(parts({ name: "knob", steps: [] }, { remove: [] })).toEqual([{ name: "knob", steps: [], ready: true }]);

  const wide = { label: "Width", value: 60 }, sliders = { wide, high: { label: "Height", value: 1 } };
  expect(slidersSoFar({ sliders }, false)).toEqual({ wide });
  expect(slidersSoFar({ sliders, parts: [] }, false)).toEqual(sliders);
  expect([removedSoFar({ remove: ["foot", "le"] }, false), removedSoFar({ remove: ["foot", "leg"] }, true)]).toEqual([["foot"], ["foot", "leg"]]);

  expect(["box(p.wide, p.high, 4); ball(p.wide)", "step.x + map.p.y", "ball(p.wi", "return ball(5);"].map(sizesIn)).toEqual([["wide", "high"], [], [], []]);
  expect(["const { wide } = p;", 'p["wide"]'].map(sizesIn)).toEqual([null, null]);

  // Nothing here has been checked yet, so odd things are skipped.
  expect(partsSoFar({ parts: [null, 3, { name: 5 }, { code: "x" }] }, true)).toEqual([]);
  expect([partsSoFar({ parts: "x" }, true), slidersSoFar({ sliders: null }, true), slidersSoFar({ sliders: { a: null, b: {} } }, true), removedSoFar({ remove: 1 }, true)]).toEqual([[], {}, {}, []]);
});

test("tells in plain words what was put in, moved, cut out and added", () => {
  const { moments, meshes } = watch(`
    const plate = rect(60, 20).extrude(5);
    const slot = cylinder(4, 10).move(20, 0, 0);
    let legs = box(5, 5, 30);
    for (const x of [10, 20]) legs = legs.add(box(5, 5, 30).move(x, 0, 0));
    return plate.cut(slot).add(legs, ball(8));`);
  expect(story(moments)).toEqual([
    "plate: Rectangle, 60 × 20 mm", "plate: Pulled up, 5 mm tall",
    "slot: Cylinder, 4 mm wide, 10 mm tall", "slot: Moved into place",
    "legs: Block, 5 × 5 × 30 mm", "legs: Added 2 more of the same",
    "Cut out the slot", "Added 2 × legs and a ball, 8 mm", "done",
  ].map((line) => line.replace("2 × legs", "the legs")));
  expect(moments.find(({ how }) => how === "move")!.matrix!.slice(12, 15)).toEqual([20, 0, 0]);
  expect(moments.find(({ how }) => how === "cut")).toMatchObject({ uses: ["plate", "slot"] });
  expect(meshes.has(moments.at(-1)!.now) || moments.at(-2)!.now === moments.at(-1)!.now).toBe(true);
});

test("counts things that are put together in several rounds", () => {
  const branch = "const branch = rod([[0, 0, z], [30, 0, z + 40]], 8);", code = `let all = null;\nfor (const z of [40, 60, 80]) { ${branch} const pair = branch.add(branch.turn({ z: 180 })).turn({ z }); all = all ? all.add(pair) : pair; }\nreturn all.add(ball(20));`;
  expect(story(watch(code).moments)).toEqual(["all: 6 bars", "Added a ball, 20 mm", "done"]);
});

test("knows a screw hole when it sees one", () => {
  const code = "const hole = screwHole(4, 10);\nreturn box(40, 20, 5).cut(hole.move(-10, 0, 5), hole.move(10, 0, 5));";
  expect(story(watch(code).moments)).toEqual(["hole: Screw hole, 4 mm wide", "Block, 40 × 20 × 5 mm", "Cut out 2 × hole", "done"]);
  expect(story(watch("return box(40, 20, 5).cut(screwHole(4, 10).move(0, 0, 5));").moments).slice(0, -1).join()).toContain("screw hole, 4 mm wide");
});

test("typing it bit by bit tells the same story as getting it all at once", () => {
  for (const model of Object.values(models)) {
    const params = Object.fromEntries(Object.entries(model.sliders).map(([name, slider]) => [name, slider.value]));
    for (const part of model.parts) {
      const once = watch(part.code, { params }).moments, bits = typed(part.code, params);
      // A turn and a move right after each other may be told as one or as two.
      const shorter = (moments: Moment[]) => story(moments).map((line) => line.replace(/(Moved|Turned) into place$/, "Put in place")).filter((line, i, all) => line !== all[i + 1]);
      expect(shorter(bits), `${model.name}: ${part.name}`).toEqual(shorter(once));
      expect(bits.at(-1)).toMatchObject({ how: "done", now: once.at(-1)!.now });
    }
  }
});

test("half-written and broken code is quietly passed over", () => {
  expect(watch("const a = box(10, 10", { done: false })).toMatchObject({ moments: [], seen: 0 });
  expect(watch("const a = bix(1, 1, 1);", { done: false }).moments).toEqual([]);
  expect(story(watch("const a = box(9, 9, 9);\nreturn a.cut(box(99, 99, 99));").moments)).toEqual(["a: Block, 9 × 9 × 9 mm"]);
  expect(watch("while (true) {}\nreturn box(1, 1, 1);").moments).toEqual([]);
  // It goes on from the last place that could run, so nothing is told twice.
  const code = "const a = box(9, 9, 9), b = nope(1);", first = watch(code, { done: false });
  expect(story(watch(`${code}`.replace("nope(1)", "ball(5)") + "\nconst c = ball(7);", { done: false, seen: first.seen, have: [...first.meshes.keys()] }).moments)).toContain("c: Ball, 7 mm");
});

test("changes made by hand are shown after the code", () => {
  const steps = [{ kind: "round" as const, edges: [[0.5, 0, 1] as [number, number, number]], size: 3 }, { kind: "row" as const, axis: "x" as const, copies: 2, every: 50, off: true }];
  expect(story(watch("return box(40, 30, 20);", { steps }).moments)).toEqual(["Block, 40 × 30 × 20 mm", "Round 3 mm", "done"]);
});

test("for a change, it knows what was there before", () => {
  const code = "const plate = box(60, 20, 5);\nconst hole = cylinder(4, 20);\nreturn plate.cut(hole);", steps = [{ kind: "round" as const, edges: [[0.5, 0, 1] as [number, number, number]], size: 2 }];
  const news = (now: string, more: Partial<Look> = {}) => watch(now, { before: { code, params: {}, steps }, steps, ...more }).moments.filter((moment) => !moment.same).map(({ key, text, how }) => (how === "done" ? "done" : `${key && `${key}: `}${text}`));
  expect(news(code)).toEqual([]);
  expect(news(code.replace("cylinder(4", "cylinder(8"))).toEqual(["hole: Cylinder, 8 mm wide, 20 mm tall", "Cut out the hole", "Round 2 mm", "done"]);
  expect(news(code, { steps: [...steps, { ...steps[0]!, size: 1, edges: [[0.5, 1, 1]] }] })).toEqual(["Round 1 mm", "done"]);
});

test("a new size tells what it did to a part, even when its code is the same", () => {
  const old = { wide: 60, lift: 0, hole: 4, other: 1 }, code = "return box(p.wide, 40, 6).move(0, 0, p.lift).cut(cylinder(p.hole, 50).move(0, 0, -5));";
  const news = (params: Partial<typeof old>, steps: Look["steps"] = []) => watch(code, { params: { ...old, ...params }, steps, seen: code.length, before: { code, params: old, steps } }).moments;
  expect(news({ wide: 90 })).toMatchObject([{ how: "size", text: "Now 90 × 40 × 6 mm" }, { how: "done" }]);
  expect(news({ lift: 5 })[0]!.text).toBe("Moved along");
  expect(news({ hole: 9 })[0]!.text).toBe("Changed to match");
  expect(news({ other: 2 })).toMatchObject([{ how: "done", same: true }]);
  // Changes made by hand stay, so they aren't told again.
  const steps = [{ kind: "round" as const, edges: [[0.5, 0, 1] as [number, number, number]], size: 2 }];
  expect(news({ wide: 90 }, steps).map(({ how }) => how)).toEqual(["size", "done"]);
  expect(news({}, steps).every(({ same }) => same)).toBe(true);
});

test("detailed shapes and long code stay small enough to send", () => {
  const many = Array.from({ length: 90 }, (_, i) => `const b${i} = ball(20).move(${i * 5}, 0, 0);`).join("\n");
  const { moments, meshes } = watch(`${many}\nreturn b0.add(${Array.from({ length: 89 }, (_, i) => `b${i + 1}`).join(", ")});`);
  expect(moments.length).toBeLessThanOrEqual(25);
  expect(moments.at(-1)!.how).toBe("done");
  for (const mesh of meshes.values()) expect(mesh.triangles.length / 3).toBeLessThan(9000);
});
