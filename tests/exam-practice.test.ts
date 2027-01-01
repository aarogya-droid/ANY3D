import { beforeAll, expect, test } from "vitest";
import type { Engine } from "../src/engine/engine.ts";
import { nodeEngine } from "../src/engine/node.ts";
import { mark, nameOf, PRACTICE, wellPut } from "./exam.ts";

let engine: Engine;
beforeAll(async () => { engine = await nodeEngine(); });
const seen = new Set<string>();

test.each(PRACTICE)("the critic is right about: $name", (question) => {
  const { missed, wrong, problems } = mark(engine, question);
  expect({ missed, wrong }).toEqual({ missed: [], wrong: [] });
  for (const problem of problems) { seen.add(nameOf(problem)); expect(wellPut(problem), nameOf(problem)).toBe(true); }
});

test("the exam covers every kind of problem", () => {
  expect([...seen].sort()).toEqual(["bottom warn", "fits fail", "fits warn", "holes warn", "joined fail", "overhangs helped", "overhangs warn", "size fail", "snaps fail", "snaps warn", "stands fail", "stands helped", "walls fail", "walls warn"]);
});
