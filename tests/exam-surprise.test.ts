import { beforeAll, expect, test } from "vitest";
import type { Engine } from "../src/engine/engine.ts";
import { nodeEngine } from "../src/engine/node.ts";
import { mark, SURPRISE } from "./exam.ts";

// In a file of its own, so the two halves of the exam run at the same time.
let engine: Engine;
beforeAll(async () => { engine = await nodeEngine(); });

test.each(SURPRISE)("the critic is right about: $name", (question) => {
  const { missed, wrong } = mark(engine, question);
  expect({ missed, wrong }).toEqual({ missed: [], wrong: [] });
});
