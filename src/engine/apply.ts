import type { CrossSection, Manifold } from "manifold-3d";
import { fmt, type Builder } from "./build.ts";
import { savedByHole } from "./checks.ts";
import { inside } from "./critic.ts";
import { Edges, tidy, type Edge } from "./edges.ts";
import { ModelError } from "./sandbox.ts";
import { crossesItself, frame, onFace, outlinePoints, pathRings, placeOf, placements, spunOutline, type Axis, type Outline, type Spot, type Step } from "./steps.ts";
import { add, distance, dot, sub, unit, type Box, type Vec2, type Vec3 } from "./vec.ts";

/** How far a pulled shape starts inside the part, so the two join instead of only touching. */
const SINK = 0.5;
const AXIS: Record<Axis, Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

/** Applies one hand-made step. Throws ModelError, in plain words, when it can't be done on this shape. `others` are the other parts, by name. */
export function applyStep(builder: Builder, solid: Manifold, step: Step, others: Map<string, Manifold>): Manifold {
  const box = solid.boundingBox() as Box, keep = <T extends { delete(): void }>(made: T) => builder.keep(made);
  const cutOut = (cutter: Manifold) => keep(solid.subtract(cutter));
  switch (step.kind) {
    case "pull": {
      const { point, n } = findFace(solid, box, step.on), reach = across(box);
      const cut = step.by < 0, deep = step.through && cut ? reach : Math.abs(step.by);
      const flat = keep(outline(builder, step.shape).rotate(step.turn ?? 0)), end = (step.end ?? 100) / 100;
      const from = cut ? -deep : -SINK, tall = deep + SINK;
      // A cut gets narrower going in, and a pulled shape going out, so the full size is always at the face.
      const raw = cut ? keep(keep(flat.extrude(tall, 0, 0, [end, end])).mirror([0, 0, 1])).translate(0, 0, SINK) : keep(flat.extrude(tall, 0, 0, [end, end])).translate(0, 0, from);
      const placed = keep(keep(raw).transform(onFace(n, point)));
      return cut ? cutOut(placed) : keep(solid.add(placed));
    }
    case "hole": {
      const { point, n } = findFace(solid, box, step.on), { Manifold } = builder.wasm, r = step.across / 2, deep = step.through ? across(box) : step.deep;
      let drill = keep(keep(Manifold.cylinder(deep + SINK, r, r, 64)).translate(0, 0, -deep));
      if (step.head > step.across) {
        const wide = step.head / 2, slope = Math.min(wide - r, deep);
        drill = keep(drill.add(keep(keep(Manifold.cylinder(slope, r, wide, 64)).translate(0, 0, -slope))));
        drill = keep(drill.add(keep(Manifold.cylinder(SINK, wide, wide, 64))));
      }
      return cutOut(keep(drill.transform(onFace(n, point))));
    }
    case "spin": {
      const { point, n } = findFace(solid, box, step.on), wide = Math.max(0.5, step.points[0]![0]), { x, y } = frame(n);
      const rim = Array.from({ length: 16 }, (_, i) => add(add(point, x, wide * Math.cos((i * Math.PI) / 8)), y, wide * Math.sin((i * Math.PI) / 8)));
      const half = spunOutline(step.points, !!step.smooth, step.cut ? SINK : sinkFor(solid, rim, n, wide));
      if (crossesItself(half)) throw new ModelError("The outline crosses over itself. Move its points apart.");
      const spun = builder.solid({ k: "spin", deg: 360, of: [{ k: "poly", pts: half }] });
      const placed = keep((step.cut ? keep(spun.mirror([0, 0, 1])) : spun).transform(onFace(n, point)));
      return step.cut ? cutOut(placed) : keep(solid.add(placed));
    }
    case "path": {
      const bar = along(builder, solid, step.spots.map((spot) => findFace(solid, box, spot)), step);
      return step.cut ? cutOut(bar) : keep(solid.add(bar));
    }
    case "round": case "bevel": return soften(builder, solid, box, step.edges, step.size, step.kind === "round");
    case "hollow": return hollow(builder, solid, box, step.on, step.wall);
    case "lighten": return lighten(builder, solid, box, step, [...others.values()]);
    case "move": case "turn": case "resize": case "row": case "ring": case "mirror": {
      const copies = placements(step, box).map((matrix) => keep(solid.transform(matrix)));
      return copies.length === 1 ? copies[0]! : keep(builder.wasm.Manifold.union(copies));
    }
    case "cutaway": {
      const other = others.get(step.part);
      if (!other) throw new ModelError(`There's no part called "${step.part}" any more.`);
      return cutOut(step.gap > 0 ? grown(builder, other, step.gap) : other);
    }
    case "slice": {
      const n = AXIS[step.axis].map((v) => v * step.side) as Vec3;
      return keep(solid.trimByPlane(n, dot(n, placeOf(box, [step.at, step.at, step.at]))));
    }
  }
}

const across = ({ min, max }: Box) => distance(min, max) + 1;

/** The place someone tapped, moved back onto the surface if the part has changed since. */
function findFace(solid: Manifold, box: Box, { at, n }: Spot): { point: Vec3; n: Vec3 } {
  const point = placeOf(box, at), way = unit(n), far = across(box);
  const hits = solid.rayCast(add(point, way, far), add(point, way, -far)).filter((hit) => hit.crossing > 0);
  if (!hits.length) throw new ModelError("The face it was on is gone.");
  const near = hits.reduce((best, hit) => (distance(hit.position as Vec3, point) < distance(best.position as Vec3, point) ? hit : best));
  return { point: near.position as Vec3, n: way };
}

/** How deep an end must go so that all of it is inside the part, also on a curved side. Flat faces need the least. */
function sinkFor(solid: Manifold, rim: Vec3[], n: Vec3, most: number): number {
  for (let deep = SINK; deep <= Math.max(SINK, most); deep += 0.5) if (solid.windingNumber(rim.map((spot) => add(spot, n, -deep))).every((w) => w > 0)) return deep;
  return SINK;
}

/** One solid along a path. Every stretch between two bends is made by itself, so tight bends can't break it. */
function along(builder: Builder, solid: Manifold, stops: { point: Vec3; n: Vec3 }[], look: Extract<Step, { kind: "path" }>): Manifold {
  const { Manifold } = builder.wasm, { shape, rise, cut } = look, half = shape.type === "circle" ? shape.d / 2 : Math.max(shape.w, shape.h) / 2;
  const rings = (sink: [number, number]) => { const made = pathRings(stops, look, sink); if (typeof made === "string") throw new ModelError(made); return made; };
  let ready = rings([SINK, SINK]);
  if (rise > 0 && !cut) {
    const ends = [[ready[0]!, stops[0]!.n], [ready.at(-1)!, stops.at(-1)!.n]] as const;
    ready = rings(ends.map(([ring, n], i) => (i && look.open ? SINK : sinkFor(solid, ring.map((spot) => add(spot, n, SINK)), n, half))) as [number, number]);
  }
  const bars = ready.slice(1).map((ring, i) => builder.keep(Manifold.hull([...ready[i]!, ...ring])));
  // A round bar that lies on a face gets round ends, and so does a groove.
  if (!rise && shape.type === "circle") { const ball = builder.keep(Manifold.sphere(shape.d / 2, 40)); for (const { point } of [stops[0]!, stops.at(-1)!]) bars.push(builder.keep(ball.translate(point))); }
  return builder.keep(Manifold.union(bars));
}

function outline(builder: Builder, shape: Outline) {
  if (shape.type === "text") return builder.flat({ k: "text", s: shape.text, h: shape.h, align: "center" });
  const points = outlinePoints(shape);
  if (shape.type === "drawn" && crossesItself(points)) throw new ModelError("The drawing crosses over itself. Draw it without crossing lines.");
  return builder.flat({ k: "poly", pts: points });
}

/** Makes a part bigger by the same amount on every side. */
function grown(builder: Builder, solid: Manifold, by: number): Manifold {
  if (solid.numTri() <= SMALL) return builder.keep(solid.minkowskiSum(builder.keep(builder.wasm.Manifold.sphere(by, 8))));
  return layerByLayer(builder, solid, by);
}

/** Leaves only the walls, and opens the side someone tapped. */
function hollow(builder: Builder, solid: Manifold, box: Box, on: Spot, wall: number): Manifold {
  const keep = <T extends { delete(): void }>(made: T) => builder.keep(made);
  const { point, n } = findFace(solid, box, on), turn = onFace(n, point);
  // Stand the open side up, then carry the hollow's top outline out through it.
  const room = layerByLayer(builder, keep(solid.transform(inverse(turn))), -wall);
  if (room.isEmpty() || room.volume() < 1) throw new ModelError(`Walls of ${fmt(wall)} mm leave no room inside. Try thinner walls.`);
  const top = keep(room.slice(-wall - 0.05));
  if (top.isEmpty()) throw new ModelError("That side is too narrow to open. Tap a bigger side.");
  const mouth = keep(keep(top.extrude(wall + 1)).translate(0, 0, -wall - 0.05));
  return keep(solid.subtract(keep(keep(room.add(mouth)).transform(turn))));
}

const MOST_HOLES = 1500;

/**
 * Cuts a honeycomb through the wall behind a face. Holes only go where the wall is solid all the way through and
 * nothing stands on either side of it, so edges, screw holes, ribs and the parts it's joined to (`others`) stay whole.
 */
function lighten(builder: Builder, solid: Manifold, box: Box, { on, size, wall, rim }: Extract<Step, { kind: "lighten" }>, others: Manifold[]): Manifold {
  const keep = <T extends { delete(): void }>(made: T) => builder.keep(made), { CrossSection } = builder.wasm, near = 0.05;
  const { point, n } = findFace(solid, box, on), turn = onFace(n, point), back = inverse(turn), flat = keep(solid.transform(back));
  const exits = flat.rayCast([0, 0, 1e-3], [0, 0, -across(box)]).filter((hit) => hit.crossing < 0).map((hit) => -hit.position[2]), thick = exits.length ? Math.min(...exits) : 0;
  if (!(thick > 3 * near)) throw new ModelError("There's no wall behind that spot. Tap a flat place with plastic behind it.");
  const layers = Math.min(24, Math.max(3, Math.ceil(thick))), within = Array.from({ length: layers }, (_, i) => -near - ((thick - 2 * near) * i) / (layers - 1)), beside = [near, -thick - near];
  const cut = (shape: Manifold, heights: number[]) => heights.map((z) => keep(shape.slice(z)));
  // Another part can also be inside the wall, such as flat letters in their own colour.
  const taken = keep(CrossSection.union([...cut(flat, beside), ...others.flatMap((other) => cut(keep(other.transform(back)), [...beside, ...within]))]));
  const room = keep(keep(keep(keep(CrossSection.intersection(cut(flat, within))).offset(-rim, "Round", 2, 32)).subtract(keep(taken.offset(rim, "Round", 2, 32)))).simplify(0.02));
  // Holes have a corner at the top, so they need no supports when the face stands upright. On its side, only holes up to 14 mm wide do without.
  const side = size / Math.sqrt(3), hexagon = keep(new CrossSection([Array.from({ length: 6 }, (_, i): Vec2 => { const a = ((i * 60 + 30) * Math.PI) / 180; return [side * Math.cos(a), side * Math.sin(a)]; })]));
  const middles = room.isEmpty() ? [] : middlesFor(builder, room, side);
  const none = () => new ModelError("There's no room for holes there. Try smaller holes or a thinner solid edge, or use a bigger face.");
  if (!middles.length) throw none();

  const { min, max } = room.bounds(), every = size + wall, rise = (every * Math.sqrt(3)) / 2, [x0, y0] = [(min[0]! + max[0]!) / 2, (min[1]! + max[1]!) / 2];
  const rows = Math.ceil((max[1]! - min[1]!) / 2 / rise), columns = Math.ceil((max[0]! - min[0]!) / 2 / every) + 1;
  if ((2 * rows + 1) * (2 * columns + 1) > MOST_HOLES) throw new ModelError("That would be too many holes. Make them bigger.");
  // The pattern can sit with a hole or a wall in the middle, both ways. Whichever saves most wins.
  const tries = [0, 0.5].flatMap((right) => [0, 0.5].map((up) => {
    const holes: CrossSection[] = [];
    for (let row = -rows - 1; row <= rows; row++) for (let column = -columns; column <= columns; column++) {
      const spot: Vec2 = [x0 + (column + (row % 2 ? 0.5 : 0) + right) * every, y0 + (row + up) * rise], to = closest(middles, spot), far = Math.hypot(to[0] - spot[0], to[1] - spot[1]);
      // Further away than this, too little is left of it.
      if (far > 0.6 * size) continue;
      // Where a hole doesn't fit, it's only what it shares with the closest one that does. Cut off straight, it would get a wide flat top that needs supports.
      const own = keep(hexagon.translate(spot)), hole = far ? keep(own.intersect(keep(hexagon.translate(to)))) : own;
      if (hole.area() > 0.3 * size * size) holes.push(hole);
    }
    const saved = holes.map((hole) => savedByHole(hole.area(), around(hole), thick)), worth = holes.filter((_, i) => saved[i]! > 0);
    return { some: holes.length > 0, worth, saved: saved.reduce((sum, one) => sum + Math.max(0, one), 0) };
  }));
  const { worth } = tries.reduce((best, next) => (next.saved > best.saved ? next : best));
  if (!worth.length) throw tries.some(({ some }) => some) ? new ModelError(`Holes ${fmt(size)} mm wide would take more plastic than they save here, because the printer builds a wall around each one. Make them wider, or cut one big opening.`) : none();
  return keep(solid.subtract(keep(keep(keep(keep(CrossSection.union(worth)).extrude(thick + 2 * near)).translate(0, 0, -thick - near)).transform(turn))));
}

/**
 * Where the middle of a hexagon can be, so that all of it is in the room. A hexagon is what you get by sliding a point
 * along its three kinds of sides, so sliding whatever is around the room that way covers every middle that won't do.
 */
function middlesFor(builder: Builder, room: CrossSection, side: number): Vec2[][] {
  const keep = <T extends { delete(): void }>(made: T) => builder.keep(made), { CrossSection } = builder.wasm, { min, max } = room.bounds(), out = 3 * side;
  const [x0, y0, x1, y1] = [min[0]! - out, min[1]! - out, max[0]! + out, max[1]! + out];
  let full = keep(keep(new CrossSection([[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]])).subtract(room));
  for (const degrees of [30, 90, 150]) {
    const dx = side * Math.cos((degrees * Math.PI) / 180), dy = side * Math.sin((degrees * Math.PI) / 180);
    const swept = full.toPolygons().flatMap((ring) => ring.map(([x, y], i): Vec2[] => {
      const [a, b] = ring.at(i - 1)!, corners: Vec2[] = [[a, b], [x, y], [x + dx, y + dy], [a + dx, b + dy]];
      return (x - a) * dy < (y - b) * dx ? corners.reverse() : corners;
    }));
    full = keep(CrossSection.union([full, keep(full.translate(dx, dy)), keep(new CrossSection(swept))]));
  }
  // The sliding starts at the hexagon's lowest corner, and its middle is one side higher.
  return keep(room.subtract(keep(full.translate(0, -side)))).toPolygons();
}

/** The place itself when it's inside an outline, or else the closest one on its edge. */
function closest(rings: Vec2[][], place: Vec2): Vec2 {
  if (inside(rings, place)) return place;
  let best = place, least = Infinity;
  for (const ring of rings) ring.forEach(([x, y], i) => {
    const [a, b] = ring.at(i - 1)!, [dx, dy] = [x - a, y - b], along = Math.min(1, Math.max(0, ((place[0] - a) * dx + (place[1] - b) * dy) / (dx * dx + dy * dy || 1)));
    const spot: Vec2 = [a + along * dx, b + along * dy], far = Math.hypot(spot[0] - place[0], spot[1] - place[1]);
    if (far < least) [best, least] = [spot, far];
  });
  return best;
}

/** How long the line around an outline is. */
const around = (shape: CrossSection) => shape.toPolygons().reduce((sum, ring) => ring.reduce((all, [x, y], i) => { const [a, b] = ring.at(i - 1)!; return all + Math.hypot(x - a, y - b); }, sum), 0);

/** Manifold's own way of growing a shape takes about 2 ms per triangle, so only small shapes use it. */
const SMALL = 300;

/**
 * Grows or shrinks a solid by working on flat slices. Straight-sided shapes come out exact. Curved
 * ones get steps too small to matter for the inside of a box or the gap around a part.
 */
function layerByLayer(builder: Builder, solid: Manifold, by: number): Manifold {
  const keep = <T extends { delete(): void }>(made: T) => builder.keep(made), { CrossSection, Manifold } = builder.wasm;
  const { vertProperties: v, numProp } = solid.getMesh(), size = Math.abs(by), heights: number[] = [];
  const found = new Set<number>();
  for (let i = 2; i < v.length; i += numProp) found.add(Math.round(v[i]! * 100) / 100);
  const sorted = [...found].sort((a, b) => a - b), low = sorted[0]!, high = sorted.at(-1)!;
  if (sorted.length <= 40) heights.push(...sorted);
  else { const count = Math.min(60, Math.ceil((high - low) / 0.6)); for (let i = 0; i <= count; i++) heights.push(low + ((high - low) * i) / count); }
  const slices = heights.slice(1).map((top, i) => keep(solid.slice((top + heights[i]!) / 2)));

  // Each layer of the result must fit every slice within reach above and below it.
  const stops = [...new Set(heights.flatMap((h) => [h - size, h + size]).map((h) => Math.round(h * 1000) / 1000))].sort((a, b) => a - b);
  const made: { from: number; to: number; key: string; shape: InstanceType<typeof CrossSection> }[] = [];
  for (let i = 0; i + 1 < stops.length; i++) {
    const from = stops[i]!, to = stops[i + 1]!, mid = (from + to) / 2;
    const first = heights.findIndex((_, k) => k + 1 < heights.length && heights[k + 1]! > mid - size), end = heights.findLastIndex((h, k) => k + 1 < heights.length && h < mid + size);
    if (first < 0 || end < first || (by < 0 && (mid - size < low || mid + size > high))) continue;
    const key = `${first}:${end}`, last = made.at(-1);
    if (last?.key === key && last.to === from) { last.to = to; continue; }
    const near = slices.slice(first, end + 1), joined = near.length === 1 ? near[0]! : keep(by < 0 ? CrossSection.intersection(near) : CrossSection.union(near));
    const shape = keep(keep(joined.offset(by, "Round", 2, 32)).simplify(sorted.length <= 40 ? 0.01 : 0.06));
    if (!shape.isEmpty()) made.push({ from, to, key, shape });
  }
  return keep(Manifold.union(made.map(({ from, to, shape }) => keep(keep(shape.extrude(to - from + 0.002)).translate(0, 0, from - 0.001)))));
}
function inverse(m: ReturnType<typeof onFace>): ReturnType<typeof onFace> {
  const [x, y, z, o] = [0, 4, 8, 12].map((i) => [m[i]!, m[i + 1]!, m[i + 2]!] as Vec3) as [Vec3, Vec3, Vec3, Vec3];
  return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, o), -dot(y, o), -dot(z, o), 1];
}

/** Rounds or bevels edges: outer edges lose material and inner corners get filled. */
function soften(builder: Builder, solid: Manifold, box: Box, spots: Vec3[], size: number, round: boolean): Manifold {
  const mesh = solid.getMesh();
  if (mesh.numProp !== 3) throw new Error("Expected a mesh with positions only");
  const edges = new Edges({ positions: mesh.vertProperties, triangles: mesh.triVerts }), done = new Set<number>();
  const cuts: Manifold[] = [], fills: Manifold[] = [];
  let missing = 0, smallest = size;
  for (const spot of spots) {
    const found = edges.nearest(placeOf(box, spot), 1.5 + across(box) * 0.02);
    if (found < 0) { missing++; continue; }
    if (done.has(found)) continue;
    const edge = edges.follow(found);
    edge.stretches.forEach((i) => done.add(i));
    const { cutter, used } = fitted(builder, solid, tidy(edge), size, round);
    smallest = Math.min(smallest, used);
    (edge.convex ? cuts : fills).push(cutter);
  }
  if (!cuts.length && !fills.length) throw new ModelError("The edge it was on is gone.");
  if (missing) builder.notes.push(`${missing} of the edges for a ${round ? "round" : "bevel"} are gone, so only the others were done.`);
  if (smallest < size * 0.95) builder.notes.push(`${round ? "Rounding" : "A bevel"} of ${fmt(size)} didn't fit one edge, so ${fmt(smallest)} was used there.`);
  const { Manifold } = builder.wasm;
  const filled = fills.length ? builder.keep(Manifold.union([solid, ...fills])) : solid;
  return cuts.length ? builder.keep(Manifold.difference([filled, ...cuts])) : filled;
}

/** Tries smaller sizes until both sides of the new surface land on the part's real faces. */
function fitted(builder: Builder, solid: Manifold, edge: Edge, size: number, round: boolean): { cutter: Manifold; used: number } {
  for (let used = size; used >= Math.min(0.2, size); used *= 0.82) {
    const inside: Vec3[] = [], outside: Vec3[] = [], every = Math.ceil(edge.sides.length / 40), probe = 0.04 + used * 0.03;
    for (let i = 0; i < edge.sides.length; i += every) {
      const from = edge.points[i]!, to = edge.points[(i + 1) % edge.points.length]!, centre = add(from, sub(to, from), 0.5), [a, b] = edge.sides[i]!;
      const cos = dot(a, b), sin = Math.sqrt(Math.max(1e-6, 1 - cos * cos)), d = reach(cos, used, round);
      for (const [along, other] of [[a, b], [b, a]] as const) {
        // `under` points straight off this face, away from the other one.
        const under = unit(sub([along[0] * cos, along[1] * cos, along[2] * cos], other)), touch = add(centre, along, d);
        (edge.convex ? outside : inside).push(add(touch, under, probe / Math.max(sin, 0.3)));
        (edge.convex ? inside : outside).push(add(touch, under, -probe / Math.max(sin, 0.3)));
      }
    }
    const right = solid.windingNumber(inside).filter((w) => w > 0).length + solid.windingNumber(outside).filter((w) => w === 0).length;
    if (right >= 0.94 * (inside.length + outside.length)) return { cutter: sweep(builder, edge, used, round, pastEnds(solid, edge, used, round)), used };
  }
  throw new ModelError(`There isn't room to ${round ? "round" : "bevel"} that edge. Try a smaller size.`);
}

/**
 * How far to carry on past each end of an open edge. Into thin air it goes on, so nothing is left
 * standing beside a slanted end. Where the edge runs into something, it stops there.
 */
function pastEnds(solid: Manifold, { points, sides, closed, convex }: Edge, size: number, round: boolean): [number, number] {
  if (closed || !convex) return [0, 0];
  const ends = ([[0, 1, 0], [points.length - 1, points.length - 2, sides.length - 1]] as const).map(([end, inner, side]) => {
    const way = unit(sub(points[end]!, points[inner]!)), [a, b] = sides[side]!, far = reach(dot(a, b), size, round);
    const blocked = solid.windingNumber([add(points[end]!, way, 0.1), add(points[end]!, way, far * 0.5), add(points[end]!, way, far)]).some((w) => w !== 0);
    return blocked ? 0.02 : far;
  });
  return ends as [number, number];
}

/** How far from the edge the new surface starts. */
const reach = (cos: number, size: number, round: boolean) => (round ? size * Math.sqrt((1 + cos) / Math.max(1e-6, 1 - cos)) : size);

/**
 * Builds the sliver between an edge and its softened surface as one solid: the same small outline
 * is placed at every point along the edge and joined up. Positions are given along the edge's two
 * faces, so the outline follows the edge around corners and curves.
 */
function sweep(builder: Builder, edge: Edge, size: number, round: boolean, past: [number, number]): Manifold {
  const { points, sides, closed, convex } = edge, count = points.length, skin = convex ? 0.1 : 0.25;
  const angles = sides.map(([a, b]) => Math.acos(Math.max(-1, Math.min(1, dot(a, b)))));
  const bend = Math.PI - Math.min(...angles), arc = round ? Math.max(3, Math.min(16, Math.ceil(bend / (2 * Math.acos(1 - Math.min(0.3, 0.02 / size)))))) : 1;
  const rings = points.map((point, i) => {
    const before = sides[closed ? (i + count - 1) % count : Math.max(0, i - 1)]!, after = sides[closed ? i : Math.min(sides.length - 1, i)]!;
    const [a, b] = [0, 1].map((k) => { const mix = unit(add(before[k]!, after[k]!)), s = 1 / Math.max(0.5, dot(mix, after[k]!)); return [mix[0] * s, mix[1] * s, mix[2] * s] as Vec3; }) as [Vec3, Vec3];
    let at = point;
    if (!closed && convex && (i === 0 || i === count - 1)) at = add(point, unit(sub(point, points[i === 0 ? 1 : count - 2]!)), past[i === 0 ? 0 : 1]);
    return section(dot(unit(a), unit(b)), size, round, arc, skin).map(([p, q]) => add(add(at, a, p), b, q));
  });

  const m = rings[0]!.length, triangles: number[] = [], last = closed ? count : count - 1;
  for (let i = 0; i < last; i++) {
    const here = i * m, next = ((i + 1) % count) * m;
    for (let k = 0; k < m; k++) {
      const j = (k + 1) % m;
      triangles.push(here + k, here + j, next + j, here + k, next + j, next + k);
    }
  }
  if (!closed) {
    const cap = builder.wasm.triangulate([section(dot(...sides[0]!), size, round, arc, skin)]);
    for (const [a, b, c] of cap) triangles.push(a, c, b, (count - 1) * m + a, (count - 1) * m + b, (count - 1) * m + c);
  }
  const flat = rings.flat();
  let six = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = [flat[triangles[t]!]!, flat[triangles[t + 1]!]!, flat[triangles[t + 2]!]!], [u, v, w] = [sub(a, flat[0]!), sub(b, flat[0]!), sub(c, flat[0]!)];
    six += u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]);
  }
  if (six < 0) for (let t = 0; t < triangles.length; t += 3) [triangles[t + 1], triangles[t + 2]] = [triangles[t + 2]!, triangles[t + 1]!];
  const { Manifold, Mesh64 } = builder.wasm;
  return builder.keep(new Manifold(new Mesh64({ numProp: 3, vertProperties: new Float64Array(flat.flat()), triVerts: new Uint32Array(triangles) })));
}

/** The sliver's outline, measured along the two faces: a corner just outside, then the new surface. */
function section(cos: number, size: number, round: boolean, arc: number, skin: number): Vec2[] {
  const sin = Math.sqrt(Math.max(1e-6, 1 - cos * cos)), d = reach(cos, size, round), out = skin / sin, corner = out * (cos - 1);
  const surface: Vec2[] = [];
  if (round) {
    const k = size / sin, sweepAngle = Math.PI - Math.acos(Math.max(-1, Math.min(1, cos)));
    for (let i = 0; i <= arc; i++) {
      const t = (i / arc) * sweepAngle, wa = Math.sin(sweepAngle - t) / Math.sin(sweepAngle), wb = Math.sin(t) / Math.sin(sweepAngle);
      surface.push([k + wa * (d - k) - wb * k, k - wa * k + wb * (d - k)]);
    }
  } else surface.push([d, 0], [0, d]);
  return [[corner, corner], [d + out * cos, -out], ...surface, [-out, d + out * cos]];
}
