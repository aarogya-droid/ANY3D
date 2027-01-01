import type { Manifold, SimplePolygon, Vec2 } from "manifold-3d";
import type { Builder } from "./build.ts";
import { BESIDE, CELL, Columns, STEEP, type Hang, type Spot } from "./columns.ts";

type V = readonly number[];

/** Printers can cross gaps this wide in mid-air, so narrower undersides need nothing. */
const BRIDGE = 10;
/** When a piece can't stand by itself, narrower undersides get supports too, so it has something to lean on. */
const LEAN = 4;

// All sizes in mm.
/** Just over one line of plastic, so it snaps off easily. */
const WALL = 0.6;
/** Counted in columns: a wall every 4 mm, and one running across every 10 mm, so they can't fall over. Small or odd places get them closer together. */
const EVERY = 8, ACROSS = 20;
/** The gap that lets supports snap off. The walls that run across stay a bit lower, so less touches the model. */
const GAP = 0.2, LOWER = 1.2;
/** Slices this thin aren't worth a support. */
const SHORTEST = 0.8;
/** A support taller than this has to be at least this wide, or the printer knocks it over. */
const TALL = 12, SLIM = 5;
const RIM = { wide: 5, thick: 0.25 };

/** What's printed along with a piece to hold it, and snapped off afterwards. */
export interface Help {
  /** Thin walls under everything that hangs in the air. */
  supports: Manifold | null;
  /** A thin flat rim around the bottom, for pieces with little to stand on. */
  rim: Manifold | null;
  /** The places that hang in the air, biggest first. */
  hangs: Hang[];
  /** The share of those places the supports reach. The rest is closed in, where nobody could take them out. */
  reached: number;
}

/** Works out the supports for a piece that is already the way it will be printed. */
export function propUp(builder: Builder, onBed: Manifold, steady: boolean): Help {
  const gap = steady ? BRIDGE : LEAN, columns = new Columns(onBed);
  columns.markFar(gap);
  // Each underside is judged by itself. Small ones above or below a wide one don't need anything.
  for (const underside of undersides(onBed)) {
    if (underside.area < (Math.PI / 4) * gap * gap * 0.9) continue;
    const middle = builder.keep(builder.keep(builder.wasm.CrossSection.nonZero(underside.outline)).offset(-gap / 2, "Round", 2, 16));
    if (middle.area() >= 2) columns.markWide(builder.keep(middle.offset(gap / 2 - WALL, "Round", 2, 16)).toPolygons(), underside.low - 0.3, underside.high + 0.3);
  }
  const spots = columns.spots();
  if (!spots.length) return { supports: null, rim: null, hangs: [], reached: 1 };
  columns.explore();
  for (const spot of spots) if (spot.low > TALL && Math.min(spot.x[1] - spot.x[0], spot.y[1] - spot.y[0]) * CELL < SLIM) columns.widen(spot, SLIM);
  const { walls, reached } = drawWalls(columns, spots), { Manifold } = builder.wasm;
  const solids = walls.map(({ outline, alongX, at }) => {
    const flat = builder.keep(Manifold.extrude([outline], WALL));
    // The outline is drawn in width and height, so stand it up and slide it to its line.
    return builder.keep(alongX ? builder.keep(flat.rotate(90, 0, 0)).translate(0, at + WALL / 2, 0) : builder.keep(flat.rotate(90, 0, 90)).translate(at - WALL / 2, 0, 0));
  });
  const hangs = spots.toSorted((a, b) => b.area - a.area).map(({ area, middle, reach }): Hang => ({ area, middle, reach }));
  return { rim: null, hangs, reached, supports: solids.length ? builder.keep(Manifold.union(solids)) : null };
}

/** A rim that keeps a small base stuck down. It touches the piece on purpose and is thin enough to cut off. */
export function rimAround(builder: Builder, onBed: Manifold, supports: Manifold | null): Manifold {
  const bases = [onBed, ...(supports ? [supports] : [])].map((solid) => builder.keep(solid.slice(RIM.thick / 2)));
  const outline = builder.keep(builder.keep(builder.wasm.CrossSection.union(bases)).offset(RIM.wide, "Round", 2, 32));
  // It goes around the piece, not into it, so the files stay free of overlapping shapes.
  return builder.keep(builder.keep(outline.extrude(RIM.thick)).subtract(onBed));
}

/** A solid's triangles, with corners that are in the same place counted as one. */
function welded(solid: Manifold) {
  const { numProp, vertProperties, triVerts, mergeFromVert, mergeToVert } = solid.getMesh();
  const link = Int32Array.from({ length: vertProperties.length / numProp }, (_, i) => i);
  const root = (i: number) => { while (link[i] !== i) i = link[i] = link[link[i]!]!; return i; };
  mergeFromVert?.forEach((from, i) => { link[root(from)] = root(mergeToVert[i]!); });
  const at = (i: number) => [vertProperties[i * numProp]!, vertProperties[i * numProp + 1]!, vertProperties[i * numProp + 2]!];
  const height = (i: number) => vertProperties[i * numProp + 2]!;
  return { triVerts, link, root, at, height };
}

/** Flatter than this, about 44 degrees from level, a surface has too little under it. A 45 degree slope is fine. */
const CURL = 0.72;
/** Only small rounded edges get filled in: this far up from the print bed, and this far out from the flat bottom. */
const FOOT = { high: 1, out: 2.5 };

type Corners = [number, number, number];
const sides = ([a, b, c]: Corners): [number, number][] => [[a, b], [b, c], [c, a]];
const between = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);

/**
 * Fills in under small edges that curve up from the print bed, such as the round top edge of a lid that
 * prints upside down. The first layers of a curve like that have nothing under them and come out rough.
 */
export function flatFoot(builder: Builder, onBed: Manifold): Manifold {
  const { triVerts, link, root, at, height } = welded(onBed);
  const cornersOf = (t: number): Corners => [root(triVerts[t]!), root(triVerts[t + 1]!), root(triVerts[t + 2]!)];
  const flat: Corners[] = [], curling = new Map<Corners, number>();
  for (let t = 0; t < triVerts.length; t += 3) {
    // Most triangles are nowhere near the bed, so they are passed over without a closer look.
    const top = Math.max(height(triVerts[t]!), height(triVerts[t + 1]!), height(triVerts[t + 2]!));
    if (top > FOOT.high) continue;
    const corners = cornersOf(t);
    if (top < 0.005) { flat.push(corners); continue; }
    const [a, b, c] = corners.map(at) as [number[], number[], number[]], n = cross(sub(b, a), sub(c, a));
    if (n[2]! < -Math.hypot(...n) * CURL) curling.set(corners, t);
  }
  if (!curling.size) return onBed;

  // The outline of the flat bottom is every side that only one of its triangles has.
  const outline = new Map<string, [number, number]>();
  for (const triangle of flat) for (const [a, b] of sides(triangle)) if (!outline.delete(between(a, b))) outline.set(between(a, b), [a, b]);
  // The outline's sides are sorted into squares of the bed, so a corner only looks at the ones nearby.
  const nearby = new Map<string, [number, number, number, number][]>(), square = (v: number) => Math.floor(v / FOOT.out);
  for (const [i, j] of outline.values()) {
    const [ax, ay] = at(i) as [number, number], [bx, by] = at(j) as [number, number];
    for (let x = square(Math.min(ax, bx)) - 1; x <= square(Math.max(ax, bx)) + 1; x++) {
      for (let y = square(Math.min(ay, by)) - 1; y <= square(Math.max(ay, by)) + 1; y++) {
        const key = `${x},${y}`, side: [number, number, number, number] = [ax, ay, bx - ax, by - ay];
        const known = nearby.get(key);
        if (known) known.push(side);
        else nearby.set(key, [side]);
      }
    }
  }
  const close = (i: number) => {
    const [x, y] = at(i) as [number, number];
    return !!nearby.get(`${square(x)},${square(y)}`)?.some(([ax, ay, dx, dy]) => {
      const part = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      const u = x - ax - part * dx, v = y - ay - part * dy;
      return u * u + v * v <= FOOT.out * FOOT.out;
    });
  };
  // Only curves that start at the flat bottom count, so a ceiling just above the bed stays as it is.
  const beside = new Map<string, Corners[]>();
  for (const triangle of curling.keys()) {
    for (const [a, b] of sides(triangle)) beside.set(between(a, b), [...(beside.get(between(a, b)) ?? []), triangle]);
  }
  const taken = new Set<Corners>(), next = [...outline.keys()];
  while (next.length) {
    for (const triangle of beside.get(next.pop()!) ?? []) {
      if (taken.has(triangle) || !triangle.every(close)) continue;
      taken.add(triangle);
      next.push(...sides(triangle).map(([a, b]) => between(a, b)));
    }
  }
  if (!taken.size) return onBed;

  // The curve is swapped for its shadow on the bed, with walls up to where the piece carries on. Changing
  // the triangles themselves, instead of adding a second solid, leaves no seams in the print file.
  // Corners keep their numbers, and the shadows are numbered after them.
  const below: number[] = [], shadows = new Map<number, number>(), faces: number[] = [];
  const onTheBed = (i: number) => height(i) < 1e-6;
  const shadow = (i: number) => {
    if (onTheBed(i)) return i;
    let found = shadows.get(i);
    if (found === undefined) { shadows.set(i, (found = link.length + shadows.size)); below.push(at(i)[0]!, at(i)[1]!, 0); }
    return found;
  };
  const swapped = new Set([...taken].flatMap((triangle) => sides(triangle).map(([a, b]) => `${a},${b}`)));
  const gone = new Set([...taken].map((triangle) => curling.get(triangle)!));
  for (let t = 0; t < triVerts.length; t += 3) if (!gone.has(t)) faces.push(root(triVerts[t]!), root(triVerts[t + 1]!), root(triVerts[t + 2]!));
  for (const triangle of taken) {
    faces.push(...triangle.map(shadow));
    for (const [a, b] of sides(triangle)) {
      if (swapped.has(`${b},${a}`)) continue;
      // A corner that is on the bed already leaves only half a wall, or none.
      if (!onTheBed(b)) faces.push(a, b, shadow(b));
      if (!onTheBed(a)) faces.push(a, shadow(b), shadow(a));
    }
  }
  const points = new Float64Array(link.length * 3 + below.length);
  for (let i = 0; i < link.length; i++) points.set(at(i), i * 3);
  points.set(below, link.length * 3);
  const { Manifold, Mesh64, ManifoldError } = builder.wasm;
  try {
    return builder.keep(new Manifold(new Mesh64({ numProp: 3, vertProperties: points, triVerts: new Uint32Array(faces) })));
  } catch (error) {
    // An odd shape can fold over itself this way. The piece is fine as it was.
    if (error instanceof ManifoldError) return onBed;
    throw error;
  }
}

interface Underside { outline: Vec2[][]; area: number; low: number; high: number }

/** Finds faces that hang in the air. Faces that touch count as one. */
function undersides(onBed: Manifold): Underside[] {
  const { triVerts, link, root, at } = welded(onBed);
  const hanging: { corner: number; a: V; b: V; c: V; area: number }[] = [];
  for (let t = 0; t < triVerts.length; t += 3) {
    const [i, j, k] = [triVerts[t]!, triVerts[t + 1]!, triVerts[t + 2]!], a = at(i), b = at(j), c = at(k), n = cross(sub(b, a), sub(c, a));
    if (n[2]! >= -Math.hypot(...n) * STEEP || Math.min(a[2]!, b[2]!, c[2]!) < 0.3) continue;
    link[root(i)] = root(j); link[root(j)] = root(k);
    hanging.push({ corner: i, a, b, c, area: -n[2]! / 2 });
  }
  const found = new Map<number, Underside & { min: number[]; max: number[] }>();
  for (const { corner, a, b, c, area } of hanging) {
    const key = root(corner);
    let one = found.get(key);
    if (!one) found.set(key, (one = { outline: [], area: 0, low: Infinity, high: -Infinity, min: [Infinity, Infinity], max: [-Infinity, -Infinity] }));
    // Seen from above, an underside runs clockwise, so swap two corners.
    one.outline.push([[a[0]!, a[1]!], [c[0]!, c[1]!], [b[0]!, b[1]!]]);
    one.area += area;
    one.low = Math.min(one.low, a[2]!, b[2]!, c[2]!); one.high = Math.max(one.high, a[2]!, b[2]!, c[2]!);
    for (const i of [0, 1]) { one.min[i] = Math.min(one.min[i]!, a[i]!, b[i]!, c[i]!); one.max[i] = Math.max(one.max[i]!, a[i]!, b[i]!, c[i]!); }
  }
  // A ceiling with a small step in it is two faces, but a printer has to cross it in one go.
  const joined: (Underside & { min: number[]; max: number[] })[] = [];
  for (const one of [...found.values()].sort((a, b) => a.min[0]! - b.min[0]!)) {
    const near = joined.find((other) => one.low < other.high + 2 && other.low < one.high + 2 && [0, 1].every((i) => one.min[i]! < other.max[i]! + 0.5 && other.min[i]! < one.max[i]! + 0.5));
    if (!near) { joined.push(one); continue; }
    near.outline.push(...one.outline);
    near.area += one.area;
    near.low = Math.min(near.low, one.low); near.high = Math.max(near.high, one.high);
    for (const i of [0, 1]) { near.min[i] = Math.min(near.min[i]!, one.min[i]!); near.max[i] = Math.max(near.max[i]!, one.max[i]!); }
  }
  return joined;
}

interface Wall { outline: SimplePolygon; alongX: boolean; at: number }

/** Draws the support walls under every spot, like a grid seen from above. */
function drawWalls(columns: Columns, spots: Spot[]): { walls: Wall[]; reached: number } {
  const walls: Wall[] = [], tally = { wanted: 0, got: 0 };
  // Lines are spread evenly, so also a spot narrower than the space between two lines gets one.
  const spread = ([from, to]: [number, number], every: number) => {
    const more = Math.floor((to - from) / every), start = from + Math.round((to - from - more * every) / 2);
    return Array.from({ length: more + 1 }, (_, i) => start + i * every);
  };
  for (const spot of spots) {
    const wide = (spot.x[1] - spot.x[0] + 1) * CELL, deep = (spot.y[1] - spot.y[0] + 1) * CELL, odd = Math.min(wide, deep) < 10 || spot.area < wide * deep * 0.6;
    for (const row of spread(spot.y, EVERY)) drawLine(columns, spot, row, true, GAP, walls, tally);
    for (const col of spread(spot.x, odd ? EVERY : ACROSS)) drawLine(columns, spot, col, false, LOWER, walls);
  }
  return { walls, reached: tally.wanted ? tally.got / tally.wanted : 1 };
}

function drawLine(columns: Columns, spot: Spot, index: number, alongX: boolean, gap: number, walls: Wall[], tally?: { wanted: number; got: number }): void {
  const { nx, first, low, high, needs, open } = columns;
  const at = (alongX ? columns.y0 : columns.x0) + index * CELL, start = alongX ? columns.x0 : columns.y0, [begin, end] = alongX ? spot.x : spot.y;
  let runs: { from: number; top: Side; bottom: Side }[] = [];
  const finish = ({ from, top, bottom }: (typeof runs)[number], to: number) => {
    if (to - from >= 1.9) walls.push({ outline: [...bottom.finish(to), ...top.finish(to).reverse()], alongX, at });
  };
  for (let k = begin; k <= end + 1; k++) {
    const column = alongX ? index * nx + k : k * nx + index, from = start + k * CELL - CELL / 2, next: typeof runs = [];
    if (k <= end) for (let s = first[column]!; s < first[column + 1]!; s++) {
      if (columns.spot[s] !== spot.id || high[s]! - low[s]! < 1) continue;
      const extra = needs[s] === BESIDE;
      if (tally && !extra) tally.wanted++;
      if (!open[s]) continue;
      if (tally && !extra) tally.got++;
      const free = columns.clear(column, s);
      // Right next to a wall there's no room for a support, and none is needed.
      if (!free) continue;
      const bottom = free[0] < 0.05 ? 0 : free[0] + GAP, top = (extra ? Math.min(free[1], spot.low) : free[1]) - gap;
      if (top - bottom < SHORTEST) continue;
      const run = runs.find((run) => !next.includes(run) && Math.min(top, run.top.z) - Math.max(bottom, run.bottom.z) >= SHORTEST);
      if (run) { run.top.go(from, top); run.bottom.go(from, bottom); next.push(run); }
      else next.push({ from, top: new Side(from, top), bottom: new Side(from, bottom) });
    }
    for (const run of runs) if (!next.includes(run)) finish(run, from);
    runs = next;
  }
}

/** The top or bottom line of a support wall, drawn from left to right. */
class Side {
  private readonly points: Vec2[];
  /** The height in the newest column. */
  z: number;
  constructor(at: number, z: number) { this.points = [[at, z]]; this.z = z; }

  /** Goes on to the next column: with a slope when the height changes a little, with a step when it jumps. */
  go(at: number, z: number): void {
    if (Math.abs(z - this.z) > 0.6) { this.add([at, this.z]); this.points.push([at, z]); }
    else this.add([at, (z + this.z) / 2]);
    this.z = z;
  }
  finish(at: number): Vec2[] { this.add([at, this.z]); return this.points; }

  /** Drops the point before a new one when it's on a straight line anyway, give or take 0.01 mm. */
  private add(point: Vec2): void {
    const a = this.points.at(-2), b = this.points.at(-1)!;
    if (a && Math.abs((b[0] - a[0]) * (point[1] - a[1]) - (point[0] - a[0]) * (b[1] - a[1])) < 0.01 * (point[0] - a[0])) this.points.pop();
    this.points.push(point);
  }
}

export function eachTriangle(solid: Manifold, visit: (a: V, b: V, c: V) => void): void {
  const mesh = solid.getMesh();
  const at = (i: number) => { const o = i * mesh.numProp; return [mesh.vertProperties[o]!, mesh.vertProperties[o + 1]!, mesh.vertProperties[o + 2]!]; };
  for (let t = 0; t < mesh.triVerts.length; t += 3) visit(at(mesh.triVerts[t]!), at(mesh.triVerts[t + 1]!), at(mesh.triVerts[t + 2]!));
}
export const dot = (a: V, b: V) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
export const sub = (a: V, b: V) => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
export const cross = (a: V, b: V) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
