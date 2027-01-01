import type { QuickJSContext, QuickJSWASMModule } from "quickjs-emscripten-core";
import { PRELUDE, type ShapeNode } from "./library.ts";

/** A problem in the model itself, worded so Claude can fix it. */
export class ModelError extends Error {
  override name = "ModelError";
}

/** Real parts use about 0.1 MB and 1 tick, so these limits only ever stop runaway code. */
const MEMORY_LIMIT = 4 * 1024 * 1024;
const STACK_LIMIT = 256 * 1024;
/**
 * Workers freeze the clock while code runs, so runaway loops are stopped by counting work, not time.
 * Code built to be slow on purpose can still take seconds. The cpu_ms limit in wrangler.jsonc and
 * the limits per person stop that.
 */
const MAX_TICKS = 50;
const MAX_OUTPUT = 400_000;

/**
 * Runs one part's code in a fresh QuickJS context. It has no network, clock, files or access to
 * other parts, and the only thing that comes out is the tree of shapes it asked for.
 */
export function runPart(quickjs: QuickJSWASMModule, name: string, code: string, params: Record<string, number>): ShapeNode {
  return inBox(quickjs, name, params, (context) => {
    // The wrapper stays on the first line so error line numbers match what Claude wrote.
    const json = evaluate(context, `JSON.stringify(__node((function () { "use strict"; ${code}\n})()))`, "part", name);
    if (typeof json === "string" && json.length > MAX_OUTPUT) throw new ModelError(`Part "${name}" is too detailed. Use fewer shapes.`);
    const tree: unknown = typeof json === "string" ? JSON.parse(json) : undefined;
    if (typeof tree !== "object" || tree === null) throw new ModelError(`Part "${name}": the code must return a 3D shape.`);
    return tree as ShapeNode;
  });
}

/** What some code has made: the shapes it gave a name, or what it returned if it got that far. */
export interface SoFar { named: Record<string, ShapeNode[]>; value?: ShapeNode[] }

/** Runs the beginning of a part's code a few times, each time a bit further. What can't run yet gives nothing. */
export function runBeginnings(quickjs: QuickJSWASMModule, params: Record<string, number>, list: { code: string; names: string[] }[]): (SoFar | null)[] {
  return inBox(quickjs, "part", params, (context) => list.map(({ code, names }) => {
    try {
      const json = evaluate(context, `JSON.stringify(__soFar((function () { "use strict"; ${code}\n;return new __Named({ ${names.map((name) => `${name}: typeof ${name} === "undefined" ? undefined : ${name}`).join(", ")} }); })()))`, "part", "part");
      return typeof json === "string" && json.length <= MAX_OUTPUT ? JSON.parse(json) : null;
    } catch (error) {
      if (error instanceof ModelError) return null;
      throw error;
    }
  }));
}

function inBox<T>(quickjs: QuickJSWASMModule, name: string, params: Record<string, number>, work: (context: QuickJSContext) => T): T {
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(MEMORY_LIMIT);
  runtime.setMaxStackSize(STACK_LIMIT);
  let ticks = 0;
  runtime.setInterruptHandler(() => ++ticks > MAX_TICKS);
  const context = runtime.newContext();
  try {
    evaluate(context, PRELUDE, "library", name);
    evaluate(context, `Object.defineProperty(globalThis, "p", { value: Object.freeze(${JSON.stringify(params)}) });`, "sliders", name);
    return work(context);
  } finally {
    context.dispose();
    runtime.dispose();
  }
}

function evaluate(context: QuickJSContext, code: string, file: string, part: string): unknown {
  const result = context.evalCode(code, file);
  if (result.error) {
    const error: unknown = context.dump(result.error);
    result.error.dispose();
    throw new ModelError(`Part "${part}": ${describe(error)}`);
  }
  const value = context.dump(result.value);
  result.value.dispose();
  return value;
}

/** Code in the box can throw anything, not just errors. */
function describe(error: unknown): string {
  if (typeof error !== "object" || error === null) return String(error);
  const { name, message, stack } = error as { name?: unknown; message?: unknown; stack?: unknown };
  if (name === "InternalError" && message === "interrupted") return "the code ran too long. Check for a loop that never ends.";
  const line = typeof stack === "string" ? /\bpart:(\d+)/.exec(stack)?.[1] : undefined;
  return `${line ? `line ${line}: ` : ""}${typeof message === "string" ? message : "unknown error"}`;
}
