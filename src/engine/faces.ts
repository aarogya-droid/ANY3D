import { Edges } from "./edges.ts";
import type { Mesh } from "./engine.ts";
import { frame, spotIn, type Spot } from "./steps.ts";
import { add, cross, dot, length, sub, type Box, type Vec3 } from "./vec.ts";

/** One flat side of a part, for when there's no code that tells where things are. */
export interface Face { on: Spot; area: number; box: Box; /** How much plastic is right behind it, in mm. */ thick: number; /** The widest first, with the middle of each. */ holes: { wide: number; at: Vec3 }[] }

/** The biggest flat faces of one part. `on` is a place that really lies on the face, and not over a hole in it. */
export function bigFaces(mesh: Mesh, part: number, box: Box, most: number): Face[] {
  const triangles = mesh.triangles.filter((_, i) => mesh.owner[Math.floor(i / 3)] === part), edges = new Edges({ positions: mesh.positions, triangles }), count = triangles.length / 3;
  const corners = (t: number) => [0, 1, 2].map((k) => edges.point(triangles[t * 3 + k]!)) as [Vec3, Vec3, Vec3];
  const sizes = Float64Array.from({ length: count }, (_, t) => { const [a, b, c] = corners(t); return length(cross(sub(b, a), sub(c, a))) / 2; });
  const total = sizes.reduce((sum, size) => sum + size, 0), seen = new Uint8Array(count), found: Face[] = [];
  // Big faces have big triangles, so start there. What's left after a while is too small to matter.
  for (const t of Uint32Array.from(sizes.keys()).sort((a, b) => sizes[b]! - sizes[a]!).subarray(0, 4000)) {
    if (seen[t]) continue;
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity], flat = edges.face(t);
    let area = 0;
    for (const one of flat) {
      seen[one] = 1;
      area += sizes[one]!;
      for (const point of corners(one)) for (const i of [0, 1, 2] as const) { min[i] = Math.min(min[i], point[i]); max[i] = Math.max(max[i], point[i]); }
    }
    if (area < Math.max(25, total * 0.005)) continue;
    const [a, b, c] = corners(t), point = [0, 1, 2].map((i) => (a[i]! + b[i]! + c[i]!) / 3) as Vec3, n = edges.normal(t);
    found.push({ on: { at: spotIn(box, point), n: n.map((v) => Math.round(v * 1e4) / 1e4 + 0) as Vec3 }, area, box: { min, max }, thick: behind(corners, count, point, n), holes: holesIn(edges, triangles, flat, n) });
  }
  return found.sort((a, b) => b.area - a.area).slice(0, most);
}

/** How far it is from a place on the surface, straight in, to where the part ends. */
function behind(corners: (t: number) => [Vec3, Vec3, Vec3], count: number, from: Vec3, n: Vec3): number {
  const start = add(from, n, -1e-3), way = n.map((v) => -v) as Vec3;
  let least = Infinity;
  for (let t = 0; t < count; t++) {
    const [a, b, c] = corners(t), u = sub(b, a), v = sub(c, a), p = cross(way, v), d = dot(u, p);
    // Only surfaces that face the other way are where it ends.
    if (d > -1e-12) continue;
    const s = sub(start, a), x = dot(s, p) / d;
    if (x < 0 || x > 1) continue;
    const q = cross(s, u), y = dot(way, q) / d;
    if (y < 0 || x + y > 1) continue;
    const away = dot(v, q) / d;
    if (away > 0 && away < least) least = away;
  }
  return least === Infinity ? 0 : least + 1e-3;
}

/** The holes and dents in a flat face. Where something stands on the face, its outline has a gap too, but there the surface turns up. */
function holesIn(edges: Edges, triangles: ArrayLike<number>, face: Set<number>, n: Vec3): Face["holes"] {
  const { x, y } = frame(n), ways = Array.from({ length: 12 }, (_, i) => add(add([0, 0, 0], x, Math.cos((i * Math.PI) / 12)), y, Math.sin((i * Math.PI) / 12))), axes: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  // A triangle's side without a neighbour in the face is on an outline. They all run the same way, so each one ends where the next begins.
  const sides = new Map<number, { to: number; down: number }[]>(), holes: Face["holes"] = [];
  for (const t of face) for (let k = 0; k < 3; k++) {
    const other = edges.across[t * 3 + k]!, a = triangles[t * 3 + k]!, b = triangles[t * 3 + ((k + 1) % 3)]!;
    if (other < 0 || face.has(other)) continue;
    // Which way the next surface faces, and not how deep it goes, because a rounded rim starts almost flat.
    sides.set(a, [...(sides.get(a) ?? []), { to: b, down: dot(edges.normal(other), cross(sub(edges.point(b), edges.point(a)), n)) }]);
  }
  for (const start of sides.keys()) {
    const ring: Vec3[] = [];
    let down = 0, area = 0;
    for (let v = start, side = sides.get(v)?.pop(); side; v = side.to, side = sides.get(v)?.pop()) { ring.push(edges.point(v)); down += side.down; }
    ring.forEach((point, i) => { area += dot(cross(ring.at(i - 1)!, point), n); });
    // The outside runs around to the left, and a hole to the right.
    if (area >= 0 || down <= 0) continue;
    const ends = (way: Vec3) => { let least = Infinity, most = -Infinity; for (const point of ring) { const along = dot(point, way); least = Math.min(least, along); most = Math.max(most, along); } return { middle: (least + most) / 2, size: most - least }; };
    const wide = Math.min(...ways.map((way) => ends(way).size));
    if (wide > 0.5) holes.push({ wide, at: axes.map((axis) => ends(axis).middle) as Vec3 });
  }
  return holes.sort((a, b) => b.wide - a.wide);
}
