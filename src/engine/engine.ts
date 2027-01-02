import type { Manifold, ManifoldToplevel } from "manifold-3d";
import type { QuickJSWASMModule } from "quickjs-emscripten-core";
import { Builder } from "./build.ts";
import { checkPiece, choosePose, footing, plasticIn, steady, type Check, type Pose, type Result } from "./checks.ts";
import { applyStep } from "./apply.ts";
import { apart, fits, type Place } from "./critic.ts";
import { watchPart, type Look, type Watched } from "./live.ts";
import { openFile, type Files, type Opened } from "./opened.ts";
import { ModelError, runPart } from "./sandbox.ts";
import type { Step } from "./steps.ts";
import { flatFoot, propUp, rimAround, type Help } from "./supports.ts";
import type { Box, Vec3 } from "./vec.ts";

/** Without a unit a slider is in mm. An empty unit means a count, which moves in whole steps. */
export interface Slider { label: string; value: number; min: number; max: number; unit?: "mm" | "°" | "" }
export interface Part {
  name: string;
  code: string;
  color?: string;
  /** Parts with the same piece are fused into one printed object. Parts without one share "main". */
  piece?: string;
  /** Changes made by hand, applied in order after the code. */
  steps?: Step[];
}
export interface Model { name: string; sliders: Record<string, Slider>; parts: Part[] }

/** Triangles of the whole model, each labelled with the part it belongs to. */
export interface Mesh { positions: Float32Array; triangles: Uint32Array; owner: Uint16Array }
/** Supports and a rim that hold something while it prints: in printing position, and where they are around the model itself. */
export interface Extra { print: Mesh; shown: Mesh; volume: number }
/** `up` is the way the printer builds it, seen from the model. `plastic` is about how many grams it takes, without what we add. */
export interface Piece { name: string; parts: string[]; pose: string; up: Vec3; checks: Check[]; size: [number, number, number]; volume: number; plastic: number; print: Mesh; extra: Extra | null }
export interface Built {
  mesh: Mesh;
  parts: { name: string; color: string; fingerprint: string; print: Mesh; extra: Extra | null; box: Box; remarks: Remark[] }[];
  pieces: Piece[];
  result: Result;
  notes: string[];
}

/** Something to know about one hand-made step: it was left out, or done a little differently. */
export interface Remark { step: number; skipped: boolean; text: string }

/** What people see when nobody picked a colour. Most things are printed in one. */
const SILVER = "#c3c5ca";
/** Only for Claude's pictures, so it can tell the parts apart. */
export const PALETTE = ["#f2a03d", "#3d8bd9", "#4fb286", "#d9596b", "#8f6bd1", "#e0c341", "#5fb8c4", "#c77b4a"];
const MAX_TRIANGLES = 150_000;

export class Engine {
  private readonly wasm: ManifoldToplevel;
  private readonly quickjs: QuickJSWASMModule;

  constructor(wasm: ManifoldToplevel, quickjs: QuickJSWASMModule) {
    this.wasm = wasm;
    this.quickjs = quickjs;
  }

  /** Runs every part's code, builds the solids and checks them. Throws ModelError if the code is wrong. */
  build(model: Model, files: Files = new Map()): Built {
    const names = model.parts.map((part) => part.name);
    const twice = names.find((name, i) => names.indexOf(name) !== i);
    if (twice) throw new ModelError(`Two parts are called "${twice}". Give each part its own name.`);

    const params = Object.fromEntries(Object.entries(model.sliders).map(([name, slider]) => [name, slider.value]));
    const builder = new Builder(this.wasm, undefined, files);
    try {
      const remarks: Remark[][] = model.parts.map(() => []), coded: Manifold[] = [];
      const shaped = model.parts.map((part, i) => {
        const tree = runPart(this.quickjs, part.name, part.code, params);
        try {
          const solid = (coded[i] = builder.solid(tree));
          if (solid.isEmpty()) throw new ModelError("the shape came out empty. Check that cuts don't remove all of it.");
          return this.withSteps(builder, part, solid, remarks[i]!, (step) => step.kind !== "cutaway" && step.kind !== "lighten", new Map());
        } catch (error) {
          // Only these two mean the design is at fault. Anything else is a crash on our side.
          if (error instanceof ModelError || error instanceof this.wasm.ManifoldError) throw new ModelError(`Part "${part.name}": ${error.message}`);
          throw error;
        }
      });
      // A honeycomb keeps clear of the parts it's joined to, so those had to be there first. Steps go in order, so this part starts over.
      const lightened = shaped.map((solid, i) => {
        const part = model.parts[i]!;
        if (!part.steps?.some((step) => step.kind === "lighten" && !step.off)) return solid;
        const joined = shaped.flatMap((other, k): [string, Manifold][] => (k !== i && pieceOf(model.parts[k]!) === pieceOf(part) ? [[names[k]!, other]] : []));
        return this.withSteps(builder, part, coded[i]!, (remarks[i] = []), (step) => step.kind !== "cutaway", new Map(joined));
      });
      // Parts that cut into each other all use the shapes from before any of those cuts.
      const others = new Map(lightened.map((solid, i) => [names[i]!, solid]));
      const solids = lightened.map((solid, i) => {
        const done = this.withSteps(builder, model.parts[i]!, solid, remarks[i]!, (step) => step.kind === "cutaway", others);
        // Since Manifold 4 a shape only gets an ID here. Without it, clicks can't be matched to parts.
        return builder.keep(done.asOriginal());
      });
      const ownerOf = new Map(solids.map((solid, i) => [solid.originalID(), i]));
      const nameOf = new Map(solids.map((solid, i) => [solid.originalID(), names[i]!]));

      const groups = new Map<string, number[]>();
      model.parts.forEach((part, i) => groups.set(pieceOf(part), [...(groups.get(pieceOf(part)) ?? []), i]));

      const shown: Mesh[] = [], fusedAs: { name: string; solid: Manifold }[] = [];
      const pieces = [...groups].map(([name, members]): Piece => {
        const fused = builder.keep(this.wasm.Manifold.union(members.map((i) => solids[i]!)));
        if (fused.numTri() > MAX_TRIANGLES) throw new ModelError(`The model is too detailed: a finished piece has ${fused.numTri()} triangles and the most is ${MAX_TRIANGLES}. Round shapes cost the most, so use box() for tiny details and have fewer balls, rods and rounded edges.`);
        shown.push(toMesh(fused, ownerOf));
        fusedAs.push({ name, solid: fused });
        const { pose, posed, ready, help, extra, place } = this.getReady(builder, fused), box = ready.boundingBox();
        return {
          name,
          parts: members.map((i) => names[i]!),
          pose: pose.label,
          up: pose.down.map((v) => (v ? -v : 0)) as Vec3,
          checks: checkPiece(builder, fused, pose, ready, help, nameOf, place, posed),
          size: box.max.map((v, i) => v - box.min[i]!) as [number, number, number],
          volume: ready.volume(),
          plastic: plasticIn(ready),
          print: toMesh(ready, ownerOf),
          extra,
        };
      });
      if (pieces.length > 1) {
        for (const [name, check] of fits(builder, fusedAs)) pieces.find((piece) => piece.name === name)!.checks.push(check);
        const loose = apart(fusedAs);
        if (loose.length) builder.notes.push(`The critic couldn't check whether these pieces fit, because they're drawn away from the others: ${loose.join(", ")}. If any of them go together, such as a lid on its box, draw them put together with edit_model and read the checks again before you reply. Only pieces that never touch in use may stay apart. Each one is laid flat for printing anyway.`);
      }
      // A part that is a whole piece by itself is ready already. The others can be downloaded alone too.
      const alone = solids.map((solid, i) => {
        const piece = pieces.find(({ parts }) => parts.length === 1 && parts[0] === names[i]);
        if (piece) return piece;
        const { ready, extra } = this.getReady(builder, solid);
        return { print: toMesh(ready, ownerOf), extra };
      });

      return {
        mesh: join(shown),
        parts: solids.map((solid, i) => ({
          name: names[i]!,
          color: model.parts[i]!.color ?? SILVER,
          fingerprint: fingerprint(toMesh(solid, ownerOf)),
          print: alone[i]!.print,
          extra: alone[i]!.extra,
          box: solid.boundingBox() as Box,
          remarks: remarks[i]!.sort((a, b) => a.step - b.step),
        })),
        pieces,
        result: worst(pieces.flatMap((piece) => piece.checks.map((check) => check.result))),
        notes: [...new Set(builder.notes)],
      };
    } finally {
      builder.dispose();
    }
  }

  /** Reads a model file made elsewhere. */
  open(file: string, bytes: Uint8Array): Opened { return openFile(this.wasm, file, bytes); }

  /** What a part's code does, one change at a time, for people who watch while Claude is still writing it. */
  watch(look: Look): Watched { return watchPart(this.wasm, this.quickjs, look); }

  /**
   * Turns a solid to its best side, fills in under edges that would curve up from the bed, and adds supports
   * and a rim if it can't be printed without them. `posed` is the turned solid before the filling.
   */
  private getReady(builder: Builder, solid: Manifold): { pose: Pose; posed: Manifold; ready: Manifold; help: Help; extra: Extra | null; place: Place } {
    const pose = choosePose(solid), posed = onBed(builder, solid, pose), ready = flatFoot(builder, posed);
    const alone = steady(footing(builder, ready, null)) === "pass", help = propUp(builder, ready, alone);
    if (!alone && steady(footing(builder, ready, help.supports)) !== "fail") help.rim = rimAround(builder, ready, help.supports);
    const added = [help.supports, help.rim].filter((shape) => shape !== null);
    const { min, max } = builder.keep(solid.rotate(pose.turn)).boundingBox(), place: Place = (point) => toModel(point, pose, min, max);
    for (const hang of help.hangs) hang.middle = place(hang.middle);
    if (!added.length) return { pose, posed, ready, help, extra: null, place };
    const all = builder.keep(this.wasm.Manifold.union(added));
    const back = builder.keep(builder.keep(all.translate((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2])).rotate(pose.turn.map((v) => -v) as [number, number, number]));
    return { pose, posed, ready, help, place, extra: { print: toMesh(all, new Map()), shown: toMesh(back, new Map()), volume: all.volume() } };
  }

  /** A step that no longer fits is left out with a remark, so one bad step never costs people their model. */
  private withSteps(builder: Builder, part: Part, start: Manifold, remarks: Remark[], wanted: (step: Step) => boolean, others: Map<string, Manifold>): Manifold {
    let solid = start;
    (part.steps ?? []).forEach((step, i) => {
      if (step.off || !wanted(step)) return;
      const notes = builder.notes.length;
      try {
        const next = applyStep(builder, solid, step, others);
        if (next.isEmpty()) throw new ModelError("It would remove the whole part.");
        if (next.numTri() > MAX_TRIANGLES) throw new ModelError("It would make the part too detailed.");
        solid = next;
        for (const text of builder.notes.splice(notes)) remarks.push({ step: i, skipped: false, text });
      } catch (error) {
        if (!(error instanceof ModelError || error instanceof this.wasm.ManifoldError)) throw error;
        builder.notes.length = notes;
        remarks.push({ step: i, skipped: true, text: error instanceof ModelError ? error.message : "It can't be done on this shape." });
      }
    });
    return solid;
  }
}

const pieceOf = (part: Part) => part.piece || "main";

function worst(results: Result[]): Result {
  return results.includes("fail") ? "fail" : results.includes("warn") ? "warn" : "pass";
}

/** Moves a solid into printing position: turned to its best side, centred, lowest point at z = 0. */
function onBed(builder: Builder, solid: Manifold, pose: Pose): Manifold {
  const turned = builder.keep(solid.rotate(pose.turn));
  const { min, max } = turned.boundingBox();
  return builder.keep(turned.translate(-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]));
}

/** The other way around, for one place: from printing position back to where it is on the model. */
function toModel([x, y, z]: number[], { turn }: Pose, min: readonly number[], max: readonly number[]): number[] {
  const place = [x! + (min[0]! + max[0]!) / 2, y! + (min[1]! + max[1]!) / 2, z! + min[2]!], axis = turn.findIndex((degrees) => degrees !== 0);
  if (axis < 0) return place;
  const angle = (-turn[axis]! * Math.PI) / 180, i = (axis + 1) % 3, j = (axis + 2) % 3, [u, v] = [place[i]!, place[j]!];
  place[i] = u * Math.cos(angle) - v * Math.sin(angle); place[j] = u * Math.sin(angle) + v * Math.cos(angle);
  return place;
}

export function toMesh(solid: Manifold, ownerOf: Map<number, number>): Mesh {
  const mesh = solid.getMesh();
  const count = mesh.vertProperties.length / mesh.numProp;
  const positions = new Float32Array(count * 3);
  for (let v = 0; v < count; v++) for (let i = 0; i < 3; i++) positions[v * 3 + i] = mesh.vertProperties[v * mesh.numProp + i]!;
  const owner = new Uint16Array(mesh.triVerts.length / 3);
  mesh.runOriginalID.forEach((id, run) => owner.fill(ownerOf.get(id) ?? 0, mesh.runIndex[run]! / 3, mesh.runIndex[run + 1]! / 3));
  return { positions, triangles: new Uint32Array(mesh.triVerts), owner };
}

export function join(meshes: Mesh[]): Mesh {
  const total = (pick: (m: Mesh) => ArrayLike<number>) => meshes.reduce((sum, m) => sum + pick(m).length, 0);
  const out: Mesh = { positions: new Float32Array(total((m) => m.positions)), triangles: new Uint32Array(total((m) => m.triangles)), owner: new Uint16Array(total((m) => m.owner)) };
  let p = 0, t = 0, o = 0;
  for (const mesh of meshes) {
    out.positions.set(mesh.positions, p);
    out.triangles.set(mesh.triangles.map((v) => v + p / 3), t);
    out.owner.set(mesh.owner, o);
    p += mesh.positions.length; t += mesh.triangles.length; o += mesh.owner.length;
  }
  return out;
}

/** A short hash of a part's exact shape and place. Equal fingerprints mean the part didn't change. */
function fingerprint(mesh: Mesh): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  const mix = (v: number) => { a = Math.imul(a ^ v, 2654435761); b = Math.imul(b ^ v, 1597334677); a ^= a >>> 15; b ^= b >>> 13; };
  mesh.positions.forEach((v) => mix(Math.round(v * 1e4)));
  mesh.triangles.forEach(mix);
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}
