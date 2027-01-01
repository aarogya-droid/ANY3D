import { beforeAll, describe, expect, test } from "vitest";
import type { Engine, Model } from "../src/engine/engine.ts";
import { nodeEngine } from "../src/engine/node.ts";
import * as models from "./models.ts";

let engine: Engine;
beforeAll(async () => { engine = await nodeEngine(); });

describe.each(Object.entries(models as Record<string, Model>))("%s", (_, model) => {
  test("passes every check, and every part can be clicked", () => {
    const built = engine.build(model);
    const problems = built.pieces.flatMap((piece) => piece.checks.filter((c) => c.result !== "pass").map((c) => `${piece.name}: ${c.detail}`));
    expect([...problems, ...built.notes]).toEqual([]);
    expect(new Set(built.mesh.owner).size).toBe(model.parts.length);
  });

  test("stays solid and in one piece at both ends of every slider", () => {
    for (const [name, slider] of Object.entries(model.sliders)) {
      for (const value of [slider.min, slider.max]) {
        const built = engine.build({ ...model, sliders: { ...model.sliders, [name]: { ...slider, value } } });
        const failed = built.pieces.flatMap((piece) => piece.checks.filter((c) => c.result === "fail").map((c) => c.detail));
        expect(failed, `${name} = ${value}`).toEqual([]);
      }
    }
  });
});

test("changing one part leaves the others exactly as they were", () => {
  const before = engine.build(models.headphoneHook);
  const parts = models.headphoneHook.parts.map((part) => part.name === "lip" ? { ...part, code: part.code.replace("[r, 46]", "[r + 2, 54]") } : part);
  const after = engine.build({ ...models.headphoneHook, parts });
  const prints = (built: typeof before) => Object.fromEntries(built.parts.map((part) => [part.name, part.fingerprint]));
  const [was, now] = [prints(before), prints(after)];
  expect(now["wall plate"]).toBe(was["wall plate"]);
  expect(now.arm).toBe(was.arm);
  expect(now.lip).not.toBe(was.lip);
});

test("two parts can't share a name", () => {
  const part = { name: "a", code: "return box(5, 5, 5);" };
  expect(() => engine.build({ name: "x", sliders: {}, parts: [part, part] })).toThrow('Two parts are called "a"');
});
