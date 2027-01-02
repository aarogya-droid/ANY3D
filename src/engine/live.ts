import type { Manifold, ManifoldToplevel } from "manifold-3d";
import type { QuickJSWASMModule } from "quickjs-emscripten-core";
import { applyStep } from "./apply.ts";
import { Builder, fmt } from "./build.ts";
import { toMesh, type Mesh } from "./engine.ts";
import type { ShapeNode } from "./library.ts";
import { beginnings, words } from "./reading.ts";
import type { Files } from "./opened.ts";
import { ModelError, runBeginnings } from "./sandbox.ts";
import { spun, stepName, type Matrix, type Step } from "./steps.ts";

/**
 * Lets people watch while Claude is still writing a part. It runs the code again and again, each
 * time a bit further, and works out what changed. Nothing here is saved or checked.
 */

/** One thing Claude did: it put something in, or changed what was there. */
export interface Moment {
  /** The name it has in the code. Empty for the part itself. */
  key: string;
  text: string;
  how: "new" | "add" | "cut" | "move" | "pull" | "stand" | "shape" | "size" | "done";
  /**
   * Meshes by ID: how it looks now, what it was made from, and what was added or cut away. The view
   * works out by itself how something looks after a move or with something added, so then `now` has no mesh.
   */
  now: string; from?: string; with?: string;
  /** For moves, the way from the old place to the new one. */
  matrix?: Matrix;
  /** Things that are part of this one from now on. */
  uses: string[];
  /** Set when a part is being changed and this was already there before. */
  same?: true;
}
export interface Look {
  code: string; params: Record<string, number>; steps: Step[];
  /** How far into the code people have already seen, and whether Claude has finished writing it. */
  seen: number; done: boolean;
  /** Meshes the view still has. */
  have: string[];
  /** Shapes from files the person opened. */
  files?: Files;
  /** The part before the change, to tell what's new. */
  before?: { code: string; params: Record<string, number>; steps: Step[] };
}
export interface Watched { moments: Moment[]; meshes: Map<string, Mesh>; seen: number }
/** A moment before it's clear which meshes the view needs for it. */
type Draft = Omit<Moment, "now" | "from" | "with"> & { now: ShapeNode; from?: ShapeNode; with?: ShapeNode };

/** More than this can't be followed by eye anyway. */
const MOST_RUNS = 40, MOST_MOMENTS = 24;
/** What people saw last is found by running this many earlier places again, because not every place can run. */
const LOOK_BACK = 6;
/** Outlines are drawn this thick, in mm, so they can be seen lying on the bench. */
const PAPER = 0.8;
/** Curves may be off by this share of a shape's size. That's about a pixel, and it keeps the meshes small. */
const ROUGH = 1 / 900, SIDES = 56, MOST_TRIANGLES = 5000;
const FLAT = new Set(["rect", "circle", "poly", "stroke", "text", "add2", "cut2", "and2", "move2", "turn2", "flip2", "grow", "round", "fillet"]);
const LISTS = /^(add|cut|and)2?$/, MOVES = /^(move|turn)2?$/, COPIES = /^(move|turn|flip|scale)2?$/;

export function watchPart(wasm: ManifoldToplevel, quickjs: QuickJSWASMModule, { code, params, steps, seen, done, have, before, files }: Look): Watched {
  const all = beginnings(code), fresh = all.filter(({ end }) => end > seen), last = done ? { end: code.length, names: [] } : fresh.at(-1);
  if (!last) return { moments: [], meshes: new Map(), seen };
  const every = Math.ceil(fresh.length / MOST_RUNS), shown = fresh.filter((_, i) => (fresh.length - 1 - i) % every === 0);
  const places = [...all.filter(({ end }) => end <= seen).slice(-LOOK_BACK), ...shown, ...(done ? [last] : [])];
  const runs = runBeginnings(quickjs, params, places.map(({ end, names }) => ({ code: code.slice(0, end), names })));

  const builder = new Builder(wasm, SIDES, files), shapes = new Shapes(), drafts: Draft[] = [];
  /** Everything that's on the bench now, by the name it has in the code. */
  let bench = new Map<string, ShapeNode>();
  runs.forEach((run, i) => {
    if (!run) return;
    const next = new Map(run.value ? bench : []);
    try {
      for (const [name, nodes] of Object.entries(run.value ? { "": run.value } : run.named)) if (nodes.length) next.set(name, shapes.bundle(nodes));
    } catch (error) {
      if (error instanceof ModelError) return;
      throw error;
    }
    if (places[i]!.end > seen) for (const [key, node] of next) {
      const draft = bench.get(key) === node ? undefined : draftOf(key, node, bench, shapes);
      if (draft) drafts.push(draft);
    }
    bench = next;
  });

  const past = before && pastOf(quickjs, shapes, before), sameAs = (id: string) => !!past?.ids.has(id) && { same: true as const };
  const meshes = new Map<string, Mesh>(), moments: Moment[] = [], given = new Set(have);
  const give = (id: string, make: () => Manifold) => { if (!given.has(id)) { meshes.set(id, rough(builder, make())); given.add(id); } return id; };
  const draw = (node: ShapeNode) => give(shapes.id(node), () => (FLAT.has(node.k) ? builder.keep(builder.flat(node).extrude(PAPER)) : builder.solid(node)));
  // Half-written code often can't be built, and that's fine. Anything else is a crash on our side.
  const attempt = (work: () => void) => { try { work(); } catch (error) { if (!(error instanceof ModelError || error instanceof wasm.ManifoldError)) throw error; } };
  try {
    for (const { now, from, with: other, ...rest } of thinned(drafts)) attempt(() => {
      const knows = from && given.has(shapes.id(from)) && (rest.how === "move" || rest.how === "add"), other_ = other && draw(other);
      if (knows) given.add(shapes.id(now)); else draw(now);
      moments.push({ ...rest, now: shapes.id(now), ...(from && { from: shapes.id(from) }), ...(other_ && { with: other_ }), ...sameAs(shapes.id(now)) });
    });
    const part = bench.get("");
    if (done && part && !FLAT.has(part.k)) attempt(() => {
      const finished = (node: ShapeNode, tell?: (step: Step, from: string, now: string, solid: Manifold) => void) => {
        let solid = builder.solid(node), now = shapes.id(node);
        // Changes made by hand come after the code. Cutting another part out needs that part, so it only shows in the finished model.
        for (const step of steps) if (!step.off && step.kind !== "cutaway") attempt(() => {
          const next = applyStep(builder, solid, step, new Map()), from = now;
          [solid, now] = [next, afterStep(from, step)];
          tell?.(step, from, now, next);
        });
        return { solid, now };
      };
      // When only a size changed, the code has nothing new to tell. Then what it did to the part is told in one go.
      const old = before && code === before.code && seen >= code.length && JSON.stringify(steps) === JSON.stringify(before.steps) && !past!.ids.has(shapes.id(part)) ? past!.part : undefined;
      const { solid, now } = finished(part, (step, from, now, solid) => {
        if (old) return;
        give(now, () => solid);
        moments.push({ key: "", text: stepName(step), how: "shape", now, from, uses: [], ...sameAs(now) });
      });
      if (old) moments.push({ key: "", text: sizeNews(finished(old).solid, solid), how: "size", now: give(now, () => solid), uses: [] });
      moments.push({ key: "", text: "", how: "done", now: give(now, () => solid), uses: [], ...sameAs(now) });
    });
  } finally {
    builder.dispose();
  }
  return { moments, meshes, seen: last.end };
}

const afterStep = (id: string, step: Step) => hash(`${id}${JSON.stringify(step)}`);

/** Every shape a part went through while it was made, and the part itself. This only reads recipes, so it's quick. */
function pastOf(quickjs: QuickJSWASMModule, shapes: Shapes, { code, params, steps }: { code: string; params: Record<string, number>; steps: Step[] }): { ids: Set<string>; part?: ShapeNode } {
  const past: { ids: Set<string>; part?: ShapeNode } = { ids: new Set() }, { ids } = past, every = beginnings(code), skip = Math.ceil(every.length / MOST_RUNS);
  const places = [...every.filter((_, i) => i % skip === 0), { end: code.length, names: [] }];
  for (const run of runBeginnings(quickjs, params, places.map(({ end, names }) => ({ code: code.slice(0, end), names })))) for (const [name, nodes] of Object.entries(run?.value ? { "": run.value } : run?.named ?? {})) {
    if (!nodes.length) continue;
    try {
      const node = shapes.bundle(nodes);
      let id = shapes.id(node);
      ids.add(id);
      if (!name) past.part = node;
      if (!name) for (const step of steps) if (!step.off && step.kind !== "cutaway") ids.add((id = afterStep(id, step)));
    } catch (error) {
      if (!(error instanceof ModelError)) throw error;
    }
  }
  return past;
}

/** What a new size did to a part. */
function sizeNews(old: Manifold, now: Manifold): string {
  const [a, b] = [old.boundingBox(), now.boundingBox()], size = ({ min, max }: typeof a) => max.map((v, i) => v - min[i]!), differ = (a: ArrayLike<number>, b: ArrayLike<number>) => [0, 1, 2].some((i) => Math.abs(a[i]! - b[i]!) > 0.05);
  return differ(size(a), size(b)) ? `Now ${mm(...size(b))}` : differ(a.min, b.min) ? "Moved along" : "Changed to match";
}

/** A small mesh that looks right from a distance. */
function rough(builder: Builder, solid: Manifold): Mesh {
  if (solid.isEmpty()) throw new ModelError("Nothing is left of it.");
  const { min, max } = solid.boundingBox(), size = Math.max(...max.map((v, i) => v - min[i]!));
  for (let off = size * ROUGH; ; off *= 3) {
    const simple = builder.keep(solid.simplify(off));
    if (simple.numTri() <= MOST_TRIANGLES || off > size / 100) return toMesh(simple, new Map());
  }
}

/** Works out what happened to one thing. Nothing, when it's only a second name for something that's there already. */
function draftOf(key: string, node: ShapeNode, bench: Map<string, ShapeNode>, shapes: Shapes): Draft | undefined {
  const old = bench.get(key), others = [...bench].filter(([name]) => name !== key);
  const { from, steps, tools } = trace(node, [...(old ? [old] : []), ...others.map(([, other]) => other)]), op = steps.at(-1);
  if (from && !op) return undefined;
  // A name can be used again later, so something that was only moved or mirrored is a copy.
  const copyOf = from && from !== old && key && steps.every(({ k }) => COPIES.test(k)) ? others.find(([, other]) => other === from)?.[0] : undefined;
  const uses = copyOf === undefined ? others.filter(([, other]) => shapes.isIn(other, node)).map(([name]) => name) : [];
  const draft = { key, now: node, uses, ...(from && { from }) }, copy = copyOf && words(copyOf);
  if (!from || !op) return { ...draft, how: "new", text: capital(said(node)) };
  if (steps.every(({ k }) => MOVES.test(k))) {
    const way = steps.some(({ k }) => k.startsWith("turn")) ? "turned" : "moved";
    return { ...draft, how: "move", text: copyOf === undefined ? `${capital(way)} into place` : `A copy${copy ? ` of the ${copy}` : ""}, ${way} into place`, matrix: steps.map(matrixOf).reduce(times) };
  }
  const kind = op.k.replace("2", "");
  if (steps.length === 1 && tools.length && kind !== "and") return { ...draft, how: kind as "add" | "cut", text: `${kind === "cut" ? "Cut out" : "Added"} ${listed(tools, from, others, shapes)}`, with: shapes.bundle(tools) };
  const did = steps.find(({ k }) => !MOVES.test(k)) ?? op;
  switch (did.k) {
    case "extrude": return { ...draft, how: "pull", text: `Pulled up, ${mm(did.h)} tall` };
    case "stand": return { ...draft, how: "stand", text: `Stood up, ${mm(did.t)} wide` };
    case "spin": return { ...draft, how: "shape", text: "Spun into a round shape" };
    case "round": return { ...draft, how: "shape", text: "Rounded the corners" };
    case "fillet": return { ...draft, how: "shape", text: "Filled the inner corners" };
    case "grow": return { ...draft, how: "shape", text: Number(did.d) > 0 ? "Made a bit bigger" : "Made a bit smaller" };
    case "flip": case "flip2": return { ...draft, how: "shape", text: copyOf === undefined ? "Mirrored" : `A mirrored copy${copy ? ` of the ${copy}` : ""}` };
    case "scale": return { ...draft, how: "shape", text: "Resized" };
    case "hull": return { ...draft, how: "shape", text: "Wrapped into one smooth shape" };
    case "and": case "and2": return { ...draft, how: "shape", text: "Trimmed to shape" };
    default: return { ...draft, how: "shape", text: capital(said(node)) };
  }
}

/** Finds what a new shape was made from, what was done to it, and what was added or cut away. */
function trace(next: ShapeNode, bench: ShapeNode[]): { from?: ShapeNode; steps: ShapeNode[]; tools: ShapeNode[] } {
  const steps: ShapeNode[] = [];
  for (let at: ShapeNode | undefined = next; at; at = at.of?.[0]) {
    if (bench.includes(at)) { const op = steps.at(-1); return { from: at, steps, tools: op && LISTS.test(op.k) ? op.of!.slice(1) : [] }; }
    // Adding twice in a row makes one longer list. Then what was there before is the start of it.
    const { k, of = [] } = at, start = LISTS.test(k) ? bench.find((one) => one.k === k && one.of!.length < of.length && one.of!.every((child, i) => child === of[i])) : undefined;
    steps.push(at);
    if (start) return { from: start, steps, tools: of.slice(start.of!.length) };
  }
  return { steps: [], tools: [] };
}

/** Shapes with the same recipe become the same object, so they're built once and are easy to compare. */
class Shapes {
  private readonly known = new Map<string, ShapeNode>();
  private readonly ids = new Map<ShapeNode, string>();
  private readonly bundles = new Set<ShapeNode>();

  /** A list of shapes, such as four legs made in one go, counts as one thing. */
  bundle(nodes: ShapeNode[]): ShapeNode {
    if (nodes.length === 1) return this.same(nodes[0]!);
    const made = this.same({ k: FLAT.has(nodes[0]!.k) ? "add2" : "add", of: nodes });
    this.bundles.add(made);
    return made;
  }

  same(node: ShapeNode, depth = 0): ShapeNode {
    if (this.ids.has(node)) return node;
    if (typeof node !== "object" || node === null || depth > 300) throw new ModelError("Not a shape.");
    const of = Array.isArray(node.of) ? node.of.map((child) => this.same(child, depth + 1)) : undefined;
    const id = hash(JSON.stringify({ ...node, of: of?.map((child) => this.ids.get(child)) })), known = this.known.get(id);
    if (known) return known;
    const made = { ...node, ...(of && { of }) };
    this.known.set(id, made);
    this.ids.set(made, id);
    return made;
  }

  id(node: ShapeNode): string { return this.ids.get(node)!; }

  isIn(small: ShapeNode, big: ShapeNode, looked = new Set<ShapeNode>()): boolean {
    if (small === big) return true;
    if (this.bundles.has(small)) return small.of!.some((child) => this.isIn(child, big));
    if (looked.has(big)) return false;
    looked.add(big);
    const { of = [] } = big;
    // The start of a longer list counts too, such as a wall with one of its three holes.
    return (LISTS.test(big.k) && small.k === big.k && small.of!.every((child, i) => child === of[i])) || of.some((child) => this.isIn(small, child, looked));
  }
}

function hash(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); a ^= a >>> 15; b ^= b >>> 13; }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** Moves in a row become one, and when there's still too much to follow, evenly spread ones go. */
function thinned(drafts: Draft[]): Draft[] {
  const out: Draft[] = [];
  for (const draft of drafts) {
    const last = out.at(-1);
    if (last?.how === "move" && draft.how === "move" && last.key === draft.key && draft.from === last.now) out[out.length - 1] = { ...draft, ...(last.from && { from: last.from }), text: /^(A copy|Turned)/.test(last.text) ? last.text : draft.text, matrix: times(draft.matrix!, last.matrix!), uses: [...new Set([...last.uses, ...draft.uses])] };
    else out.push(draft);
  }
  const every = Math.ceil(out.length / MOST_MOMENTS);
  return out.filter((_, i) => (out.length - 1 - i) % every === 0);
}

function matrixOf(node: ShapeNode): Matrix {
  const v = (key: string) => Number(node[key]) || 0, rad = Math.PI / 180;
  if (node.k === "turn2") return spun([0, 0, v("deg") * rad], [0, 0, 0]);
  if (node.k === "turn") return spun([v("x") * rad, v("y") * rad, v("z") * rad], [0, 0, 0]);
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, v("x"), v("y"), v("z"), 1];
}
/** First b, then a. */
function times(a: Matrix, b: Matrix): Matrix {
  return Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + a[k * 4 + (i % 4)]! * b[Math.floor(i / 4) * 4 + k]!, 0)) as Matrix;
}

// Words

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const mm = (...sizes: unknown[]) => `${sizes.map((v) => fmt(Math.round(Number(v) * 10) / 10)).join(" × ")} mm`;
/** The shape itself, without how it was moved, turned or mirrored. */
const core = (node: ShapeNode): ShapeNode => (COPIES.test(node.k) && node.of?.[0] ? core(node.of[0]) : node);

/** The library makes these from a hole, a cone for the screw's head and a bit of room above it. */
const isScrewHole = ({ k, of = [] }: ShapeNode) => k === "add" && of.length === 3 && of.map(core).every(({ k, h, taper, of }, i) => k === "extrude" && of?.[0]?.k === "circle" && (taper !== 1) === (i === 1) && (i < 2 || h === 0.5));

/** What a shape is called, and how big it is. */
function describe(node: ShapeNode): [name: string, size: string] {
  const { k, of = [] } = core(node), it = core(node), inner = of[0] && core(of[0]);
  if (isScrewHole(it)) return ["screw hole", `${mm(inner!.of![0]!.d)} wide`];
  switch (k) {
    case "rect": return ["rectangle", mm(it.w, it.h)];
    case "circle": return ["circle", `${mm(it.d)} wide`];
    case "poly": return ["outline", ""];
    case "stroke": return ["line", `${mm(it.t)} thick`];
    case "text": return [`letters “${String(it.s).slice(0, 24)}”`, ""];
    case "extrude":
      if (inner?.k === "rect") return ["block", mm(inner.w, inner.h, it.h)];
      if (inner?.k === "circle") return [it.taper === 1 ? "cylinder" : "cone", `${mm(inner.d)} wide, ${mm(it.h)} tall`];
      return inner?.k === "text" ? describe(inner) : ["shape", `${mm(it.h)} tall`];
    case "stand": return ["shape", `${mm(it.t)} wide`];
    case "spin": return ["round shape", ""];
    case "ball": return ["ball", mm(it.d)];
    case "rod": return ["bar", `${mm(it.d)} thick`];
    case "hull": return ["smooth shape", ""];
    default: return inner ? describe(inner) : ["shape", ""];
  }
}
function said(node: ShapeNode): string {
  const names = gathered(node).map((one) => describe(one)[0]), [name, size] = describe(node);
  if (names.length > 1) return names.every((other) => other === names[0]) ? several(names.length, names[0]!) : `${names[0]} and ${names.length - 1} more`;
  return size ? `${name}, ${size}` : name;
}
/** Everything that was put together, also when that happened in several rounds. */
function gathered(node: ShapeNode): ShapeNode[] {
  const it = core(node);
  return /^add2?$/.test(it.k) && !isScrewHole(it) ? it.of!.flatMap(gathered) : [it];
}
const several = (count: number, name: string) => (name.startsWith("letters") ? `${count} × ${name}` : `${count} ${name}s`);
const article = (text: string) => (text.startsWith("letters") ? text : /^\d/.test(text) ? text : /^[aeiou]/.test(text) ? `an ${text}` : `a ${text}`);

/** Names what was added or cut away: by what the code calls it, or by what it is. */
function listed(tools: ShapeNode[], from: ShapeNode, others: [string, ShapeNode][], shapes: Shapes): string {
  const twin = core(LISTS.test(from.k) ? from.of!.at(-1)! : from);
  if (tools.every((tool) => core(tool) === twin)) return tools.length > 1 ? `${tools.length} more of the same` : "another one of the same";
  const count = new Map<string, { called: boolean; times: number; one: string }>();
  for (const tool of tools) {
    const called = others.map(([key, node]) => (shapes.isIn(node, tool) ? words(key) : "")).find(Boolean), name = called ?? describe(tool)[0];
    count.set(name, { called: !!called, one: called ? `the ${called}` : article(said(tool)), times: (count.get(name)?.times ?? 0) + 1 });
  }
  const all = [...count].map(([name, { called, times, one }]) => (times === 1 ? one : called ? `${times} × ${name}` : several(times, name)));
  return all.length > 3 ? `${tools.length} shapes` : all.join(" and ");
}
