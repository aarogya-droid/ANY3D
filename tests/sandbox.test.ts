import { beforeAll, expect, test } from "vitest";
import type { Engine } from "../src/engine/engine.ts";
import { nodeEngine } from "../src/engine/node.ts";

let engine: Engine;
beforeAll(async () => { engine = await nodeEngine(); });
const build = (code: string) => engine.build({ name: "test", sliders: {}, parts: [{ name: "thing", code }] });

test("mistakes name the part and the line", () => {
  expect(() => build("const a = 1;\nreturn box(10, -5, 10);")).toThrow('Part "thing": line 2: rect height must be more than 0, got -5');
  expect(() => build("return box(10, 10, 10, { rounded: 2 });")).toThrow("box has no option 'rounded'. It takes: round, edge, top, bottom");
  expect(() => build("return rect(10, 10);")).toThrow("expected a 3D shape here, got a 2D one");
  expect(() => build("box(1, 1, 1);")).toThrow("expected a 3D shape here");
  expect(() => build("return box(10, 10, 10).cut(box(20, 20, 20).move(0, 0, -1));")).toThrow("came out empty");
});

test("code that never ends is stopped", () => {
  expect(() => build("while (true) {}")).toThrow("ran too long");
  expect(() => build("const f = () => f(); return f();")).toThrow(/stack/i);
});

test("code that eats memory is stopped, and the next model still works", () => {
  expect(() => build("const a = []; while (true) a.push({ size: a.length });")).toThrow(/memory/i);
  expect(build("return box(10, 10, 10);").result).toBe("pass");
});

test("huge designs are refused before they are built", () => {
  expect(() => build("let s = ball(10); for (let i = 0; i < 300; i++) s = s.add(ball(200).move(i, 0, 0)); return s;")).toThrow("too detailed");
  expect(() => build("return box(5000, 10, 10);")).toThrow("far too big");
});

test("the outside world isn't there", () => {
  const names = ["fetch", "process", "require", "Date", "eval", "setTimeout", "WebAssembly", "std", "os"];
  for (const name of names) expect(() => build(`if (typeof ${name} !== "undefined") throw new Error("found it"); return box(1, 1, 1);`)).not.toThrow("found it");
  expect(() => build("return box(Math.random(), 1, 1);")).toThrow("Math.random isn't available");
});

test("a part can't see or change another part's code or sliders", () => {
  const parts = [
    { name: "a", code: "globalThis.leak = 5; try { p.size = 99; } catch {} return box(p.size, 10, 10);" },
    { name: "b", code: "return box(typeof leak === 'undefined' ? p.size : 1, 10, 10).move(0, 9, 0);" },
  ];
  const built = engine.build({ name: "test", sliders: { size: { label: "Size", value: 20, min: 1, max: 50 } }, parts });
  expect(built.pieces[0]!.size[0]).toBeCloseTo(20);
});

test("faked output is rejected, not run", () => {
  // JSON.stringify asks an object's toJSON first, so this swaps in a whole made-up tree, once.
  const fake = (tree: string) => () => build(`let once = true; Object.prototype.toJSON = function () { if (!once) return this; once = false; return ${tree}; }; return box(1, 1, 1);`);
  expect(fake('{ k: "evil" }')).toThrow('Unknown shape "evil"');
  expect(fake('{ k: "ball", d: "5" }')).toThrow('"d" of ball must be a number');
  expect(fake('{ k: "rod", pts: 7, d: 1, r: 0 }')).toThrow("rod needs a list of points");
  expect(fake('{ k: "rod", pts: [[0, 0, 0], [1, 1]], d: 1, r: 0 }')).toThrow("rod needs a list of points");
  expect(fake('{ k: "add", of: [null] }')).toThrow("add needs shapes");
  expect(fake('{ k: "spin", deg: 90 }')).toThrow("spin needs shapes");
  expect(fake('Array(400).fill().reduce((of) => ({ k: "add", of: [of] }), { k: "ball", d: 1 })')).toThrow("nested more than 300 deep");
  for (const tree of ["7", "null", "undefined"]) expect(fake(tree), tree).toThrow("the code must return a 3D shape");
  for (const thrown of ["null", "7", "{ stack: 5 }", "Object.assign([], { message: {} })"]) expect(() => build(`throw ${thrown};`), thrown).toThrow('Part "thing"');
});

test("long loops of adds and cuts work, endless nesting gets a clear message", () => {
  const loop = (n: number, edit: string) => () => build(`let s = box(90, 5, 5);\nfor (let i = 0; i < ${n}; i++) s = s${edit};\nreturn s;`);
  expect(loop(700, ".add(box(1, 5, 9).move(i / 10 - 35, 0, 0))")().result).toBe("pass");
  expect(loop(700, ".cut(box(1, 9, 1).move(i / 10 - 35, 0, 4.5))")().pieces[0]!.volume).toBeLessThan(90 * 25);
  expect(loop(700, ".move(0.1, 0, 0)")).toThrow("line 2: shapes are nested more than 300 deep");
});
