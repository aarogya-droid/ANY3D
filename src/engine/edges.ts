import { add, cross, distance, dot, length, sub, unit, type Vec3 } from "./vec.ts";

/** Below this, two triangles meet at a real edge. 0.82 is the cosine of about 35 degrees. */
export const SHARP = 0.82;

export interface Surface { positions: ArrayLike<number>; triangles: ArrayLike<number>; owner?: ArrayLike<number> }
/** One stretch between two corners. `sides` point away from the edge, along each of its two faces. */
export interface Stretch { a: number; b: number; faces: [number, number]; sides: [Vec3, Vec3]; convex: boolean }
/** A whole edge, as a person sees it: straight, or a curve made of many short stretches. */
export interface Edge { points: Vec3[]; sides: [Vec3, Vec3][]; closed: boolean; convex: boolean; stretches: number[] }

/**
 * Finds the edges people can see on a shape. The view uses it to light up the edge someone taps and
 * the engine uses it to find that same edge again, so both always agree on what "this edge" is.
 */
export class Edges {
  readonly stretches: Stretch[] = [];
  private readonly at = new Map<number, number[]>();
  private readonly normals: Vec3[] = [];
  /** Which triangle lies on the other side of each corner's outgoing side. */
  private readonly across: Int32Array;
  private readonly surface: Surface;

  constructor(surface: Surface) {
    this.surface = surface;
    const { triangles, owner } = surface, corners = triangles.length, count = surface.positions.length / 3;
    this.across = new Int32Array(corners).fill(-1);
    for (let t = 0; t < corners; t += 3) {
      const [a, b, c] = [this.point(triangles[t]!), this.point(triangles[t + 1]!), this.point(triangles[t + 2]!)];
      this.normals.push(unit(cross(sub(b, a), sub(c, a))));
    }
    const seen = new Map<number, number>();
    for (let i = 0; i < corners; i++) {
      const t = Math.floor(i / 3), next = t * 3 + ((i + 1) % 3), a = triangles[i]!, b = triangles[next]!;
      const key = Math.min(a, b) * count + Math.max(a, b), other = seen.get(key);
      if (other === undefined) { seen.set(key, i); continue; }
      const u = Math.floor(other / 3);
      this.across[i] = u;
      this.across[other] = t;
      if (dot(this.normals[t]!, this.normals[u]!) > SHARP || (owner && owner[t] !== owner[u])) continue;
      const along = unit(sub(this.point(b), this.point(a)));
      // Each face lies to the left of its own direction of travel, and the second face travels backwards.
      const sides: [Vec3, Vec3] = [cross(this.normals[t]!, along), cross(along, this.normals[u]!)];
      const index = this.stretches.push({ a, b, faces: [t, u], sides, convex: dot(this.normals[t]!, sides[1]) < 0 }) - 1;
      for (const v of [a, b]) this.at.set(v, [...(this.at.get(v) ?? []), index]);
    }
  }

  point(v: number): Vec3 {
    const { positions } = this.surface;
    return [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];
  }

  normal(triangle: number): Vec3 { return this.normals[triangle]!; }

  /** The stretch closest to a point, or -1 when none is within reach. */
  nearest(spot: Vec3, reach: number, counts: (stretch: Stretch) => boolean = () => true): number {
    let best = -1, least = reach;
    this.stretches.forEach((stretch, i) => {
      if (!counts(stretch)) return;
      const { a, b } = stretch, p = this.point(a), way = sub(this.point(b), p), long = dot(way, way) || 1;
      const t = Math.max(0, Math.min(1, dot(sub(spot, p), way) / long)), away = distance(spot, add(p, way, t));
      if (away < least) { least = away; best = i; }
    });
    return best;
  }

  /** Follows an edge both ways for as long as it carries on smoothly. */
  follow(start: number): Edge {
    const first = this.stretches[start]!, used = new Set([start]);
    const walk = (from: Stretch, forward: boolean) => {
      const path: { index: number; flipped: boolean }[] = [];
      let v = forward ? from.b : from.a, way = this.along(from, !forward), now = from;
      for (;;) {
        let next = -1, straightest = SHARP;
        for (const i of this.at.get(v) ?? []) {
          const other = this.stretches[i]!;
          if (used.has(i) || other.convex !== first.convex) continue;
          const turn = dot(way, this.along(other, other.a !== v));
          if (turn > straightest) { straightest = turn; next = i; }
        }
        if (next < 0) return path;
        used.add(next);
        now = this.stretches[next]!;
        const flipped = now.a !== v;
        path.push({ index: next, flipped });
        way = this.along(now, flipped);
        v = flipped ? now.a : now.b;
      }
    };
    const after = walk(first, true), before = walk(first, false);
    // Walking backwards meets every stretch from its far end, so turn those around.
    const path = [...before.reverse().map(({ index, flipped }) => ({ index, flipped: !flipped })), { index: start, flipped: false }, ...after];
    const from = (step: { index: number; flipped: boolean }) => { const s = this.stretches[step.index]!; return step.flipped ? s.b : s.a; };
    const to = (step: { index: number; flipped: boolean }) => { const s = this.stretches[step.index]!; return step.flipped ? s.a : s.b; };
    const closed = path.length > 2 && from(path[0]!) === to(path.at(-1)!);
    // Turning a stretch around also swaps which face is on which side.
    const sidesOf = (step: { index: number; flipped: boolean }): [Vec3, Vec3] => { const [l, r] = this.stretches[step.index]!.sides; return step.flipped ? [r, l] : [l, r]; };
    const points = path.map((step) => this.point(from(step))), sides = path.map(sidesOf);
    if (!closed) points.push(this.point(to(path.at(-1)!)));
    return { points, sides, closed, convex: first.convex, stretches: path.map((step) => step.index) };
  }

  /** Every sharp edge around the face someone tapped. */
  around(triangle: number): number[] {
    const face = this.face(triangle);
    return this.stretches.flatMap(({ faces }, i) => (faces.some((t) => face.has(t)) ? [i] : []));
  }

  /**
   * The flat area around a triangle. It stops where a softened edge starts to bend, because most
   * models have soft edges and would otherwise count as one big face.
   */
  face(triangle: number): Set<number> {
    const { owner } = this.surface, face = new Set([triangle]), queue = [triangle], n = this.normals[triangle]!;
    while (queue.length) {
      const t = queue.pop()!;
      for (let i = t * 3; i < t * 3 + 3; i++) {
        const next = this.across[i]!;
        if (next < 0 || face.has(next) || dot(n, this.normals[next]!) < 0.9998 || (owner && owner[next] !== owner[t])) continue;
        face.add(next);
        queue.push(next);
      }
    }
    return face;
  }

  /**
   * Whether a spot is on a round surface. Those are made of many narrow flat strips next to each other,
   * and one strip means nothing to people. The bend of a softened edge is narrower than the face it belongs to.
   */
  round(triangle: number): boolean {
    const { owner } = this.surface, face = this.face(triangle), size = this.area(face);
    for (const t of face) for (let i = t * 3; i < t * 3 + 3; i++) {
      const next = this.across[i]!;
      if (next < 0 || face.has(next) || (owner && owner[next] !== owner[t]) || dot(this.normals[t]!, this.normals[next]!) <= SHARP) continue;
      if (this.area(this.face(next)) > size * 0.4) return true;
    }
    return false;
  }

  private area(face: Iterable<number>): number {
    let sum = 0;
    for (const t of face) {
      const [a, b, c] = [0, 1, 2].map((k) => this.point(this.surface.triangles[t * 3 + k]!)) as [Vec3, Vec3, Vec3];
      sum += length(cross(sub(b, a), sub(c, a))) / 2;
    }
    return sum;
  }

  private along({ a, b }: Stretch, flipped: boolean): Vec3 {
    const way = unit(sub(this.point(b), this.point(a)));
    return flipped ? [-way[0], -way[1], -way[2]] : way;
  }
}

/** Joins stretches that run in one straight line, so a long edge isn't cut into hundreds of bits. */
export function tidy(edge: Edge): Edge {
  const { points, sides, closed } = edge, keepPoints: Vec3[] = [], keepSides: [Vec3, Vec3][] = [];
  sides.forEach((side, i) => {
    const before = keepSides.at(-1), way = sub(points[(i + 1) % points.length]!, points[i]!);
    if (length(way) < 1e-5) return;
    if (before && dot(before[0], side[0]) > 0.99999 && dot(before[1], side[1]) > 0.99999 && dot(unit(sub(points[i]!, keepPoints.at(-1)!)), unit(way)) > 0.99999) return;
    keepPoints.push(points[i]!);
    keepSides.push(side);
  });
  if (!closed) keepPoints.push(points.at(-1)!);
  return { ...edge, points: keepPoints, sides: keepSides };
}
