import type { Manifold } from "manifold-3d";
import { fmt, type Builder } from "./build.ts";
import { STEEP, type Hang } from "./columns.ts";
import { fine, slim, underneath, type Place } from "./critic.ts";
import type { Built } from "./engine.ts";
import { cross, dot, eachTriangle, sub, type Help } from "./supports.ts";

export type Result = "pass" | "warn" | "fail";
export interface Check {
  id: "solid" | "joined" | "size" | "stands" | "bottom" | "walls" | "holes" | "snaps" | "overhangs" | "fits";
  result: Result;
  /** For Claude, with exact places and numbers. People get inPlainWords(). */
  detail: string;
  /** False when the answer is measured by sampling, so it must be worded as an estimate. */
  certain: boolean;
  /** True when it only passes because of the supports or rim we added. */
  helped?: true;
}

/** Every result, for someone who has never 3D printed. */
const PLAIN: Partial<Record<`${Check["id"]} ${Result | "helped"}`, string>> = {
  "solid pass": "It's a closed shape with no gaps.",
  "joined pass": "Nothing is loose.",
  "size pass": "It fits most home 3D printers.",
  "stands pass": "It stands steady while it's being printed.",
  "bottom pass": "The bottom is flat, so it sticks well.",
  "walls pass": "We found no walls that are too thin.",
  "holes pass": "No holes or slits are too small to print.",
  "snaps pass": "Nothing is so slim that it wobbles or snaps easily.",
  "overhangs pass": "Nothing hangs in the air, so it needs no supports.",
  "fits pass": "The pieces have enough room to go together.",
  "stands helped": "It has little to stand on, so we added a thin rim or supports around the bottom. Peel or snap them off after printing.",
  "overhangs helped": "Part of it hangs in the air, so we added supports under it. Snap them off after printing. That side may be a bit rough.",
  "joined fail": "Some bits float on their own and would fall off. They need to be joined up.",
  "size fail": "It's too big for most 3D printers. It needs to be smaller, or made in pieces that fit together.",
  "stands fail": "It would fall over while it's being printed. It needs a flat side to stand on.",
  "walls fail": "Part of it is so thin it would break. It needs to be thicker.",
  "walls warn": "Part of it is thin and could break. Thicker would be safer.",
  "bottom warn": "The bottom isn't flat, so that side comes out rough or needs help to stand. A flat bottom would be better.",
  "holes warn": "A hole or slit is so small that it would close up. It needs to be wider.",
  "snaps fail": "Part of it is so tall and slim that it would bend away while it's being printed. It needs to be thicker or shorter.",
  "snaps warn": "Part of it is tall and slim, so it could snap off easily. Thicker or shorter would be safer.",
  "overhangs warn": "Part of it hangs in the air inside, where nobody could take supports out. It needs a bigger opening, a sloping ceiling, or to be made in two pieces.",
  "fits fail": "Two pieces cut into each other, so they could never go together.",
  "fits warn": "Two pieces fit so tightly that they would get stuck. They need a little more room.",
};
export const inPlainWords = (check: Check): string => PLAIN[`${check.id} ${check.helped ? "helped" : check.result}`] ?? check.detail;

/** What Claude can do about a problem, best way first. */
const FIXES: Record<Check["id"], string> = {
  solid: "Rebuild the shape from simpler solids.",
  joined: "Move the loose bits so they overlap the rest by at least 1 mm, or add something that connects them. If they're meant to be separate things, give them their own piece.",
  size: "Make it smaller, or split it into parts with their own piece that fit together with pegs and holes (0.4 mm gap).",
  stands: "Cut the bottom flat or add a broad foot. Its weight has to be above the part that touches the bed.",
  bottom: "Nothing may go below the broad flat face on z = 0, so shorten or cut off what does. Soften a bottom edge with a 45 degree slope of 1 mm, never with a curve: the edge option does that by itself.",
  walls: "Make that spot at least 1.2 mm thick, better 2.4. If it's lettering or decoration, use bigger, bolder shapes.",
  holes: "Make holes at least 2 mm wide and slits at least 0.5 mm, or leave them out.",
  snaps: "Make it thicker or shorter: a pin needs 4 mm for the first 25 mm of height, and 2 mm more for every 25 mm after that. A cone-shaped foot or a rib also helps. Printed lying down it's about twice as strong, so a separate piece that lies flat works too.",
  overhangs: "Best is a shape that needs no supports: a 45 degree slope or a cone under it, a brace, or a pointed arch in place of a flat ceiling. Splitting it into two pieces that each lie flat works too.",
  fits: "Leave 0.4 mm of room on every side between pieces. To make room for a piece, cut a copy of it that's 0.4 mm bigger all around.",
};
export const fixFor = (check: Check): string => FIXES[check.id];

type V = readonly number[];
type XYZ = [number, number, number];
export interface Pose { label: string; turn: XYZ; down: XYZ }

/** The smallest print area we promise to fit: Slant 3D's limit, and most home printers. */
export const BED = 220;

/** The front of a model faces -y. `down` is the model direction that ends up facing the print bed. */
const POSES: Pose[] = [
  { label: "standing as shown", turn: [0, 0, 0], down: [0, 0, -1] },
  { label: "upside down", turn: [180, 0, 0], down: [0, 0, 1] },
  { label: "lying on its back", turn: [-90, 0, 0], down: [0, 1, 0] },
  { label: "lying on its front", turn: [90, 0, 0], down: [0, -1, 0] },
  { label: "lying on its right side", turn: [0, 90, 0], down: [1, 0, 0] },
  { label: "lying on its left side", turn: [0, -90, 0], down: [-1, 0, 0] },
];

/** Picks which way up a piece prints best: standing by itself first, then little hanging in the air, a broad base, not too tall. */
export function choosePose(piece: Manifold): Pose {
  const centre = centreOfMass(piece);
  const tally = POSES.map(({ down }) => ({
    ...reach(piece, down), base: 0, hanging: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity],
  }));
  eachTriangle(piece, (a, b, c) => {
    const n = cross(sub(b, a), sub(c, a));
    POSES.forEach(({ down }, i) => {
      const facing = dot(n, down) / 2, t = tally[i]!;
      if (facing <= 0 || facing < (Math.hypot(...n) / 2) * STEEP) return;
      if (Math.min(dot(a, down), dot(b, down), dot(c, down)) < t.bed - 0.05) { t.hanging += facing; return; }
      t.base += facing;
      for (const p of [a, b, c]) p.forEach((v, k) => { t.min[k] = Math.min(t.min[k]!, v); t.max[k] = Math.max(t.max[k]!, v); });
    });
  });
  const costs = POSES.map(({ down }, i) => {
    const t = tally[i]!;
    const inside = Math.min(...centre.flatMap((v, k) => (down[k] ? [] : [v - t.min[k]!, t.max[k]! - v])));
    // A rim and supports can come loose, so they only decide what's best when no side is steady by itself.
    const alone = steady({ area: t.base, inside, height: t.height }) === "pass", tips = (t.height / Math.max(inside, 0.2)) * 50;
    return t.hanging + t.height * 2 + Math.max(0, 300 - t.base) * 1.5 + (alone ? 0 : 1e6 + tips) + (i ? 15 : 0);
  });
  return POSES[costs.indexOf(Math.min(...costs))]!;
}

/**
 * Checks one printable piece. Places in the results use the model's own coordinates. `posed` is `onBed`
 * without the filling under its curved edges, so that a bottom drawn too round is still pointed out.
 */
export function checkPiece(builder: Builder, piece: Manifold, pose: Pose, onBed: Manifold, help: Help, partNames: Map<number, string>, place: Place, posed: Manifold): Check[] {
  const standing = stands(builder, onBed, pose, help);
  return [
    { id: "solid", result: "pass", certain: true, detail: "Closed solid with no gaps." },
    joined(builder, piece, partNames),
    size(onBed),
    standing,
    underneath(builder, piece, posed, standing.result === "pass" && !standing.helped, place),
    ...fine(builder, piece),
    slim(builder, onBed, place),
    overhangs(pose, help),
  ];
}

function joined(builder: Builder, piece: Manifold, partNames: Map<number, string>): Check {
  const bodies = piece.decompose().map((body) => builder.keep(body)).filter((body) => body.volume() > 0.01);
  if (bodies.length === 1) return { id: "joined", result: "pass", certain: true, detail: "Everything is joined into one piece." };
  bodies.sort((a, b) => b.volume() - a.volume());
  const loose = bodies.slice(1).map((body) => {
    // A loose body still lists every part, so only count the ones that have triangles in it.
    const { runIndex, runOriginalID } = body.getMesh();
    const names = [...new Set([...runOriginalID].filter((_, i) => runIndex[i + 1]! > runIndex[i]!).map((id) => partNames.get(id)).filter(Boolean))];
    const box = body.boundingBox();
    return `${names.join(" and ") || "a bit"} near (${box.min.map((v, i) => fmt((v + box.max[i]!) / 2)).join(", ")})`;
  });
  return { id: "joined", result: "fail", certain: true, detail: `${bodies.length} separate bodies. Not touching the rest: ${[...new Set(loose)].slice(0, 4).join("; ")}.` };
}

function size(onBed: Manifold): Check {
  const { min, max } = onBed.boundingBox();
  const dims = max.map((v, i) => v - min[i]!);
  const text = dims.map((v) => fmt(Math.round(v * 10) / 10)).join(" x ");
  const ok = dims.every((v) => v <= BED + 0.01);
  return { id: "size", result: ok ? "pass" : "fail", certain: true, detail: ok ? `${text} mm fits the ${BED} mm print area.` : `${text} mm is bigger than the ${BED} mm print area.` };
}

interface Footing { area: number; inside: number; height: number }
/** How much of a piece touches the bed, how far its weight is inside that base, and how tall it is. */
export function footing(builder: Builder, onBed: Manifold, supports: Manifold | null): Footing {
  const own = builder.keep(onBed.slice(0.1)), base = supports ? builder.keep(own.add(builder.keep(supports.slice(0.1)))) : own;
  const [x, y] = centreOfMass(onBed);
  return { area: base.area(), height: onBed.boundingBox().max[2], inside: builder.keep(base.hull()).toPolygons().reduce((d, ring) => Math.max(d, insideBy(ring, x, y)), -Infinity) };
}
/**
 * Something more than ten times as tall as its base is wide gets knocked over by the printer's nozzle. A strip
 * less than 4 mm wide holds on worse, so on that only low things are steady, such as a bar that lies flat.
 */
export const steady = ({ area, inside, height }: Footing): Result => (area < 15 || inside < 0 ? "fail" : area < 60 || height > inside * (inside < 2 ? 6 : 20) ? "warn" : "pass");

function stands(builder: Builder, onBed: Manifold, pose: Pose, help: Help): Check {
  const how = `Printed ${pose.label}`, alone = footing(builder, onBed, null), result = steady(alone), check = { id: "stands", certain: false } as const;
  if (result === "pass") return { ...check, result, detail: `${how}, it has a stable flat base (${Math.round(alone.area)} square mm).` };
  const with_ = help.supports ? footing(builder, onBed, help.supports) : alone;
  if (steady(with_) !== "fail") return { ...check, result: "pass", helped: true, detail: `${how}, it has little to stand on for its height (${Math.round(alone.area)} square mm, ${Math.round(alone.height)} mm tall), so we added ${help.supports ? "supports and " : ""}a thin rim to hold it down.` };
  if (with_.area < 15) return { ...check, result: "fail", detail: `Even at its best angle, only ${fmt(with_.area)} square mm touches the print bed.` };
  return { ...check, result: "fail", detail: `${how}, it would tip over: its weight is ${fmt(-with_.inside)} mm outside the base.` };
}

/** Undersides with nothing below them. columns.ts finds them and supports.ts puts something under them. */
function overhangs(pose: Pose, help: Help): Check {
  const check = { id: "overhangs", certain: false } as const, [first, ...more] = help.hangs;
  if (!first) return { ...check, result: "pass", detail: "Nothing hangs in the air while printing." };
  const place = ({ area, middle, reach }: Hang) => `about ${Math.round(area)} square mm around (${middle.map((v) => fmt(Math.round(v * 10) / 10)).join(", ")})${reach === Infinity ? " that starts in mid-air" : reach >= 5 ? ` that reaches ${Math.round(reach)} mm out` : ""}`;
  const what = `Printed ${pose.label}, this hangs over empty space: ${[first, ...more.slice(0, 2)].map(place).join("; ")}${more.length > 2 ? `; and ${more.length - 2} more` : ""}`;
  if (help.supports && help.reached > 0.9) return { ...check, result: "pass", helped: true, detail: `${what}, so we added supports under it. They're in the download, snap off, and leave that side a bit rough.` };
  return { ...check, result: "warn", detail: `${what}. Some of it is closed in, so supports there could never be taken out. Give it an opening of at least 12 mm, a sloped or pointed ceiling, or make it in two pieces.` };
}

/** Grams per cubic mm of PLA, the most common printing plastic. */
const PLA = 0.00124;
/** With common settings a print is a solid skin, this many mm thick, around an inside that's only partly filled. */
const SKIN = 0.8, INSIDE = 0.15;

/**
 * About how much plastic a solid takes once it's printed, in grams. Going by volume, every hole looks like a
 * saving, but the printer builds a wall around each one, so small holes cost plastic. It's for comparing designs:
 * next to counting layer by layer, as printing apps do, it was at most 11% too high and 7% too low.
 */
export function plasticIn(solid: Manifold): number {
  const volume = solid.volume(), skin = Math.min(volume, solid.surfaceArea() * SKIN);
  return (skin + (volume - skin) * INSIDE) * PLA;
}
const tenths = (grams: number) => Math.round(grams * 10) / 10;
const added = (pieces: Built["pieces"]) => pieces.reduce((sum, { extra }) => sum + (extra?.volume ?? 0), 0) * PLA;
/** Plastic for supports and rims, which people throw away. In grams of PLA. */
export const wasted = (pieces: Built["pieces"]): number => tenths(added(pieces));
/** All the plastic a print takes. Supports count too, or a change that needs more of them would look like a saving. */
export const plasticFor = (pieces: Built["pieces"]): number => tenths(pieces.reduce((sum, { plastic }) => sum + plastic, added(pieces)));
/**
 * About how much plastic a hole right through a slab saves, in cubic mm. `area` and `around` are the hole's own. The
 * wall around it costs extra where the slab is mostly air, and counts for a quarter more, so a hole has to clearly pay.
 */
export function savedByHole(area: number, around: number, thick: number): number {
  const air = Math.max(0, thick - 2 * SKIN) * (1 - INSIDE);
  return area * (thick - air) - 1.25 * around * SKIN * air;
}

/** How far a solid extends in a direction that runs along one axis. */
function reach(solid: Manifold, down: V): { bed: number; height: number } {
  const { min, max } = solid.boundingBox(), axis = down.findIndex((v) => v !== 0);
  return { bed: down[axis]! > 0 ? max[axis]! : -min[axis]!, height: max[axis]! - min[axis]! };
}

function centreOfMass(solid: Manifold): XYZ {
  const sum: XYZ = [0, 0, 0];
  let volume = 0;
  eachTriangle(solid, (a, b, c) => {
    const v = dot(a, cross(b, c)) / 6;
    volume += v;
    for (let i = 0; i < 3; i++) sum[i]! += (v * (a[i]! + b[i]! + c[i]!)) / 4;
  });
  return [sum[0] / volume, sum[1] / volume, sum[2] / volume];
}

/** Distance from a point to the nearest edge of a convex outline: positive inside, negative outside. */
function insideBy(ring: readonly V[], x: number, y: number): number {
  return ring.reduce((least, a, i) => {
    const b = ring[(i + 1) % ring.length]!, ex = b[0]! - a[0]!, ey = b[1]! - a[1]!, l = Math.hypot(ex, ey) || 1;
    return Math.min(least, (ex * (y - a[1]!) - ey * (x - a[0]!)) / l);
  }, Infinity);
}
