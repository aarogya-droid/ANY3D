import { beforeAll, expect, test } from "vitest";
import { plasticFor } from "../src/engine/checks.ts";
import type { Engine } from "../src/engine/engine.ts";
import { nodeEngine } from "../src/engine/node.ts";

let engine: Engine;
beforeAll(async () => { engine = await nodeEngine(); });

/** Builds one part and returns its checks by name. */
function check(code: string) {
  const [piece] = engine.build({ name: "test", sliders: {}, parts: [{ name: "thing", code }] }).pieces;
  return Object.fromEntries(piece!.checks.map((c) => [c.id, c]));
}

test("thin walls are caught", () => {
  const wall = (t: number) => check(`return box(40, 40, 3).add(box(40, ${t}, 30));`).walls!.result;
  expect(wall(0.6)).toBe("fail");
  expect(wall(1)).toBe("warn");
  expect(wall(1.6)).toBe("pass");
});

test("small holes don't save plastic, one wide opening does", () => {
  const grams = (code: string) => plasticFor(engine.build({ name: "test", sliders: {}, parts: [{ name: "plate", code }] }).pieces);
  const nine = (d: number) => grams(`return box(60, 80, 5).cut(...[-18, 0, 18].flatMap((x) => [-25, 0, 25].map((y) => cylinder(${d}, 9).move(x, y, -2))));`);
  const whole = grams("return box(60, 80, 5);"), frame = grams("return box(60, 80, 5).cut(box(40, 60, 9).move(0, 0, -2));");
  // Counted layer by layer, the way printing apps do, it's 13.5 g. Printed solid it would be 29.8.
  expect(Math.abs(whole / 13.5 - 1)).toBeLessThan(0.05);
  expect(nine(4)).toBeGreaterThan(whole);
  expect(nine(16)).toBeLessThan(whole * 0.85);
  expect(frame).toBeLessThan(nine(16));
  // A thin sheet has no room to be hollow: 2.5 cubic cm of it is 3.1 g.
  expect(grams("return box(50, 50, 1);")).toBe(3.1);
});

test("sharp corners and rounded tips don't count as thin walls", () => {
  expect(check("return poly([[-30, 0], [30, 0], [0, 40]]).extrude(6);").walls!.result).toBe("pass");
  expect(check("return stroke([[-20, 0], [20, 0]], 5).extrude(5, { edge: 2 });").walls!.result).toBe("pass");
});

test("loose bits are caught and named", () => {
  const { joined } = check("return box(20, 20, 5).add(ball(8).move(40, 0, 4));");
  expect(joined!.result).toBe("fail");
  expect(joined!.detail).toContain("thing near (40, 0, 4)");
});

test("only the part that is really loose gets the blame", () => {
  const { pieces } = engine.build({ name: "test", sliders: {}, parts: [{ name: "base", code: "return box(30, 30, 5);" }, { name: "knob", code: "return box(10, 10, 5).move(50, 0, 0);" }] });
  expect(pieces[0]!.checks.find((c) => c.id === "joined")!.detail).toBe("2 separate bodies. Not touching the rest: knob near (50, 0, 2.5).");
});

test("too big for the printer is caught", () => {
  expect(check("return box(230, 20, 10);").size!.result).toBe("fail");
  expect(check("return box(220, 20, 10);").size!.result).toBe("pass");
});

test("things that can't stand on any side are caught", () => {
  expect(check("return ball(8);").stands!.result).toBe("fail");
  // A bigger ball can lean on supports, and a small foot gets a rim.
  expect(check("return ball(40);").stands).toMatchObject({ result: "pass", helped: true });
  expect(check("return box(5, 5, 5);").stands).toMatchObject({ result: "pass", helped: true });
  expect(check("return box(20, 20, 40);").stands!.helped).toBeUndefined();
});

test("wide undersides get supports, small gaps don't", () => {
  const spool = check("return cylinder(60, 5).add(cylinder(15, 40), cylinder(60, 5).move(0, 0, 35));").overhangs!;
  expect(spool).toMatchObject({ result: "pass", helped: true });
  expect(spool.detail).toContain("we added supports");
  expect(check("return box(60, 60, 5).cut(cylinder(9, 2).move(0, 0, -0.5), cylinder(9, 2).move(0, 0, 3.5));").overhangs!.helped).toBeUndefined();
});

test("pieces that are drawn apart can't be checked for a fit, and Claude hears that", () => {
  const pegAt = (x: number, wide: number) => engine.build({ name: "test", sliders: {}, parts: [
    { name: "block", piece: "block", code: "return box(40, 40, 20).cut(cylinder(10.8, 12).move(0, 0, 10));" },
    { name: "peg", piece: "peg", code: `return cylinder(${wide}, 30).move(${x}, 0, 10);` },
  ] });
  const fit = (built: ReturnType<typeof pegAt>) => built.pieces.flatMap((piece) => piece.checks).find((c) => c.id === "fits")?.result;
  const together = pegAt(0, 10), tight = pegAt(0, 10.7), away = pegAt(60, 10.7);
  expect([fit(together), fit(tight), fit(away)]).toEqual(["pass", "warn", undefined]);
  expect([together.notes, tight.notes]).toEqual([[], []]);
  expect(away.notes).toEqual([expect.stringMatching(/couldn't check whether these pieces fit.*: block, peg\..*draw them put together/)]);
});

test("each thing is turned to its best side for printing", () => {
  const pose = (code: string) => engine.build({ name: "test", sliders: {}, parts: [{ name: "thing", code }] }).pieces[0]!.pose;
  expect(pose("return box(40, 40, 10);")).toBe("standing as shown");
  // A lid with its rim pointing down prints upside down.
  expect(pose("return box(50, 50, 4).add(box(44, 44, 6).cut(box(40, 40, 9).move(0, 0, -1)).move(0, 0, -5));")).toBe("upside down");
  // An L-shaped bracket prints on its side.
  expect(pose("return stroke([[0, 60], [0, 0], [50, 30]], 6, { round: 8 }).stand(25);")).toMatch(/^lying on its (back|front)$/);
});
