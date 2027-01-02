import type { CrossSection, JoinType, Manifold, ManifoldToplevel, Vec2, Vec3 } from "manifold-3d";
import type { ShapeNode } from "./library.ts";
import { solidOf, type Files } from "./opened.ts";
import { ModelError } from "./sandbox.ts";
import { roundPath } from "./steps.ts";
import { glyphs } from "./text.ts";

const MAX_NODES = 4000;
const MAX_DEPTH = 300;
const MAX_POINTS = 600;
const MAX_LETTERS = 120;
const MAX_TRIANGLES = 400_000;
const MAX_SIZE = 1000;

/** Segments for a full circle, keeping curves within 0.02 mm of round. */
export function segments(radius: number): number {
  const r = Math.max(Math.abs(radius), 0.05);
  const n = Math.PI / Math.acos(1 - Math.min(0.5, 0.02 / r));
  return Math.max(16, Math.min(128, 4 * Math.ceil(n / 4)));
}

/**
 * Turns a shape tree into solids. Manifold objects live in WASM memory and are never collected
 * automatically, so everything made here is tracked and freed by dispose().
 */
export class Builder {
  readonly notes: string[] = [];
  private readonly live = new Set<{ delete(): void }>();
  /** What has been made from each shape in the tree, so the same one is never built twice. */
  private readonly solids = new WeakMap<ShapeNode, Manifold>();
  private readonly flats = new WeakMap<ShapeNode, CrossSection>();
  private nodes = 0;
  private triangles = 0;
  readonly wasm: ManifoldToplevel;
  /** Fewer sides make round things rougher but quicker, for previews. */
  private readonly sides: number;

  private readonly files: Files;
  private readonly fromFile = new Map<string, Manifold>();

  constructor(wasm: ManifoldToplevel, sides = 128, files: Files = new Map()) {
    this.wasm = wasm;
    this.files = files;
    this.sides = sides;
  }

  keep<T extends { delete(): void }>(object: T): T {
    this.live.add(object);
    return object;
  }

  dispose(): void {
    for (const object of this.live) object.delete();
    this.live.clear();
  }

  solid(node: ShapeNode, depth = 0): Manifold {
    const had = this.solids.get(node), solid = had ?? this.makeSolid(node, depth);
    if (!had) this.solids.set(node, solid);
    return solid;
  }

  flat(node: ShapeNode, depth = 0): CrossSection {
    const had = this.flats.get(node), flat = had ?? this.makeFlat(node, depth);
    if (!had) this.flats.set(node, flat);
    return flat;
  }

  private makeSolid(node: ShapeNode, depth: number): Manifold {
    this.count(depth);
    const { Manifold } = this.wasm;
    const solids = () => children(node).map((child) => this.solid(child, depth + 1));
    const outline = () => this.flat(children(node)[0]!, depth + 1);
    switch (node.k) {
      case "extrude": return this.basic(this.extrude(outline(), n(node, "h"), n(node, "top"), n(node, "bottom"), n(node, "twist"), n(node, "taper")));
      case "stand": {
        const t = n(node, "t"), edge = n(node, "edge");
        const up = this.basic(this.extrude(outline(), t, edge, edge, 0, 1, true));
        return this.keep(this.keep(up.rotate(90, 0, 0)).translate(0, t / 2, 0));
      }
      case "spin": return this.basic(outline().revolve(Math.min(96, this.sides), Math.min(360, n(node, "deg"))));
      case "ball": return this.basic(Manifold.sphere(n(node, "d") / 2, Math.min(this.sides, segments(n(node, "d") / 2))));
      case "rod": return this.basic(this.rod(points(node, 3) as Vec3[], n(node, "d"), n(node, "r")));
      case "opened": return this.opened(String(node.id));
      case "hull": return this.keep(Manifold.hull(solids()));
      case "add": return this.keep(Manifold.union(solids()));
      case "cut": return this.keep(Manifold.difference(solids()));
      case "and": return this.keep(Manifold.intersection(solids()));
      case "move": return this.keep(solids()[0]!.translate(n(node, "x"), n(node, "y"), n(node, "z")));
      case "turn": return this.keep(solids()[0]!.rotate(n(node, "x"), n(node, "y"), n(node, "z")));
      case "scale": return this.keep(solids()[0]!.scale([n(node, "x"), n(node, "y"), n(node, "z")]));
      case "flip": return this.keep(solids()[0]!.mirror(node.axis === "x" ? [1, 0, 0] : node.axis === "y" ? [0, 1, 0] : [0, 0, 1]));
      default: throw new ModelError(`Unknown shape "${node.k}".`);
    }
  }

  private makeFlat(node: ShapeNode, depth: number): CrossSection {
    this.count(depth);
    const { CrossSection } = this.wasm;
    const flats = () => children(node).map((child) => this.flat(child, depth + 1));
    switch (node.k) {
      case "rect": return this.keep(new CrossSection([roundedRect(n(node, "w"), n(node, "h"), n(node, "r"))]));
      case "circle": return this.keep(CrossSection.circle(n(node, "d") / 2, segments(n(node, "d") / 2)));
      case "poly": {
        const pts = points(node, 2) as Vec2[];
        return this.keep(new CrossSection([signedArea(pts) < 0 ? [...pts].reverse() : pts]));
      }
      case "stroke": return this.stroke(points(node, 2) as Vec2[], n(node, "t"), n(node, "r"), !!node.flat, !!node.closed);
      case "text": return this.text(String(node.s), n(node, "h"), String(node.align));
      case "add2": return this.keep(CrossSection.union(flats()));
      case "cut2": return this.keep(CrossSection.difference(flats()));
      case "and2": return this.keep(CrossSection.intersection(flats()));
      case "move2": return this.keep(flats()[0]!.translate(n(node, "x"), n(node, "y")));
      case "turn2": return this.keep(flats()[0]!.rotate(n(node, "deg")));
      case "flip2": return this.keep(flats()[0]!.mirror(node.axis === "x" ? [1, 0] : [0, 1]));
      case "grow": return this.offset(flats()[0]!, n(node, "d"));
      case "fillet": {
        const r = n(node, "r");
        return this.offset(this.offset(flats()[0]!, r), -r);
      }
      case "round": {
        const r = n(node, "r"), { shape, used } = this.roundCorners(flats()[0]!, r);
        if (used < r) this.notes.push(`A corner radius of ${fmt(r)} didn't fit, so ${fmt(used)} was used.`);
        return shape;
      }
      default: throw new ModelError(`Unknown 2D shape "${node.k}".`);
    }
  }

  /** A shape out of a file the person opened. */
  private opened(id: string): Manifold {
    const had = this.fromFile.get(id), shape = this.files.get(id);
    if (had) return had;
    if (!shape) throw new ModelError(`There's no opened file "${id}" in this project. Write the ID as plain text, such as opened("${[...this.files.keys()][0] ?? "abc"}"), and only use it in the project the file was opened in.`);
    const solid = this.basic(solidOf(this.wasm, (made) => this.keep(made), shape));
    this.fromFile.set(id, solid);
    return solid;
  }

  private count(depth: number): void {
    if (++this.nodes > MAX_NODES) throw new ModelError(`The model uses too many shapes. The most is ${MAX_NODES} across all parts, counting every shape, move, add and cut. Give cut() or add() many shapes at once, and make repeated details fewer or simpler.`);
    if (depth > MAX_DEPTH) throw new ModelError(`Shapes are nested more than ${MAX_DEPTH} deep.`);
  }

  /** Keeps a basic solid and adds up the detail, so a runaway design stops before memory runs out. */
  private basic(solid: Manifold): Manifold {
    this.triangles += this.keep(solid).numTri();
    if (this.triangles > MAX_TRIANGLES) throw new ModelError(`The model is too detailed: its shapes add up to more than ${MAX_TRIANGLES} triangles. Round shapes cost the most, so use box() for tiny details and have fewer balls, rods and rounded edges.`);
    return solid;
  }

  private offset(shape: CrossSection, d: number, join: JoinType = "Round"): CrossSection {
    const moved = this.keep(shape.offset(d, join, join === "Miter" ? 4 : 2, segments(d)));
    // Offsetting can leave microscopic slivers behind. They would look like extra holes later.
    const rings = moved.toPolygons(), real = rings.filter((ring) => Math.abs(signedArea(ring)) > 0.005);
    return real.length === rings.length ? moved : this.keep(new this.wasm.CrossSection(real));
  }

  /** Rounds outer corners. Too big a radius would erase thin features, so it shrinks to fit. */
  private roundCorners(shape: CrossSection, r: number): { shape: CrossSection; used: number } {
    const area = shape.area(), contours = shape.numContour();
    for (let tryR = r; tryR > 0.15; tryR *= 0.75) {
      const rounded = this.offset(this.offset(shape, -tryR), tryR);
      const lost = area - rounded.area();
      // Rounding a square corner removes 0.215 r^2. Losing far more means a feature vanished.
      const allowed = Math.max(0.02 * area, 0.86 * tryR * tryR * 3);
      if (rounded.numContour() === contours && lost <= allowed) return { shape: rounded, used: tryR };
    }
    return { shape, used: 0 };
  }

  /**
   * Returns the shape redrawn so all its points can slide inward by r. Curves often contain tiny
   * uneven segments that would collapse and fold over. Shrinking the shape drops those, and sliding
   * each remaining point back out gives an outline that is known to shrink cleanly.
   */
  private softenable(shape: CrossSection, r: number): CrossSection {
    if (r <= 0 || insets(shape.toPolygons()).limit * 0.95 >= r) return shape;
    for (let tryR = r; tryR > 0.15; tryR *= 0.75) {
      const soft = this.roundCorners(shape, tryR * 1.08);
      if (soft.used < tryR) continue;
      const inner = this.keep(this.offset(soft.shape, -tryR, "Miter").simplify(0.003)).toPolygons();
      const { points } = insets(inner);
      const outline = this.keep(new this.wasm.CrossSection(inner.map((ring) => ring.map((q): Vec2 => {
        const slide = points.get(key(q[0], q[1]))!;
        return [q[0] - slide[0] * tryR, q[1] - slide[1] * tryR];
      }))));
      if (outline.numContour() === shape.numContour() && Math.abs(outline.area() - soft.shape.area()) < 0.01 * shape.area()) return outline;
    }
    return shape;
  }

  private stroke(pts: Vec2[], t: number, r: number, flatEnds: boolean, closed: boolean): CrossSection {
    const { CrossSection } = this.wasm;
    const path = roundPath(closed ? [...pts, pts[0]!] : pts, r, 2) as Vec2[];
    const pieces: CrossSection[] = [];
    const dot = this.keep(CrossSection.circle(t / 2, segments(t / 2)));
    path.forEach((a, i) => {
      const end = !closed && (i === 0 || i === path.length - 1);
      if (!(end && flatEnds)) pieces.push(this.keep(dot.translate(a[0], a[1])));
      const b = path[i + 1];
      if (!b) return;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) return;
      const nx = (-(b[1] - a[1]) / len) * (t / 2), ny = ((b[0] - a[0]) / len) * (t / 2);
      pieces.push(this.keep(new CrossSection([[[a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]]])));
    });
    return this.keep(this.keep(CrossSection.union(pieces)).simplify(0.005));
  }

  private text(s: string, height: number, align: string): CrossSection {
    if (s.length > MAX_LETTERS) throw new ModelError(`Text can have up to ${MAX_LETTERS} characters.`);
    const { contours, width, missing } = glyphs(s, height);
    if (missing.length) this.notes.push(`These characters aren't in the font and were left out: ${missing.join(" ")}`);
    if (!contours.length) throw new ModelError(`None of the characters in "${s}" can be drawn. Use Latin letters, digits or common punctuation.`);
    const shape = this.keep(this.wasm.CrossSection.nonZero(contours));
    const x = align === "left" ? 0 : align === "right" ? -width : -width / 2;
    return this.keep(shape.translate(x, -height / 2));
  }

  private rod(pts: Vec3[], d: number, r: number): Manifold {
    const { Manifold } = this.wasm;
    const path = roundPath(pts, r, 3) as Vec3[];
    const ball = this.keep(Manifold.sphere(d / 2, Math.min(40, segments(d / 2))));
    const balls = path.map((q) => this.keep(ball.translate(q)));
    const links = balls.slice(1).map((next, i) => this.keep(Manifold.hull([balls[i]!, next])));
    return this.keep(Manifold.union(links));
  }

  /**
   * Extrudes with soft edges: a quarter round on top and a 45 degree chamfer underneath, because a
   * round bottom edge prints badly. Each outline point slides inward along its corner's bisector,
   * so every layer has the same points and the result stays watertight. `both` rounds both ends.
   */
  private extrude(shape: CrossSection, h: number, top: number, bottom: number, twist: number, taper: number, both = false): Manifold {
    if (shape.isEmpty()) throw new ModelError("A 2D shape came out empty, so it can't be made solid.");
    if (twist) return this.keep(shape.extrude(h, Math.ceil(Math.abs(twist) / 4), twist, [taper, taper]));
    const outline = this.softenable(this.keep(shape.simplify(0.004)), Math.min(Math.max(top, bottom), h * 0.95));
    const { points, limit } = insets(outline.toPolygons());
    const fit = (want: number, room: number) => {
      let r = Math.min(want, room, limit * 0.95);
      for (let i = 0; i < 10 && r > 0.15; i++, r *= 0.75) {
        const inner = this.offset(outline, -r, "Miter");
        if (inner.numContour() === outline.numContour() && Math.abs(inner.area() - insetArea(outline.toPolygons(), points, r)) < 0.02 * outline.area()) {
          if (r < want * 0.9) this.notes.push(`An edge of ${fmt(want)} didn't fit, so ${fmt(r)} was used.`);
          return r;
        }
      }
      this.notes.push(`An edge of ${fmt(want)} didn't fit anywhere on one shape, so its edges are sharp.`);
      return 0;
    };
    const topR = top > 0 ? fit(top, h * (bottom > 0 ? 0.48 : 0.95)) : 0;
    const bottomR = bottom > 0 ? (both ? topR : fit(bottom, h * 0.48)) : 0;
    if (!topR && !bottomR) return this.keep(outline.extrude(h, 0, 0, [taper, taper]));

    const layers: { z: number; inset: number }[] = [];
    const steps = Math.max(3, Math.min(8, Math.ceil(topR / 0.3)));
    if (bottomR && both) for (let i = steps; i > 0; i--) layers.push(quarter(bottomR, i / steps, (z) => bottomR - z));
    else if (bottomR) layers.push({ z: 0, inset: bottomR });
    layers.push({ z: bottomR, inset: 0 });
    if (h - topR - bottomR > 1e-4) layers.push({ z: h - topR, inset: 0 });
    if (topR) for (let i = 1; i <= steps; i++) layers.push(quarter(topR, i / steps, (z) => h - topR + z));

    return this.layered(outline.toPolygons(), layers.map(({ z, inset }) => {
      const s = 1 + (taper - 1) * (z / h);
      return { z, place: ([x, y]: Vec2): Vec2 => {
        const slide = points.get(key(x, y)) ?? [0, 0];
        return [(x + slide[0] * inset) * s, (y + slide[1] * inset) * s];
      } };
    }));
  }

  /**
   * Stacks copies of one outline, joins them with side walls and closes both ends. Manifold's own
   * warp() could do this too, but it compiles WASM while running, which Cloudflare doesn't allow.
   */
  private layered(rings: Vec2[][], layers: { z: number; place: (point: Vec2) => Vec2 }[]): Manifold {
    const { Manifold, Mesh64, triangulate } = this.wasm;
    const outlines = layers.map(({ place }) => rings.map((ring) => ring.map(place)));
    const size = rings.reduce((sum, ring) => sum + ring.length, 0), top = (layers.length - 1) * size;
    const triangles: number[] = [];
    for (const [a, b, c] of triangulate(outlines[0]!)) triangles.push(a, c, b);
    for (const [a, b, c] of triangulate(outlines.at(-1)!)) triangles.push(top + a, top + b, top + c);
    let start = 0;
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        for (let below = 0; below < top; below += size) {
          const a = below + start + i, b = below + start + ((i + 1) % ring.length);
          triangles.push(a, b, b + size, a, b + size, a + size);
        }
      }
      start += ring.length;
    }
    const vertProperties = new Float64Array(outlines.flatMap((outline, l) => outline.flat().flatMap(([x, y]) => [x, y, layers[l]!.z])));
    return this.keep(new Manifold(new Mesh64({ numProp: 3, vertProperties, triVerts: new Uint32Array(triangles) })));
  }
}

function quarter(r: number, part: number, toZ: (z: number) => number) {
  const a = (part * Math.PI) / 2;
  return { z: toZ(r * Math.sin(a)), inset: r * (1 - Math.cos(a)) };
}

const key = (x: number, y: number) => `${Math.round(x * 1e3)},${Math.round(y * 1e3)}`;
export const fmt = (v: number) => String(Math.round(v * 100) / 100);

function n(node: ShapeNode, name: string): number {
  const v = node[name];
  if (typeof v !== "number" || !Number.isFinite(v)) throw new ModelError(`"${name}" of ${node.k} must be a number.`);
  if (Math.abs(v) > MAX_SIZE) throw new ModelError(`"${name}" of ${node.k} is ${fmt(v)}, which is far too big. Sizes are in mm.`);
  return v;
}

/** The tree leaves the locked box as plain JSON, so its form is checked before use. */
function children(node: ShapeNode): ShapeNode[] {
  const { of } = node;
  if (!Array.isArray(of) || !of.length || of.some((child) => typeof child !== "object" || child === null)) throw new ModelError(`${node.k} needs shapes to work on.`);
  return of;
}

function points(node: ShapeNode, dims: 2 | 3): number[][] {
  const pts = node.pts as number[][];
  if (!Array.isArray(pts) || pts.some((q) => !Array.isArray(q) || q.length !== dims || !q.every(Number.isFinite))) throw new ModelError(`${node.k} needs a list of points.`);
  if (pts.length > MAX_POINTS) throw new ModelError(`A ${node.k} can have up to ${MAX_POINTS} points.`);
  if (pts.some((q) => q.some((v) => Math.abs(v) > MAX_SIZE))) throw new ModelError(`A point of ${node.k} is more than ${MAX_SIZE} mm away.`);
  return pts;
}

function signedArea(pts: readonly Vec2[]): number {
  let a = 0;
  pts.forEach((q, i) => { const r = pts[(i + 1) % pts.length]!; a += q[0] * r[1] - r[0] * q[1]; });
  return a / 2;
}

function roundedRect(w: number, h: number, round: number): Vec2[] {
  const r = Math.min(Math.max(round, 0), w / 2, h / 2);
  if (r < 0.01) return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
  const q = segments(r) / 4, out: Vec2[] = [];
  const corners = [[w / 2 - r, r - h / 2, -90], [w / 2 - r, h / 2 - r, 0], [r - w / 2, h / 2 - r, 90], [r - w / 2, r - h / 2, 180]] as const;
  for (const [cx, cy, start] of corners) {
    for (let i = 0; i <= q; i++) {
      const a = ((start + (90 * i) / q) * Math.PI) / 180;
      const point: Vec2 = [cx + r * Math.cos(a), cy + r * Math.sin(a)];
      const last = out.at(-1);
      if (!last || Math.hypot(last[0] - point[0], last[1] - point[1]) > 1e-4) out.push(point);
    }
  }
  if (Math.hypot(out[0]![0] - out.at(-1)![0], out[0]![1] - out.at(-1)![1]) < 1e-4) out.pop();
  return out;
}

/** For each outline point: which way is inward, and how far all points can slide before an edge flips. */
function insets(polygons: Vec2[][]): { points: Map<string, Vec2>; limit: number } {
  const points = new Map<string, Vec2>();
  let limit = Infinity;
  for (const ring of polygons) {
    const slides = ring.map((cur, i): Vec2 => {
      const a = unit(ring.at(i - 1)!, cur), b = unit(cur, ring[(i + 1) % ring.length]!);
      const scale = 1 / Math.max(0.2, 1 + a[0] * b[0] + a[1] * b[1]);
      return [-(a[1] + b[1]) * scale, (a[0] + b[0]) * scale];
    });
    ring.forEach((cur, i) => {
      points.set(key(cur[0], cur[1]), slides[i]!);
      const j = (i + 1) % ring.length, next = ring[j]!, e = unit(cur, next);
      const rate = (slides[j]![0] - slides[i]![0]) * e[0] + (slides[j]![1] - slides[i]![1]) * e[1];
      if (rate < -1e-9) limit = Math.min(limit, Math.hypot(next[0] - cur[0], next[1] - cur[1]) / -rate);
    });
  }
  return { points, limit };
}

function insetArea(polygons: Vec2[][], points: Map<string, Vec2>, r: number): number {
  return polygons.reduce((sum, ring) => sum + signedArea(ring.map((q): Vec2 => {
    const s = points.get(key(q[0], q[1])) ?? [0, 0];
    return [q[0] + s[0] * r, q[1] + s[1] * r];
  })), 0);
}

function unit(a: readonly number[], b: readonly number[]): Vec2 {
  const x = b[0]! - a[0]!, y = b[1]! - a[1]!, l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
}
