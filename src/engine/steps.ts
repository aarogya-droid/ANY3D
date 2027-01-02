import { add, cross, distance, dot, length, middle, sub, unit, type Box, type Vec2, type Vec3 } from "./vec.ts";

/**
 * Steps are the changes people make by hand. Each part keeps its own list, and the engine applies
 * them in order after the part's code. This file only describes them, so the 3D view can use it too.
 */

/**
 * A place on a part. `at` says how far along the part's box it is, from 0 to 1 on each axis, so a
 * hole near the end of an arm stays near the end when the arm gets longer. `n` points out of the face.
 */
export interface Spot { at: Vec3; n: Vec3 }
export type Axis = "x" | "y" | "z";
export type Outline =
  | { type: "rectangle"; w: number; h: number; round?: number }
  | { type: "circle"; d: number }
  | { type: "slot"; w: number; h: number }
  | { type: "polygon"; d: number; sides: number }
  | { type: "text"; text: string; h: number }
  | { type: "drawn"; points: Vec2[]; smooth?: boolean };

/** What a path looks like when it's cut through: round, or a flat strip that is `w` wide and `h` thick. */
export type Profile = { type: "circle"; d: number } | { type: "rectangle"; w: number; h: number };

export type Action =
  /** Pulls a flat shape out of a face (by > 0) or cuts it in (by < 0). `through` cuts all the way. */
  | { kind: "pull"; on: Spot; shape: Outline; by: number; through?: boolean; turn?: number; end?: number }
  | { kind: "hole"; on: Spot; across: number; deep: number; head: number; through?: boolean }
  | { kind: "round" | "bevel"; edges: Vec3[]; size: number }
  | { kind: "hollow"; on: Spot; wall: number }
  /**
   * Cuts a honeycomb through the wall behind a face, to save plastic. `size` is how wide the holes are, `wall`
   * what stays between them, and `rim` what stays along edges, around other holes and around whatever stands there.
   */
  | { kind: "lighten"; on: Spot; size: number; wall: number; rim: number }
  /**
   * A half outline spun all the way around a line that stands straight out of the face, like clay on
   * a wheel. Each point is [how far from that line, how far out of the face], or into it for a cut.
   */
  | { kind: "spin"; on: Spot; points: Vec2[]; smooth?: boolean; cut?: boolean }
  /**
   * One shape pulled along a path from spot to spot. `rise` is how far it stands off the face on the
   * way, or how deep a cut dives, and 0 follows the face. `open` leaves its far end in the air.
   */
  | { kind: "path"; spots: Spot[]; shape: Profile; rise: number; bend: number; open?: boolean; cut?: boolean }
  | { kind: "move" | "turn"; x: number; y: number; z: number }
  /** In percent, or in mm for an exact size that stays the same when a slider changes the part. */
  | { kind: "resize"; x: number; y: number; z: number; mm?: boolean }
  | { kind: "row"; axis: Axis; copies: number; every: number }
  | { kind: "ring"; axis: Axis; copies: number; angle: number; around: Vec3 }
  | { kind: "mirror"; axis: Axis; at: number; keep: boolean }
  | { kind: "cutaway"; part: string; gap: number }
  | { kind: "slice"; axis: Axis; at: number; side: 1 | -1 };
export type Step = Action & { off?: boolean };
export type Kind = Step["kind"];

/** A 4 by 4 matrix, one column after the other, as both Manifold and three.js want it. */
export type Matrix = [number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number];

const say = (v: number) => String(Math.round(v * 100) / 100);
const SHAPES: Record<Outline["type"], string> = { rectangle: "Rectangle", circle: "Circle", slot: "Slot", polygon: "Polygon", text: "Text", drawn: "Drawing" };

/** A few words for the list of steps and the history. */
export function stepName(step: Step): string {
  switch (step.kind) {
    case "pull": {
      const name = step.shape.type === "text" ? `“${step.shape.text}”` : SHAPES[step.shape.type];
      return step.by > 0 ? `${name}, out ${say(step.by)} mm` : step.through ? `${name}, cut through` : `${name}, in ${say(-step.by)} mm`;
    }
    case "hole": return `Hole ${say(step.across)} mm`;
    case "round": return `Round ${say(step.size)} mm`;
    case "bevel": return `Bevel ${say(step.size)} mm`;
    case "hollow": return `Hollow, ${say(step.wall)} mm walls`;
    case "lighten": return `Lighten, ${say(step.size)} mm holes`;
    case "move": return "Move";
    case "turn": return "Turn";
    case "resize": return step.mm ? `Resize to ${[step.x, step.y, step.z].map(say).join(" × ")} mm` : "Resize";
    case "spin": return step.cut ? "Spun shape, cut in" : "Spun shape";
    case "path": {
      const wide = say(step.shape.type === "circle" ? step.shape.d : step.shape.w);
      return step.cut ? `Path, cut ${wide} mm wide` : `Path, ${wide} mm wide`;
    }
    case "row": return `${step.copies} in a row`;
    case "ring": return `${step.copies} in a circle`;
    case "mirror": return step.keep ? "Mirror" : "Flip";
    case "cutaway": return `Cut away ${step.part}`;
    case "slice": return "Split";
  }
}

export const spotIn = (box: Box, [x, y, z]: Vec3): Vec3 =>
  [x, y, z].map((v, i) => { const size = box.max[i]! - box.min[i]!; return size > 1e-6 ? Math.round(((v - box.min[i]!) / size) * 1e5) / 1e5 : 0.5; }) as Vec3;
export const placeOf = (box: Box, at: Vec3): Vec3 => at.map((v, i) => box.min[i]! + v * (box.max[i]! - box.min[i]!)) as Vec3;

/** Which way is right and up on a face, seen from outside with the model standing up. */
export function frame(n: Vec3): { x: Vec3; y: Vec3; z: Vec3 } {
  const z = unit(n), x: Vec3 = Math.abs(z[2]) > 0.99 ? [Math.sign(z[2]), 0, 0] : unit(cross([0, 0, 1], z));
  return { x, y: cross(z, x), z };
}

export function onFace(n: Vec3, origin: Vec3): Matrix {
  const { x, y, z } = frame(n);
  return [...x, 0, ...y, 0, ...z, 0, ...origin, 1];
}

/** The outline of a flat shape, in mm around its own middle. Text isn't here because it needs the font. */
export function outlinePoints(shape: Exclude<Outline, { type: "text" }>): Vec2[] {
  const around = (r: number, count: number, start = 0) => Array.from({ length: count }, (_, i): Vec2 => { const a = start + (i / count) * 2 * Math.PI; return [r * Math.cos(a), r * Math.sin(a)]; });
  switch (shape.type) {
    case "circle": return around(shape.d / 2, 72);
    case "polygon": return around(shape.d / 2, shape.sides, shape.sides % 2 ? Math.PI / 2 : Math.PI / shape.sides + Math.PI / 2);
    case "rectangle": return corners(shape.w, shape.h, Math.min(shape.round ?? 0, shape.w / 2, shape.h / 2));
    case "slot": return corners(Math.max(shape.w, shape.h), shape.h, shape.h / 2);
    case "drawn": return shape.smooth ? curve(shape.points) : shape.points;
  }
}

function corners(w: number, h: number, r: number): Vec2[] {
  if (r < 0.05) return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
  const out: Vec2[] = [];
  for (const [cx, cy, start] of [[w / 2 - r, r - h / 2, -90], [w / 2 - r, h / 2 - r, 0], [r - w / 2, h / 2 - r, 90], [r - w / 2, r - h / 2, 180]] as const) {
    for (let i = 0; i <= 12; i++) {
      const a = ((start + i * 7.5) * Math.PI) / 180, p: Vec2 = [cx + r * Math.cos(a), cy + r * Math.sin(a)], last = out.at(-1);
      if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 1e-4) out.push(p);
    }
  }
  if (Math.hypot(out[0]![0] - out.at(-1)![0], out[0]![1] - out.at(-1)![1]) < 1e-4) out.pop();
  return out;
}

/** A smooth closed curve through every point. */
function curve(points: Vec2[]): Vec2[] {
  const n = points.length, steps = Math.max(4, Math.min(12, Math.floor(480 / n)));
  return points.flatMap((p1, i) => {
    const p0 = points[(i + n - 1) % n]!, p2 = points[(i + 1) % n]!, p3 = points[(i + 2) % n]!;
    return Array.from({ length: steps }, (_, k): Vec2 => {
      const t = k / steps, mix = (a: number) => 0.5 * (2 * p1[a]! + (p2[a]! - p0[a]!) * t + (2 * p0[a]! - 5 * p1[a]! + 4 * p2[a]! - p3[a]!) * t * t + (3 * p1[a]! - p0[a]! - 3 * p2[a]! + p3[a]!) * t * t * t);
      return [mix(0), mix(1)];
    });
  });
}

/** The half outline of a spun shape, from the face to the far end. `foot` is how far it carries on past the face. */
export function spunOutline(points: Vec2[], smooth: boolean, foot: number): Vec2[] {
  const first = points[0]!, wide = Math.max(0.5, first[0]), line = smooth ? openCurve(points) : points, last = line.at(-1)!;
  const side = line.map(([r, h], i): Vec2 => [i ? Math.max(0, r) : wide, h]);
  return [[0, -foot], [wide, -foot], ...(first[1] > -foot + 1e-6 ? side : side.slice(1)), ...(last[0] > 1e-6 ? [[0, last[1]] as Vec2] : [])];
}

/** A smooth line through every point that starts at the first and stops at the last. */
function openCurve(points: Vec2[]): Vec2[] {
  if (points.length < 3) return points;
  const each = Math.max(4, Math.min(12, Math.floor(240 / points.length))), out: Vec2[] = [points[0]!];
  for (let i = 0; i + 1 < points.length; i++) {
    const p1 = points[i]!, p2 = points[i + 1]!, p0 = points[i - 1] ?? p1, p3 = points[i + 2] ?? p2;
    for (let k = 1; k <= each; k++) {
      const t = k / each, mix = (a: 0 | 1) => 0.5 * (2 * p1[a] + (p2[a] - p0[a]) * t + (2 * p0[a] - 5 * p1[a] + 4 * p2[a] - p3[a]) * t * t + (3 * p1[a] - p0[a] - 3 * p2[a] + p3[a]) * t * t * t);
      out.push([mix(0), mix(1)]);
    }
  }
  return out;
}

/** Replaces the corners of a path with arcs, in 2D or 3D. Radii shrink to fit short segments. */
export function roundPath(pts: readonly (readonly number[])[], r: number, dims: 2 | 3): number[][] {
  if (r <= 0 || pts.length < 3) return pts.map((q) => [...q]);
  const sub = (a: readonly number[], b: readonly number[]) => a.map((v, i) => v - b[i]!);
  const len = (a: readonly number[]) => Math.hypot(...a);
  const out: number[][] = [[...pts[0]!]];
  for (let i = 1; i < pts.length - 1; i++) {
    const c = pts[i]!, toA = sub(pts[i - 1]!, c), toB = sub(pts[i + 1]!, c), la = len(toA), lb = len(toB);
    const ua = toA.map((v) => v / la), ub = toB.map((v) => v / lb);
    const angle = Math.acos(Math.max(-1, Math.min(1, ua.reduce((s, v, k) => s + v * ub[k]!, 0))));
    if (!la || !lb || Math.PI - angle < 0.02 || angle < 0.02) { out.push([...c]); continue; }
    const back = Math.min(r / Math.tan(angle / 2), la / 2, lb / 2), radius = back * Math.tan(angle / 2);
    const mid = ua.map((v, k) => v + ub[k]!), lm = len(mid);
    const centre = c.map((v, k) => v + (mid[k]! / lm) * (radius / Math.sin(angle / 2)));
    const from = sub(c.map((v, k) => v + ua[k]! * back), centre), to = sub(c.map((v, k) => v + ub[k]! * back), centre);
    const sweep = Math.PI - angle, steps = Math.max(2, Math.ceil(sweep / 0.12));
    for (let s = 0; s <= steps; s++) {
      const t = (s / steps) * sweep, wa = Math.sin(sweep - t) / Math.sin(sweep), wb = Math.sin(t) / Math.sin(sweep);
      out.push(centre.map((v, k) => v + from[k]! * wa + to[k]! * wb));
    }
  }
  out.push([...pts.at(-1)!]);
  return out.map((q) => q.slice(0, dims));
}

/** A tapped place in mm, with the way out of the face there. */
export interface Stop { point: Vec3; n: Vec3 }
export type PathLook = Pick<Extract<Action, { kind: "path" }>, "shape" | "rise" | "bend" | "open" | "cut">;

/**
 * The outline of a path at every bend and end, in order, so neighbours can be joined up. Each one is
 * the last one slid along the path, which keeps the shape the same all the way without twisting.
 * `sink` is how far each end goes into the part. Gives a reason in plain words when it can't be done.
 */
export function pathRings(stops: Stop[], { shape, rise, bend, open, cut }: PathLook, sink: [number, number]): Vec3[][] | string {
  const first = stops[0]!, last = stops.at(-1)!, way = cut ? -1 : 1, up = rise > 0;
  const raw = up ? [add(first.point, first.n, -way * sink[0]), ...stops.map(({ point, n }) => add(point, n, way * rise)), ...(open ? [] : [add(last.point, last.n, -way * sink[1])])] : stops.map(({ point }) => point);
  const spots = raw.filter((spot, i) => !i || distance(spot, raw[i - 1]!) > 0.05);
  if (stops.length < 2 || distance(first.point, stops[1]!.point) < 1) return "Tap two places that are further apart.";
  const line = (roundPath(spots, bend, 3) as Vec3[]).filter((spot, i, all) => !i || distance(spot, all[i - 1]!) > 1e-4);

  const ways = line.slice(1).map((spot, i) => unit(sub(spot, line[i]!))), start = ways[0]!;
  const across = cross(first.n, sub(stops[1]!.point, first.point)), spare = Math.abs(start[2]) > 0.9 ? cross(start, [0, 1, 0]) : cross(start, [0, 0, 1]);
  const side = unit(sub(length(across) > 1e-3 ? across : spare, start.map((v) => v * dot(length(across) > 1e-3 ? across : spare, start)) as Vec3)), out = cross(start, side);
  let ring = profilePoints(shape, up, !!cut, dot(out, first.n) < 0).map(([a, b]) => add(add(line[0]!, side, a), out, b));
  const rings = [ring];
  for (const [i, along] of ways.entries()) {
    const next = ways[i + 1], cutAt = next ? unit(add(along, next)) : along, lean = dot(along, cutAt), middle = line[i + 1]!;
    if (lean < 0.3) return "The path turns back on itself too sharply. Move the points further apart.";
    ring = ring.map((spot) => add(spot, along, dot(sub(middle, spot), cutAt) / lean));
    rings.push(ring);
  }
  return rings;
}

/** A path's own outline: across the path, and away from the face. A strip on a face lies on it, or goes into it. */
function profilePoints(shape: Profile, raised: boolean, cut: boolean, flipped: boolean): Vec2[] {
  if (shape.type === "circle") { const count = Math.max(16, Math.min(48, 4 * Math.ceil(shape.d))); return Array.from({ length: count }, (_, i): Vec2 => { const a = (i / count) * 2 * Math.PI; return [(shape.d / 2) * Math.cos(a), (shape.d / 2) * Math.sin(a)]; }); }
  const { w, h } = shape, [low, high] = raised ? [-h / 2, h / 2] : cut ? [-h, 0.5] : [-0.5, h], [from, to] = flipped ? [-high, -low] : [low, high];
  return [[-w / 2, from], [w / 2, from], [w / 2, to], [-w / 2, to]];
}

/** True when a hand-drawn outline crosses itself, so it can't be made solid. */
export function crossesItself(points: Vec2[]): boolean {
  const n = points.length, side = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [a, b, c, d] = [points[i]!, points[(i + 1) % n]!, points[j]!, points[(j + 1) % n]!];
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    }
  }
  return false;
}

const AXES: Record<Axis, Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Where every copy of a part goes. The view shows these as see-through previews. */
export function placements(step: Extract<Step, { kind: "move" | "turn" | "resize" | "row" | "ring" | "mirror" }>, box: Box): Matrix[] {
  const shift = (v: Vec3): Matrix => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...v, 1];
  switch (step.kind) {
    case "move": return [shift([step.x, step.y, step.z])];
    case "resize": {
      // It grows from the middle of its underside, so it stays standing where it was.
      const c: Vec3 = [middle(box)[0], middle(box)[1], box.min[2]], s = [step.x, step.y, step.z].map((v, i) => v / (step.mm ? Math.max(1e-6, box.max[i]! - box.min[i]!) : 100)) as Vec3;
      return [[s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, c[0] * (1 - s[0]), c[1] * (1 - s[1]), c[2] * (1 - s[2]), 1]];
    }
    case "turn": return [spun([rad(step.x), rad(step.y), rad(step.z)], middle(box))];
    case "row": return Array.from({ length: step.copies }, (_, i) => shift(add([0, 0, 0], AXES[step.axis], i * step.every)));
    case "ring": {
      const whole = Math.abs(step.angle) >= 359.9;
      return Array.from({ length: step.copies }, (_, i) => {
        const a = rad((step.angle * i) / (whole ? step.copies : Math.max(1, step.copies - 1)));
        return spun(AXES[step.axis].map((v) => v * a) as Vec3, step.around);
      });
    }
    case "mirror": {
      const [x, y, z] = AXES[step.axis], flip: Matrix = [1 - 2 * x, 0, 0, 0, 0, 1 - 2 * y, 0, 0, 0, 0, 1 - 2 * z, 0, 2 * step.at * x, 2 * step.at * y, 2 * step.at * z, 1];
      return step.keep ? [shift([0, 0, 0]), flip] : [flip];
    }
  }
}

/** Turns around x, then y, then z, about a point. */
export function spun([a, b, c]: Vec3, about: Vec3): Matrix {
  const [sa, ca, sb, cb, sc, cc] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b), Math.sin(c), Math.cos(c)];
  const x: Vec3 = [cb * cc, cb * sc, -sb], y: Vec3 = [sa * sb * cc - ca * sc, sa * sb * sc + ca * cc, sa * cb], z: Vec3 = [ca * sb * cc + sa * sc, ca * sb * sc - sa * cc, ca * cb];
  const back = [0, 1, 2].map((i) => about[i]! - dot([x[i]!, y[i]!, z[i]!], about)) as Vec3;
  return [...x, 0, ...y, 0, ...z, 0, ...back, 1];
}
