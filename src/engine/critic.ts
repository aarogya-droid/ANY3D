import type { CrossSection, Manifold, SimplePolygon, Vec2 } from "manifold-3d";
import { fmt, type Builder } from "./build.ts";
import type { Check, Result } from "./checks.ts";
import { cross, eachTriangle, sub } from "./supports.ts";

/**
 * Prints a piece in thought, slice by slice, and looks for what goes wrong on real printers. The
 * numbers come from the print company's own rules, lab tests of printed plastic and how slicing apps
 * judge if something stays up. PLAN.md lists the sources. tests/exam.ts is the critic's exam.
 */

/** Turns a place in printing position back into a place on the model. */
export type Place = (point: number[]) => number[];
const at = (point: number[]) => `(${point.map((v) => fmt(Math.round(v * 10) / 10)).join(", ")})`;

// Too fine to print. All sizes in mm.
const THIN = { fail: 0.8, warn: 1.2, /** For letters and other low details. */ low: 0.6 };
const HOLE = 1.9;
/** Slits up to twice this wide close up. */
const SLIT = 0.18;

// Too slim to stay up.
/** The printer's nozzle pushes sideways with the weight of about 10 grams, in newton. */
const PUSH = 0.1;
/** How stiff PLA is, and how strongly its layers stick together, in newton per square mm. That's about half as strong as the plastic is along a layer. */
const STIFF = 2500, GRIP = 20;
/** A top that moves this far comes out rough, or not at all. */
const WOBBLE = { warn: 0.5, fail: 2 };
/** Whatever snaps with a smaller push than this breaks in normal use: about 300 grams, in newton. */
const FRAGILE = 3;
/** Shorter tips than this may be fragile. */
const TIP = 5;

/** The room two pieces need between them on every side. */
const ROOM = 0.2;

interface Found { result: Result; size: number; detail: string }

/** Looks for walls, pins, holes and slits that are too fine, in slices along all three axes. Places are the model's own. */
export function fine(builder: Builder, piece: Manifold): [walls: Check, holes: Check] {
  let thin: Found | undefined, hole: Found | undefined;
  const blame = (now: Found | undefined, next: Found) => (!now || (next.result === "fail" && now.result === "warn") || (next.result === now.result && next.size > now.size) ? next : now);
  /** What disappears when a slice shrinks by half the limit and grows back: everything thinner than the limit. */
  const lost = (slice: CrossSection, limit: number) => {
    const r = limit / 2 - 0.02, kept = builder.keep(builder.keep(slice.offset(-r, "Miter")).offset(r + 0.03, "Miter"));
    return biggest(builder, builder.keep(slice.subtract(kept)));
  };
  /** Sharp corners always lose a sliver. A real thin wall loses its whole width. */
  const isThin = (slice: CrossSection, limit: number) => lost(slice, limit).area >= limit * 1.5;
  /** Sharp ridges and rounded ends are only thin at the very tip. A real thin wall carries on, about as thin. */
  const carriesOn = (under: CrossSection, over: CrossSection, limit: number) => {
    const [a, b] = [lost(under, limit).area, lost(over, limit).area];
    return Math.min(a, b) >= limit * 1.5 && Math.max(a, b) < Math.min(a, b) * 2;
  };

  for (const axis of ["z", "x", "y"] as const) {
    const turned = axis === "z" ? piece : builder.keep(axis === "x" ? piece.rotate(0, -90, 0) : piece.rotate(90, 0, 0)), box = turned.boundingBox();
    const slices = new Map<number, CrossSection>(), place = ([u, v]: Vec2, w: number) => at(axis === "z" ? [u, v, w] : axis === "x" ? [w, v, -u] : [u, w, -v]);
    const cut = (z: number) => {
      // Curves with fewer points make everything below much quicker.
      if (!slices.has(z)) slices.set(z, builder.keep(builder.keep(turned.slice(z)).simplify(0.02)));
      return slices.get(z)!;
    };
    for (const { z, room } of heights(turned, Math.max(5, Math.min(14, Math.round((box.max[2] - box.min[2]) / 5))))) {
      const slice = cut(z), around = (by: number, is: (other: CrossSection) => boolean) => [is(cut(z - by)), is(cut(z + by))].every(Boolean), low = (is: (other: CrossSection) => boolean) => ![-1.6, 1.6].some((by) => is(cut(z + by)));
      if (slice.isEmpty()) continue;
      const bit = lost(slice, THIN.warn);
      if (bit.area >= THIN.low * 1.5) for (const [limit, result] of [[THIN.fail, "fail"], [THIN.warn, "warn"]] as const) {
        if (!isThin(slice, limit) || !carriesOn(cut(z - room), cut(z + room), limit)) continue;
        // Raised letters and other low details can be finer, because they can't bend or break off.
        if (!low((other) => isThin(other, limit))) thin = blame(thin, { result, size: bit.area, detail: `Something around ${place(bit.middle, z)} is thinner than ${limit} mm.` });
        else if (isThin(slice, THIN.low)) thin = blame(thin, { result: "warn", size: bit.area, detail: `There's a low detail around ${place(bit.middle, z)} that's thinner than ${THIN.low} mm. A printer can't draw lines that fine, so it won't show or falls off.` });
        else continue;
        break;
      }

      for (const body of bodiesOf(builder, slice)) {
        /** Whether another slice has about the same thing in the same place. */
        const goesOn = (most: number) => (other: CrossSection) => bodiesOf(builder, other).some((b) => distance(b.middle, body.middle) < 0.4 && b.area < body.area * most && b.area > body.area / most);
        // A pin loses less than the sliver above, so look at whole bits as well. Pointed tips are thin too, but only at the end.
        const limit = body.area > 0.15 ? [THIN.fail, THIN.warn].find((limit) => body.half * 2 < limit) : undefined;
        if (limit && around(0.45, goesOn(1.3))) thin = blame(thin, { result: limit === THIN.fail ? "fail" : "warn", size: body.area, detail: `Around ${place(body.middle, z)} there's something as thin as a needle: ${fmt(body.half * 2)} mm.` });
        for (const ring of body.rings.length > 1 ? body.rings : []) {
          const one = section([ring]), wide = Math.sqrt((-one.area * 4) / Math.PI);
          if (one.area >= -0.05 || wide >= HOLE || (4 * Math.PI * -one.area) / one.around ** 2 < 0.75) continue;
          // The holes in small letters may close up. They can still be read.
          if (body.area < 40 && [0, 1].some((i) => box.max[i]! - box.min[i]! > 15)) continue;
          if (around(0.45, (other) => bodiesOf(builder, other).some((b) => b.rings.some((r) => { const s = section([r]); return s.area < 0 && distance(s.middle, one.middle) < 0.3; })))) {
            hole = blame(hole, { result: "warn", size: 1 / wide, detail: `The hole around ${place(one.middle, z)} is only ${fmt(wide)} mm wide. Holes under 2 mm close up while printing.` });
          }
        }
      }
      const closed = (slice: CrossSection) => biggest(builder, builder.keep(builder.keep(builder.keep(slice.offset(SLIT, "Miter")).offset(-SLIT - 0.01, "Miter")).subtract(slice)));
      const slit = closed(slice), isShut = (other: CrossSection) => closed(other).area >= 1.2;
      if (slit.area >= 1.2 && around(0.45, isShut) && !low(isShut)) {
        hole = blame(hole, { result: "warn", size: 1, detail: `The slit around ${place(slit.middle, z)} is narrower than 0.4 mm, so its sides melt together while printing.` });
      }
    }
  }
  return [
    { id: "walls", certain: false, result: thin?.result ?? "pass", detail: thin?.detail ?? `No walls or pins thinner than ${THIN.warn} mm found.` },
    { id: "holes", certain: false, result: hole?.result ?? "pass", detail: hole?.detail ?? "No holes or slits so narrow that they'd close up." },
  ];
}

/** One separate area in a slice, and what it stands on. */
interface Level extends Body { z: number; below: Level[]; tip: boolean; bend: [number, number, number] }

/**
 * Follows everything up from the print bed, like a tree, and works out how far the nozzle pushes it
 * aside and how hard someone has to push to snap it. Prints are weakest between their layers.
 */
export function slim(builder: Builder, onBed: Manifold, place: Place): Check {
  const check = { id: "snaps", certain: false } as const, top = onBed.boundingBox().max[2], all: Level[] = [];
  let below: Level[] = [], wobble = { far: 0, tip: undefined as Level | undefined };
  const zs = heights(onBed, Math.max(6, Math.min(70, Math.round(top / 0.5)))).map(({ z }) => z);
  for (const [i, z] of zs.entries()) {
    const bodies = bodiesOf(builder, builder.keep(builder.keep(onBed.slice(z)).simplify(0.02)));
    if (bodies.length > 120) return { ...check, result: "pass", detail: "Too many separate bits to check how strong each one is." };
    const from = i ? (z + zs[i - 1]!) / 2 : 0, to = i + 1 < zs.length ? (z + zs[i + 1]!) / 2 : top;
    const now = bodies.map((body): Level => {
      const on = below.filter((other) => touches(builder, body, other));
      for (const other of on) other.tip = false;
      // Legs that carry something together share the push. What starts in mid-air stands on supports.
      const base = [0, 1, 2].map((k) => (on.length === 1 ? on[0]!.bend[k]! : on.some((o) => !o.bend[k]) ? 0 : on.length ? 1 / on.reduce((sum, o) => sum + 1 / o.bend[k]!, 0) : 0));
      const far = (PUSH / STIFF) * (to * to * base[0]! - 2 * to * base[1]! + base[2]!), soft = (to - from) / Math.max(body.stiff, 1e-4);
      const level: Level = { ...body, z, below: on, tip: true, bend: [base[0]! + soft, base[1]! + soft * z, base[2]! + soft * z * z] };
      if (far > wobble.far) wobble = { far, tip: level };
      return level;
    });
    all.push(...now);
    below = now;
  }

  let weak = { force: Infinity, spot: undefined as Level | undefined, long: 0 };
  for (const tip of all) if (tip.tip) for (const [spot, long] of downFrom(tip)) {
    const force = long < TIP ? Infinity : (GRIP * spot.stiff) / Math.max(spot.half, 1e-4) / long;
    if (force < weak.force) weak = { force, spot, long };
  }
  const where = (spot: Level) => at(place([...spot.middle, spot.z])), wide = (spot: Level) => fmt(Math.round(spot.half * 20) / 10);
  if (wobble.tip && wobble.far > WOBBLE.warn) {
    // The softest spot is what makes it wobble.
    const [spot, long] = downFrom(wobble.tip).reduce((a, b) => (b[1] ** 2 / b[0].stiff > a[1] ** 2 / a[0].stiff ? b : a)), fails = wobble.far > WOBBLE.fail;
    return { ...check, result: fails ? "fail" : "warn", detail: `Around ${where(spot)} it's only ${wide(spot)} mm thick with ${Math.round(long)} mm above that. The nozzle pushes its top ${fmt(Math.round(wobble.far * 10) / 10)} mm aside while printing, so it ${fails ? "won't print" : "comes out rough and may snap"}.` };
  }
  if (weak.spot && weak.force < FRAGILE) return { ...check, result: "warn", detail: `Around ${where(weak.spot)} it's only ${wide(weak.spot)} mm thick with ${Math.round(weak.long)} mm above that. A push of about ${Math.max(10, Math.round((weak.force * 100) / 10) * 10)} grams at the top would snap it, because prints are weakest between their layers.` };
  return { ...check, result: "pass", detail: "Nothing is so slim that it wobbles while printing or snaps with a light push." };
}

/** Everything a tip stands on, from the top down, with how much is above it. Stops where several things carry it together. */
function downFrom(tip: Level): [Level, number][] {
  const chain: [Level, number][] = [];
  for (let spot: Level | undefined = tip; spot; spot = spot.below.length === 1 ? spot.below[0] : undefined) chain.push([spot, tip.z - spot.z]);
  return chain;
}

/** Looks at the underside: does it curl up from the print bed, or does something poke out below a flat bottom? */
export function underneath(builder: Builder, piece: Manifold, onBed: Manifold, stands: boolean, place: Place): Check {
  const check = { id: "bottom", certain: false } as const, low = piece.boundingBox().min[2];
  // As Claude drew it, the piece should stand on a broad flat face.
  const base = builder.keep(piece.slice(low + 0.1)), flat = [...flatFaces(piece, -1)].sort((a, b) => b[1] - a[1])[0];
  if (flat && flat[1] > 200 && flat[0] > low + 0.05 && flat[0] < low + 6 && base.area() < Math.min(60, flat[1] / 4)) {
    const { middle } = section(base.toPolygons());
    return { ...check, result: "warn", detail: `Something pokes out ${fmt(flat[0] - low)} mm below the flat bottom, around ${at([...middle, low])}. So it can't stand on that flat side, which is at z = ${fmt(flat[0])}.` };
  }
  if (stands) {
    const first = builder.keep(onBed.slice(0.1)), next = builder.keep(onBed.slice(1.1));
    const curl = biggest(builder, builder.keep(next.subtract(builder.keep(first.offset(2.5, "Round", 2, 24)))));
    if (curl.area > Math.max(20, next.area() * 0.04)) return { ...check, result: "warn", detail: `The bottom edge around ${at(place([...curl.middle, 0]))} curves up from the print bed so gently that it prints on air and comes out rough.` };
  }
  return { ...check, result: "pass", detail: "The bottom lies flat on the print bed." };
}

/** Whether two pieces are so close that one could be in the other's way. */
const near = (a: Manifold, b: Manifold, room: number) => {
  const [p, q] = [a.boundingBox(), b.boundingBox()];
  return [0, 1, 2].every((k) => p.max[k]! + room >= q.min[k]! && q.max[k]! + room >= p.min[k]!);
};
/** Pieces that are drawn away from all the others, so nobody can tell whether they fit. */
export const apart = (pieces: { name: string; solid: Manifold }[]): string[] => pieces.filter((a) => !pieces.some((b) => b !== a && near(a.solid, b.solid, 1))).map(({ name }) => name);

/** Checks pieces that are shown in place, next to or inside each other. Gives a check for the second one of each pair. */
export function fits(builder: Builder, pieces: { name: string; solid: Manifold }[]): Map<string, Check> {
  const found = new Map<string, Check>(), order = { pass: 0, warn: 1, fail: 2 };
  const shared = (a: Manifold, b: Manifold) => builder.keep(a.intersect(b));
  pieces.forEach((a, i) => pieces.slice(i + 1).forEach((b) => {
    if (found.size > 20 || !near(a.solid, b.solid, ROOM)) return;
    const both = shared(a.solid, b.solid), names = `${a.name} and ${b.name}`;
    let check: Check = { id: "fits", certain: true, result: "pass", detail: `There's room between ${names}.` };
    if (both.volume() > 1) {
      const { min, max } = both.boundingBox();
      check = { id: "fits", certain: true, result: "fail", detail: `${names} cut into each other around ${at(min.map((v, k) => (v + max[k]!) / 2))}, so they can't go together.` };
    } else {
      // Resting on something is fine. Being held from both sides without room isn't.
      const stuck = (["left and right", "front and back", "above and below"] as const).filter((_, k) => [ROOM, -ROOM].every((by) => shared(a.solid, builder.keep(b.solid.translate([0, 1, 2].map((n) => (n === k ? by : 0)) as [number, number, number]))).volume() > 0.5));
      if (stuck.length) check = { ...check, result: "warn", detail: `${names} have less than ${ROOM} mm of room between them (${stuck.join(", ")}), so they get stuck.` };
    }
    const now = found.get(b.name);
    if (!now || order[check.result] > order[now.result]) found.set(b.name, check);
  }));
  return found;
}

// Measuring slices

/** One separate area in a slice: where its middle is, how hard it is to bend, and half its width in the direction it bends most easily. */
interface Body { shape: CrossSection; rings: SimplePolygon[]; area: number; around: number; middle: Vec2; stiff: number; half: number; min: Vec2; max: Vec2 }

const bodies = new WeakMap<CrossSection, Body[]>();
function bodiesOf(builder: Builder, slice: CrossSection): Body[] {
  let found = bodies.get(slice);
  if (!found) bodies.set(slice, (found = slice.decompose().map((shape): Body => {
    const rings = builder.keep(shape).toPolygons(), { min, max } = shape.bounds();
    return { shape, rings, ...section(rings), min, max };
  }).filter(({ area }) => area > 0.01)));
  return found;
}

function section(rings: SimplePolygon[]) {
  let area = 0, around = 0, x = 0, y = 0, xx = 0, yy = 0, xy = 0;
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const [a, b] = ring[i]!, [c, d] = ring[(i + 1) % ring.length]!, w = a * d - c * b;
    area += w / 2; around += Math.hypot(c - a, d - b);
    x += ((a + c) * w) / 6; y += ((b + d) * w) / 6;
    xx += ((a * a + a * c + c * c) * w) / 12; yy += ((b * b + b * d + d * d) * w) / 12; xy += ((a * d + 2 * a * b + 2 * c * d + c * b) * w) / 24;
  }
  x /= area || 1; y /= area || 1;
  xx -= area * x * x; yy -= area * y * y; xy -= area * x * y;
  // It bends most easily in the direction it's narrowest.
  const way = Math.atan2(2 * xy, xx - yy) / 2 + Math.PI / 2, stiff = (xx + yy) / 2 - Math.hypot((xx - yy) / 2, xy);
  const half = rings.reduce((most, ring) => ring.reduce((far, [a, b]) => Math.max(far, Math.abs((a - x) * Math.cos(way) + (b - y) * Math.sin(way))), most), 0);
  return { area, around, middle: [x, y] as Vec2, stiff: Math.max(0, stiff), half };
}

const distance = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function inside(rings: SimplePolygon[], [x, y]: Vec2): boolean {
  let odd = false;
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const [a, b] = ring[i]!, [c, d] = ring[(i + 1) % ring.length]!;
    if (b > y !== d > y && x < a + ((y - b) / (d - b)) * (c - a)) odd = !odd;
  }
  return odd;
}

/** Whether something in one slice rests on something in the slice below it. */
function touches(builder: Builder, a: Body, b: Body): boolean {
  if (a.min[0] > b.max[0] || b.min[0] > a.max[0] || a.min[1] > b.max[1] || b.min[1] > a.max[1]) return false;
  return (inside(a.rings, a.middle) && inside(b.rings, a.middle)) || builder.keep(a.shape.intersect(b.shape)).area() > 0.01;
}

/** The biggest separate area of a shape, and its middle. */
function biggest(builder: Builder, shape: CrossSection): { area: number; middle: Vec2 } {
  if (shape.area() < 0.5) return { area: 0, middle: [0, 0] };
  return bodiesOf(builder, shape).reduce<{ area: number; middle: Vec2 }>((a, b) => (b.area > a.area ? b : a), { area: 0, middle: [0, 0] });
}

/** Heights with flat faces that point up (1), down (-1) or either way (0), and how big those are together. */
function flatFaces(solid: Manifold, way: -1 | 0): Map<number, number> {
  const found = new Map<number, number>();
  eachTriangle(solid, (a, b, c) => {
    const n = cross(sub(b, a), sub(c, a)), size = Math.hypot(...n);
    if ((way ? -n[2]! : Math.abs(n[2]!)) < size * 0.999 || size < 1e-6) return;
    const z = Math.round(a[2]! * 20) / 20;
    found.set(z, (found.get(z) ?? 0) + size / 2);
  });
  return found;
}

/**
 * Where to slice: evenly, and once between flat faces that would all be missed otherwise, such as both
 * sides of a thin plate. `room` is how far up and down to look if something carries on.
 */
function heights(solid: Manifold, count: number): { z: number; room: number }[] {
  const { min, max } = solid.boundingBox(), step = (max[2] - min[2]) / count, even = Array.from({ length: count }, (_, i) => ({ z: min[2] + (i + 0.5) * step, room: 0.3 }));
  const flats = [...flatFaces(solid, 0)].filter(([, area]) => area >= 1).map(([z]) => z).sort((a, b) => a - b);
  const missed = flats.flatMap((z, i) => {
    const next = flats[i + 1];
    return next !== undefined && next - z >= 0.4 && !even.some((e) => e.z > z + 0.35 && e.z < next - 0.35) ? [{ z: (z + next) / 2, room: Math.min(0.3, (next - z) / 2 - 0.05) }] : [];
  });
  return [...even, ...missed.slice(0, 12)].sort((a, b) => a.z - b.z);
}
