import { strFromU8, unzipSync, unzlibSync, zlibSync } from "fflate";
import type { Manifold, ManifoldToplevel } from "manifold-3d";
import { fromBase64, toBase64 } from "./files.ts";
import { ModelError } from "./sandbox.ts";

/** Opening model files made elsewhere. What's in them comes from strangers, so nothing in them is trusted. */

/** The surface of one object in a file. */
export interface Shape { positions: Float32Array; triangles: Uint32Array }
/** Shapes that came out of files, by the ID that opened("…") uses in a part's code. */
export type Files = ReadonlyMap<string, Shape>;
export interface Opened { objects: { name: string; shape: Shape }[]; notes: string[] }

/** The biggest file, in bytes. */
export const MOST_BYTES = 30_000_000;
const MOST_UNPACKED = 300_000_000;
const MOST_READ = 1_500_000;
/** Leaves room to change it, because a finished piece can have 150,000 triangles. */
const MOST_KEPT = 90_000;
/** As many as a model can have parts. */
const MOST_OBJECTS = 24;
const MOST_MM = 1000;
const ONLY = "Only STL and 3MF files can be opened. Most 3D programs can save or export as one of those.";

/** The IDs of the opened files that some code uses. */
export const opensFiles = (code: string): string[] => [...code.matchAll(/\bopened\(\s*["'`]([a-z0-9]{1,20})["'`]\s*\)/g)].map((found) => found[1]!);

/** "phone_stand-v2.stl" becomes "phone stand v2". */
export const plainName = (file: string): string => (file.split(/[\\/]/).at(-1)!.replace(/\.(stl|3mf)$/i, "").replace(/[_\s-]+/g, " ").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 60).trim() || "Opened model");

/** Reads a file into closed solids in mm, standing in the middle of the bed. Throws ModelError when that can't be done. */
export function openFile(wasm: ManifoldToplevel, file: string, bytes: Uint8Array): Opened {
  if (bytes.length > MOST_BYTES) throw new ModelError(`This file is too big. The most is ${MOST_BYTES / 1e6} MB. Save it with less detail first.`);
  const zipped = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!zipped && !/\.stl$/i.test(file)) throw new ModelError(ONLY);
  const read = zipped ? read3mf(bytes) : [{ name: "", bodies: [readStl(bytes)] }], notes: string[] = [], live = new Set<Manifold>();
  const keep = (solid: Manifold) => { live.add(solid); return solid; };
  try {
    let found = read.map(({ name, bodies }) => ({ name, solid: fused(wasm, keep, bodies.map((body) => solidOf(wasm, keep, body))) }));
    // An STL doesn't say which things in it are separate. Things that don't touch are printed as pieces of their own.
    if (!zipped) { const loose = keepAll(keep, found[0]!.solid.decompose()); if (loose.length > 1 && loose.length <= MOST_OBJECTS && loose.every((one) => one.volume() > 0)) found = loose.map((solid) => ({ name: "", solid })); }
    if (found.length > MOST_OBJECTS) throw new ModelError(`There are ${found.length} separate objects in this file. The most is ${MOST_OBJECTS}. Save fewer of them in one file.`);

    const boxes = found.map(({ solid }) => solid.boundingBox()), min = [0, 1, 2].map((i) => Math.min(...boxes.map((box) => box.min[i]!))), max = [0, 1, 2].map((i) => Math.max(...boxes.map((box) => box.max[i]!)));
    const size = max.map((v, i) => v - min[i]!), most = Math.max(...size);
    if (most > MOST_MM) throw new ModelError(`The model in this file is ${Math.round(most)} mm long. The most is ${MOST_MM} mm. Make it smaller in the program it came from, then open it again.`);
    if (!zipped) notes.push(most < 5 ? "An STL has no units, so this was read as mm. It's tiny, so it was probably made in inches or meters. Ask the person how big it should be, and use a resize step." : "An STL has no units, so this was read as mm. If that's the wrong size, use a resize step.");

    const before = found.reduce((sum, { solid }) => sum + solid.numTri(), 0);
    let simple = found;
    for (let off = 0.005; simple.reduce((sum, { solid }) => sum + solid.numTri(), 0) > MOST_KEPT; off *= 2) {
      if (off > Math.max(0.1, most / 300)) throw new ModelError(`The model in this file is too detailed: it has ${before} triangles. Save it with less detail first.`);
      simple = found.map(({ name, solid }) => ({ name, solid: keep(solid.simplify(off)) }));
    }
    if (simple !== found) notes.push(`The file had ${before} triangles, so its finest details were smoothed a little.`);

    const names = new Set<string>(), plain = plainName(file).slice(0, 34).trim();
    return { notes, objects: simple.map(({ name, solid }) => {
      const wanted = (name.replace(/[\u0000-\u001f]/g, "").replace(/\.(stl|3mf|step|stp|obj)$/i, "").trim() || plain).slice(0, 36).trim();
      let own = wanted;
      for (let i = 2; names.has(own); i++) own = `${wanted} ${i}`;
      names.add(own);
      const { vertProperties, triVerts } = keep(solid.translate(-(min[0]! + max[0]!) / 2, -(min[1]! + max[1]!) / 2, -min[2]!)).getMesh();
      return { name: own, shape: { positions: vertProperties.slice(), triangles: triVerts.slice() } };
    }) };
  } finally {
    for (const solid of live) solid.delete();
  }
}

const keepAll = (keep: (solid: Manifold) => Manifold, solids: Manifold[]) => solids.map(keep);

/** Makes a solid of a surface. Files often have tiny gaps between triangles that should touch, so those are closed. */
export function solidOf(wasm: ManifoldToplevel, keep: (solid: Manifold) => Manifold, { positions, triangles }: Shape): Manifold {
  const make = (close: boolean) => {
    const mesh = new wasm.Mesh({ numProp: 3, vertProperties: positions, triVerts: triangles });
    return keep(new wasm.Manifold(close ? mesh.merge() : mesh));
  };
  let solid: Manifold;
  try {
    solid = make(false);
  } catch {
    try {
      solid = make(true);
    } catch (error) {
      if (!(error instanceof wasm.ManifoldError)) throw error;
      throw new ModelError("The model in this file has holes or loose faces in its surface, so it isn't a solid that can be changed or printed. Repair it first, for example with the repair button in a slicer, and open it again.");
    }
  }
  if (solid.isEmpty() || Math.abs(solid.volume()) < 1e-9) throw new ModelError("There's no solid shape in this file.");
  // Some programs write every triangle inside out.
  return solid.volume() > 0 ? solid : solidOf(wasm, keep, { positions, triangles: flipped(triangles) });
}

/** Shells that overlap become one solid. Closed-in hollows, which are shells turned inside out, stay as they are. */
function fused({ Manifold }: ManifoldToplevel, keep: (solid: Manifold) => Manifold, bodies: Manifold[]): Manifold {
  const shells = bodies.flatMap((body) => { const parts = keepAll(keep, body.decompose()); return parts.length > 1 && parts.every((part) => part.volume() > 0) ? parts : [body]; });
  return shells.length === 1 ? shells[0]! : keep(Manifold.union(shells));
}

function flipped(triangles: Uint32Array): Uint32Array {
  const out = triangles.slice();
  for (let i = 0; i < out.length; i += 3) { out[i] = triangles[i + 1]!; out[i + 1] = triangles[i]!; }
  return out;
}

/** Joins corners that are in exactly the same place. An STL repeats each of them about six times. */
function welded(corners: Float32Array): Shape {
  const count = corners.length / 3, bits = new Uint32Array(corners.buffer, corners.byteOffset, corners.length), slots = 1 << Math.ceil(Math.log2(Math.max(16, count * 2)));
  const table = new Int32Array(slots).fill(-1), positions = new Float32Array(corners.length), at = new Uint32Array(count);
  const kept = new Uint32Array(positions.buffer);
  let used = 0;
  for (let i = 0; i < count; i++) {
    const [a, b, c] = [bits[i * 3]!, bits[i * 3 + 1]!, bits[i * 3 + 2]!];
    let slot = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35);
    slot = (slot ^ (slot >>> 15)) & (slots - 1);
    for (;; slot = (slot + 1) & (slots - 1)) {
      const found = table[slot]!;
      if (found < 0) { table[slot] = at[i] = used; kept.set([a, b, c], used++ * 3); break; }
      if (kept[found * 3] === a && kept[found * 3 + 1] === b && kept[found * 3 + 2] === c) { at[i] = found; break; }
    }
  }
  const triangles = new Uint32Array(count);
  let end = 0;
  // Triangles without any width would only get in the way.
  for (let i = 0; i + 2 < count; i += 3) if (at[i] !== at[i + 1] && at[i + 1] !== at[i + 2] && at[i] !== at[i + 2]) { triangles.set([at[i]!, at[i + 1]!, at[i + 2]!], end); end += 3; }
  return { positions: positions.slice(0, used * 3), triangles: triangles.slice(0, end) };
}

/** Every number has to be a real one. Adding 0 turns -0 into 0, so both count as the same place. */
function real(value: number): number {
  if (!Number.isFinite(value)) throw new ModelError("This file is damaged: some of its numbers can't be read.");
  return value + 0;
}
const tooMany = () => new ModelError(`The model in this file is too detailed. The most is ${MOST_READ} triangles. Save it with less detail first.`);

function readStl(bytes: Uint8Array): Shape {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), count = bytes.length >= 84 ? view.getUint32(80, true) : 0, needs = 84 + count * 50;
  const saysSolid = strFromU8(bytes.subarray(0, 5), true).toLowerCase() === "solid";
  // Some binary files start with the word "solid" too, so the length decides.
  if (count && (needs === bytes.length || (needs < bytes.length && !saysSolid))) {
    if (count > MOST_READ) throw tooMany();
    const corners = new Float32Array(count * 9);
    for (let t = 0; t < count; t++) for (let i = 0; i < 9; i++) corners[t * 9 + i] = real(view.getFloat32(84 + t * 50 + 12 + i * 4, true));
    return welded(corners);
  }
  if (!saysSolid) throw new ModelError("This STL file is damaged or not complete.");
  const numbers: number[] = [];
  for (const [, x, y, z] of strFromU8(bytes).matchAll(/\bvertex\s+(\S+)\s+(\S+)\s+(\S+)/gi)) {
    numbers.push(real(Number(x)), real(Number(y)), real(Number(z)));
    if (numbers.length > MOST_READ * 9) throw tooMany();
  }
  if (!numbers.length || numbers.length % 9) throw new ModelError("This STL file is damaged or not complete.");
  return welded(Float32Array.from(numbers));
}

const UNITS: Record<string, number> = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
/** Twelve numbers, as a 3MF writes them: where x, y and z go, and then the move. */
type Place = number[];
interface Made { name: string; type: string; points: Float32Array; triangles: Uint32Array; uses: { id: string; file: string; place: Place | null }[] }

/** One attribute of a tag. They can come in any order, some with a prefix such as p:path. */
const readers = new Map<string, RegExp>();
function attribute(tag: string, name: string): string | undefined {
  let reader = readers.get(name);
  if (!reader) readers.set(name, (reader = new RegExp(`\\s(?:\\w+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)));
  const found = reader.exec(tag);
  return found ? (found[1] ?? found[2]) : undefined;
}
const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const unescaped = (text: string) => text.replace(/&(lt|gt|amp|quot|apos);/g, (_, name: string) => ENTITIES[name]!);
const pathOf = (path: string) => path.replace(/^\/+/, "").toLowerCase();

function read3mf(bytes: Uint8Array): { name: string; bodies: Shape[] }[] {
  let unpacked: Record<string, Uint8Array>, total = 0;
  try {
    unpacked = unzipSync(bytes, { filter: ({ name, originalSize }) => {
      if (!/\.(model|rels)$/i.test(name)) return false;
      if ((total += originalSize) > MOST_UNPACKED) throw tooMany();
      return true;
    } });
  } catch (error) {
    if (error instanceof ModelError) throw error;
    throw new ModelError("This 3MF file is damaged, so it can't be opened.");
  }
  const files = new Map(Object.entries(unpacked).map(([path, data]) => [pathOf(path), data]));
  const rels = files.get("_rels/.rels"), start = rels && [...strFromU8(rels).matchAll(/<Relationship\s[^>]*>/g)].map(([tag]) => tag).find((tag) => /3dmodel$/i.test(attribute(tag, "Type") ?? ""));
  const main = pathOf((start && attribute(start, "Target")) ?? "3D/3dmodel.model");
  if (!files.has(main)) throw new ModelError(ONLY);

  const read = new Map<string, { scale: number; objects: Map<string, Made>; text: string }>();
  const modelAt = (path: string) => {
    let model = read.get(path);
    if (!model) {
      const data = files.get(path);
      if (!data) throw new ModelError("This 3MF file is not complete: a part of it is missing.");
      const text = strFromU8(data), head = /<(?:\w+:)?model\s[^>]*>/.exec(text)?.[0] ?? "";
      read.set(path, (model = { scale: UNITS[attribute(head, "unit") ?? "millimeter"] ?? 1, objects: objectsIn(text), text }));
    }
    return model;
  };

  let triangles = 0, steps = 0;
  /** Puts one object, and everything it's made of, where it belongs. */
  const gather = (path: string, id: string, places: Place[], depth: number): Shape[] => {
    const object = modelAt(path).objects.get(id);
    if (!object || depth > 20 || ++steps > 5000) throw new ModelError("This 3MF file is damaged: its objects can't be put together.");
    // Things such as a slicer's own supports aren't part of the model.
    if (!["model", "solidsupport"].includes(object.type)) return [];
    const bodies = object.uses.flatMap((use) => gather(use.file ? pathOf(use.file) : path, use.id, use.place ? [use.place, ...places] : places, depth + 1));
    if (object.triangles.length) {
      if ((triangles += object.triangles.length / 3) > MOST_READ) throw tooMany();
      bodies.push(placed(object, places));
    }
    return bodies;
  };
  const { text, scale } = modelAt(main), build = /<(?:\w+:)?build[\s>][\s\S]*?<\/(?:\w+:)?build>/.exec(text)?.[0] ?? "";
  const made = [...build.matchAll(/<(?:\w+:)?item\s[^>]*>/g)].filter(([tag]) => attribute(tag, "printable") !== "0").slice(0, 1000).flatMap(([tag]) => {
    const id = attribute(tag, "objectid") ?? "", path = attribute(tag, "path"), file = path ? pathOf(path) : main, place = placeOf(attribute(tag, "transform"));
    const bodies = gather(file, id, [...(place ? [place] : []), [scale, 0, 0, 0, scale, 0, 0, 0, scale, 0, 0, 0]], 0);
    return bodies.length ? [{ name: modelAt(file).objects.get(id)!.name, bodies }] : [];
  });
  if (!made.length) throw new ModelError("There's no model in this 3MF file.");
  return made;
}

function objectsIn(text: string): Map<string, Made> {
  const found = new Map<string, Made>();
  for (const [, head, body] of text.matchAll(/<((?:\w+:)?object\s[^>]*)>([\s\S]*?)<\/(?:\w+:)?object>/g)) {
    const points: number[] = [], triangles: number[] = [], tag = ` ${head}`;
    for (const [vertex] of body!.matchAll(/<(?:\w+:)?vertex\s[^>]*>/g)) for (const axis of ["x", "y", "z"]) points.push(real(Number(attribute(vertex, axis) ?? NaN)));
    const count = points.length / 3;
    for (const [triangle] of body!.matchAll(/<(?:\w+:)?triangle\s[^>]*>/g)) {
      for (const corner of ["v1", "v2", "v3"]) {
        const v = Number(attribute(triangle, corner) ?? NaN);
        if (!Number.isInteger(v) || v < 0 || v >= count) throw new ModelError("This 3MF file is damaged: a triangle has no corners.");
        triangles.push(v);
      }
      if (triangles.length > MOST_READ * 3) throw tooMany();
    }
    const uses = [...body!.matchAll(/<(?:\w+:)?component\s[^>]*>/g)].map(([use]) => ({ id: attribute(use, "objectid") ?? "", file: attribute(use, "path") ?? "", place: placeOf(attribute(use, "transform")) }));
    found.set(attribute(tag, "id") ?? "", { name: unescaped(attribute(tag, "name") ?? ""), type: attribute(tag, "type") ?? "model", points: Float32Array.from(points), triangles: Uint32Array.from(triangles), uses });
  }
  return found;
}

function placeOf(text: string | undefined): Place | null {
  if (!text?.trim()) return null;
  const numbers = text.trim().split(/\s+/).map((number) => real(Number(number)));
  if (numbers.length !== 12) throw new ModelError("This 3MF file is damaged: an object has no proper place.");
  return numbers;
}

function placed({ points, triangles }: Made, places: Place[]): Shape {
  const moved = new Float32Array(points.length);
  for (let v = 0; v < points.length; v += 3) {
    let [x, y, z] = [points[v]!, points[v + 1]!, points[v + 2]!];
    for (const m of places) [x, y, z] = [x * m[0]! + y * m[3]! + z * m[6]! + m[9]!, x * m[1]! + y * m[4]! + z * m[7]! + m[10]!, x * m[2]! + y * m[5]! + z * m[8]! + m[11]!];
    moved[v] = real(x); moved[v + 1] = real(y); moved[v + 2] = real(z);
  }
  // A place can mirror the object, which turns its triangles inside out.
  const mirrored = places.reduce((sign, [a, b, c, d, e, f, g, h, i]) => sign * Math.sign(a! * (e! * i! - f! * h!) - b! * (d! * i! - f! * g!) + c! * (d! * h! - e! * g!)), 1) < 0;
  const all = new Float32Array(triangles.length * 3);
  (mirrored ? flipped(triangles) : triangles).forEach((v, i) => { all[i * 3] = moved[v * 3]!; all[i * 3 + 1] = moved[v * 3 + 1]!; all[i * 3 + 2] = moved[v * 3 + 2]!; });
  return welded(all);
}

/** Packs a shape to keep it, without rounding anything: a small header, then corners and triangles. */
export function packShape({ positions, triangles }: Shape): string {
  const raw = new Uint8Array(8 + positions.byteLength + triangles.byteLength), head = new DataView(raw.buffer);
  head.setUint32(0, positions.length, true);
  head.setUint32(4, triangles.length, true);
  raw.set(new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength), 8);
  raw.set(new Uint8Array(triangles.buffer, triangles.byteOffset, triangles.byteLength), 8 + positions.byteLength);
  return toBase64(zlibSync(raw, { level: 6 }));
}

export function unpackShape(text: string): Shape {
  const raw = unzlibSync(fromBase64(text)), head = new DataView(raw.buffer, raw.byteOffset, 8), corners = head.getUint32(0, true), count = head.getUint32(4, true);
  const middle = 8 + corners * 4;
  return { positions: new Float32Array(raw.slice(8, middle).buffer), triangles: new Uint32Array(raw.slice(middle, middle + count * 4).buffer) };
}
