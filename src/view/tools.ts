import type { Axis, Outline, Spot, Step } from "../engine/steps.ts";
import type { Vec2, Vec3 } from "../engine/vec.ts";

export type Value = number | string | boolean;
export type Values = Record<string, Value>;
/** One setting of a tool. `more` tucks it away, and `when` only shows it if it matters. */
export type Control = { key: string; label: string; more?: boolean; when?: (v: Values) => boolean } & (
  | { type: "number"; unit: string; min: number; max: number; step: number; value: number }
  | { type: "choice"; options: [value: string, label: string][]; value: string }
  | { type: "switch"; value: boolean }
  | { type: "text"; value: string }
);
/** What someone taps in the 3D picture while the tool is open. */
export type Needs = "face" | "draw" | "spots" | "edges" | "part" | "place" | "points" | "nothing";
export interface Tool { id: string; name: string; cad: string; d: string; hint: string; needs: Needs; controls: Control[]; button?: string }

type More = { more?: boolean; when?: (v: Values) => boolean };
const number = (key: string, label: string, value: number, min: number, max: number, step = 1, unit = "mm", more: More = {}): Control => ({ type: "number", key, label, value, min, max, step, unit, ...more });
const choice = (key: string, label: string, options: [string, string][], more: More = {}): Control => ({ type: "choice", key, label, options, value: options[0]![0], ...more });
const toggle = (key: string, label: string, value: boolean, more: More = {}): Control => ({ type: "switch", key, label, value, ...more });

const AXES: [string, string][] = [["x", "Left-right"], ["y", "Front-back"], ["z", "Up-down"]];
const PULL: Control[] = [
  choice("way", "What to do", [["out", "Pull out"], ["in", "Cut in"]]),
  toggle("through", "All the way through", false, { when: (v) => v.way === "in" }),
  number("by", "How far", 5, 0.2, 300, 1, "mm", { when: (v) => !(v.way === "in" && v.through) }),
  number("turn", "Turn", 0, -180, 180, 5, "°", { more: true }),
  number("end", "Size at the far end", 100, 1, 300, 5, "%", { more: true }),
];
const PLACE: Control[] = [number("right", "Right of the middle", 0, -300, 300, 1), number("up", "Up from the middle", 0, -300, 300, 1)];

const sketch = (id: string, name: string, cad: string, d: string, controls: Control[], hint = "Tap a face to place it. Tap again to move it."): Tool => ({ id, name, cad, d, hint, needs: "face", controls: [...controls, ...PULL, ...PLACE] });
const drawing = (id: string, name: string, cad: string, d: string): Tool => ({ id, name, cad, d, needs: "draw", hint: `Tap points on a face to draw a shape. ${id === "curve" ? "The curve runs through them." : "They're joined with straight lines."}`, controls: PULL });
const solid = (id: string, name: string, cad: string, d: string, controls: Control[]): Tool => ({ id, name, cad, d, needs: "place", hint: "Tap the model to attach it there. Until then it stands beside it, as its own piece.", controls, button: "Add it" });

const ALL = {
  Sketch: [
    sketch("rectangle", "Rectangle", "Rectangle", "M4 7h16v10H4z", [number("w", "Width", 20, 0.5, 300), number("h", "Height", 12, 0.5, 300), number("corner", "Round corners", 0, 0, 100)]),
    sketch("circle", "Circle", "Circle", "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z", [number("d", "Across", 12, 0.5, 300)]),
    sketch("slot", "Slot", "Slot", "M8 8h8a4 4 0 0 1 0 8H8a4 4 0 0 1 0-8z", [number("w", "Length", 20, 0.5, 300), number("h", "Width", 6, 0.5, 300)]),
    sketch("polygon", "Polygon", "Polygon", "M12 3.5 20 8v8l-8 4.5L4 16V8z", [number("sides", "Sides", 6, 3, 24, 1, ""), number("d", "Across", 14, 0.5, 300)]),
    sketch("text", "Text", "Text", "M5 7V5h14v2M12 5v14M9.5 19h5", [{ type: "text", key: "text", label: "Words", value: "Hello" }, number("h", "Letter height", 10, 2, 100)]),
    drawing("line", "Line", "Line", "M4 18 10 6l5 9 5-8M4 18h.01M10 6h.01M15 15h.01M20 7h.01"),
    drawing("curve", "Curve", "Spline", "M3 15c4-12 7-12 9-3s5 9 9-3"),
  ],
  Build: [
    { id: "hole", name: "Screw hole", cad: "Hole", d: "M3 9l9-5 9 5-9 5zM3 9v6l9 5 9-5V9M9.5 9a2.5 1.4 0 1 0 5 0 2.5 1.4 0 0 0-5 0z", hint: "Tap where the screw goes.", needs: "face", controls: [
      number("across", "Hole width", 4.5, 0.5, 100, 0.5), toggle("through", "All the way through", true), number("deep", "How deep", 10, 0.2, 300, 1, "mm", { when: (v) => !v.through }),
      toggle("sunk", "Sink the screw head in", false), number("head", "Head width", 9, 0.5, 100, 0.5, "mm", { when: (v) => !!v.sunk }), ...PLACE] },
    { id: "spin", name: "Spin", cad: "Revolve", d: "M12 3v18M12 6c5 0 6 2 6 4s-3 3-3 5 2 2 2 4h-5M9 6.500C6.500 7 6 8.500 6 10s3 3 3 5-2 2-2 4M3.500 13.500c.5 1 1.500 1.800 3 2.300", hint: "Draw half of a round shape, and it's spun all the way around. Good for knobs, feet and bowls. Tap a face to place it.", needs: "face", controls: [
      choice("way", "What to do", [["out", "Add"], ["in", "Cut in"]]), toggle("smooth", "Smooth curve", true), ...PLACE] },
    { id: "path", name: "Path", cad: "Sweep", d: "M4 20v-9a7 7 0 0 1 14 0v9M8 20v-9a3 3 0 0 1 6 0v9M4 20h4M14 20h4", hint: "Tap two or more places on a part, and a bar runs along them. Good for handles, hooks and cable grooves.", needs: "spots", controls: [
      choice("way", "What to do", [["out", "Add"], ["in", "Cut away"]]), choice("profile", "Shape", [["circle", "Round"], ["rectangle", "Flat"]]),
      number("d", "Thickness", 8, 0.5, 100, 1, "mm", { when: (v) => v.profile === "circle" }), number("w", "Width", 12, 0.5, 100, 1, "mm", { when: (v) => v.profile !== "circle" }), number("h", "Thickness", 4, 0.5, 100, 1, "mm", { when: (v) => v.profile !== "circle" }),
      number("rise", "Off the face", 20, 0, 300, 1, "mm", { when: (v) => v.way === "out" }), number("deep", "Dives in", 0, 0, 300, 1, "mm", { when: (v) => v.way === "in" }),
      number("bend", "Round the bends", 10, 0, 150), toggle("open", "Leave the far end loose", false, { when: (v) => v.way === "out" && Number(v.rise) > 0 })] },
    solid("block", "Block", "Box", "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.500l8 4.500 8-4.500M12 12v9", [number("x", "Width", 20, 1, 300), number("y", "Depth", 20, 1, 300), number("z", "Height", 20, 1, 300)]),
    solid("cylinder", "Cylinder", "Cylinder", "M5 7a7 3 0 1 0 14 0A7 3 0 0 0 5 7zM5 7v10a7 3 0 0 0 14 0V7", [number("x", "Across", 20, 1, 300), number("z", "Height", 20, 1, 300)]),
    solid("ball", "Ball", "Sphere", "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM4 12a8 3 0 0 0 16 0", [number("x", "Across", 20, 1, 300)]),
    solid("cone", "Cone", "Cone", "M5 17 11 4h2l6 13M5 17a7 3 0 0 0 14 0 7 3 0 0 0-14 0z", [number("x", "Across", 20, 1, 300), number("z", "Height", 20, 1, 300)]),
  ],
  Edit: [
    { id: "round", name: "Round", cad: "Fillet", d: "M4 20v-8a8 8 0 0 1 8-8h8", hint: "Tap the edges you want softer, or a face for all of its edges.", needs: "edges", controls: [number("size", "Roundness", 2, 0.2, 100, 0.5)] },
    { id: "bevel", name: "Bevel", cad: "Chamfer", d: "M4 20v-9l7-7h9", hint: "Tap the edges you want cut at an angle, or a face for all of its edges.", needs: "edges", controls: [number("size", "Size", 1, 0.2, 100, 0.5)] },
    { id: "hollow", name: "Hollow", cad: "Shell", d: "M4 4h16v16H4zM8 4v12h8V4", hint: "Tap the side that should be open.", needs: "face", controls: [number("wall", "Wall", 2, 0.4, 50, 0.2)] },
    { id: "lighten", name: "Lighten", cad: "Honeycomb cut", d: "M8 3.500l4 2.300v4.600l-4 2.300-4-2.300V5.800zM16 3.500l4 2.300v4.600l-4 2.300-4-2.300M12 10.400l4 2.300v4.600l-4 2.300-4-2.300v-4.600", hint: "Tap a flat face. Holes go right through the wall behind it, to save plastic. They stay clear of edges, screw holes and other parts, but this part gets weaker.", needs: "face", controls: [number("size", "Hole width", 14, 3, 100), number("wall", "Between holes", 3, 0.8, 50, 0.5), number("rim", "Solid edge", 4, 0.8, 100, 0.5)] },
    { id: "move", name: "Move", cad: "Transform", d: "M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3", hint: "Drag the arrows, or type how far.", needs: "part", controls: AXES.map(([key, label]) => number(key, label, 0, -500, 500)) },
    { id: "turn", name: "Turn", cad: "Rotate", d: "M20 12a8 8 0 1 1-2.500-5.800M20 3v5h-5", hint: "Drag the rings, or type how far.", needs: "part", controls: [number("x", "Tip forward or back", 0, -360, 360, 5, "°"), number("y", "Tip sideways", 0, -360, 360, 5, "°"), number("z", "Spin", 0, -360, 360, 5, "°")] },
    { id: "resize", name: "Resize", cad: "Scale", d: "M4 14v6h6M20 10V4h-6M4 20 20 4", hint: "Type the exact size you want.", needs: "part", controls: [
      ...([["wide", "Wide"], ["deep", "Deep"], ["tall", "Tall"]] as const).map(([key, label]) => number(key, label, 10, 0.5, 1000, 1, "mm", { when: (v) => v.unit === "mm" })),
      number("all", "Size", 100, 5, 1000, 5, "%", { when: (v) => v.unit !== "mm" && !!v.same }), ...AXES.map(([key, label]) => number(key, label, 100, 5, 1000, 5, "%", { when: (v) => v.unit !== "mm" && !v.same })),
      toggle("same", "Keep its proportions", true), choice("unit", "Size in", [["mm", "mm"], ["%", "Percent"]])] },
    { id: "cutaway", name: "Cut away", cad: "Boolean subtract", d: "M4 4h9v7h7v9H4zM16.5 4H20v3.5", hint: "Cuts the shape of another part out of this one, so the two fit together.", needs: "part", controls: [choice("part", "Cut out the shape of", [["", ""]]), number("gap", "Gap around it", 0.3, 0, 10, 0.1)] },
    { id: "split", name: "Split", cad: "Split", d: "M3 12h18M6 4h12v5H6zM6 15h12v5H6z", hint: "Cuts this part into two that print apart.", needs: "part", controls: [choice("axis", "Direction", AXES), number("at", "Where", 50, 1, 99, 5, "%")] },
    { id: "join", name: "Join", cad: "Boolean union", d: "M9 5a5.5 5.5 0 1 0 0 11A5.5 5.5 0 0 0 9 5zM15 8a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z", hint: "Parts that touch and print together come out as one solid object.", needs: "part", controls: [choice("piece", "Print it", [["", ""]])] },
  ],
  Repeat: [
    { id: "row", name: "In a row", cad: "Linear pattern", d: "M3 9h4v6H3zM10 9h4v6h-4zM17 9h4v6h-4z", hint: "Copies this part in a straight line.", needs: "part", controls: [choice("axis", "Direction", AXES), number("copies", "How many", 3, 2, 40, 1, ""), number("every", "One every", 20, -300, 300)] },
    { id: "ring", name: "In a circle", cad: "Circular pattern", d: "M12 3.4a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zM12 17a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zM5.2 10.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zM18.8 10.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z", hint: "Copies this part around a middle. Tap the model to move the middle.", needs: "part", controls: [number("copies", "How many", 6, 2, 60, 1, ""), number("angle", "Around", 360, -360, 360, 15, "°"), choice("axis", "Middle line runs", [["z", "Up-down"], ["x", "Left-right"], ["y", "Front-back"]])] },
    { id: "mirror", name: "Mirror", cad: "Mirror", d: "M12 3v18M9 7 4 17h5zM15 7l5 10h-5z", hint: "Copies this part to the other side of the orange sheet.", needs: "part", controls: [choice("axis", "Direction", AXES), number("at", "Where the sheet stands", 0, -500, 500), toggle("keep", "Keep the original too", true)] },
  ],
  Check: [
    { id: "measure", name: "Measure", cad: "Measure", d: "M3 15 15 3l6 6L9 21zM7 11l2 2M10 8l3 3M13 5l2 2", hint: "Tap two places to see how far apart they are, or one edge to see how long it is.", needs: "points", controls: [] },
    { id: "slice", name: "See inside", cad: "Section view", d: "M4 8l8-4 8 4v8l-8 4-8-4zM2 15 22 9", hint: "Only the picture is cut open. Your model stays whole.", needs: "nothing", controls: [choice("axis", "Direction", AXES), number("at", "Where", 50, 0, 100, 5, "%"), toggle("flip", "Look from the other side", false)] },
    { id: "weight", name: "Weight", cad: "Mass properties", d: "M6.5 9h11L20 20H4zM12 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", hint: "", needs: "nothing", controls: [] },
    { id: "check", name: "Print check", cad: "Print check", d: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM8.5 12l2.5 2.5 4.5-5", hint: "", needs: "nothing", controls: [] },
  ],
} satisfies Record<string, Tool[]>;
export type Group = keyof typeof ALL;
export const TOOLS: Record<Group, Tool[]> = ALL;
export const GROUPS = Object.keys(ALL) as Group[];
export const toolNamed = (id: string): Tool => GROUPS.flatMap((group) => TOOLS[group]).find((tool) => tool.id === id)!;

/** What the half outline of a spun shape looks like before anyone changes it: a knob, or a dish for a cut. */
export const startOutline = (cut: boolean): Vec2[] => (cut ? [[14, 0], [10, 5], [0, 7]] : [[10, 0], [6, 8], [11, 17], [0, 24]]);

export const defaults = (tool: Tool): Values => Object.fromEntries(tool.controls.map((control) => [control.key, control.value]));

/** What someone tapped for the step, next to the numbers they set. */
export interface Aim { on?: Spot | undefined; edges?: Vec3[]; points?: Vec2[]; spots?: Spot[]; around?: Vec3; /** The part's size now, in mm. */ size?: Vec3 | undefined }

export function outlineOf(id: string, v: Values, points: Vec2[] = []): Outline {
  const n = (key: string) => Number(v[key]);
  switch (id) {
    case "rectangle": return { type: "rectangle", w: n("w"), h: n("h"), ...(n("corner") > 0 && { round: n("corner") }) };
    case "circle": return { type: "circle", d: n("d") };
    case "slot": return { type: "slot", w: n("w"), h: n("h") };
    case "polygon": return { type: "polygon", d: n("d"), sides: Math.round(n("sides")) };
    case "text": return { type: "text", text: String(v.text).trim(), h: n("h") };
    default: return { type: "drawn", points, ...(id === "curve" && { smooth: true }) };
  }
}

/** Turns a tool's settings into a step, or says in plain words what's still missing. */
export function makeStep(id: string, v: Values, { on, edges = [], points = [], spots = [], around = [0, 0, 0], size }: Aim): Step | string {
  const n = (key: string) => Number(v[key]), axis = v.axis as Axis, fine = (value: number) => Math.round(value * 1000) / 1000;
  switch (id) {
    case "round": case "bevel": return edges.length ? { kind: id, edges, size: n("size") } : "Tap an edge first.";
    case "hollow": return on ? { kind: "hollow", on, wall: n("wall") } : "Tap the side that should be open.";
    case "lighten": return on ? { kind: "lighten", on, size: n("size"), wall: n("wall"), rim: n("rim") } : "Tap a flat face first.";
    case "hole": return on ? { kind: "hole", on, across: n("across"), deep: n("deep"), head: v.sunk ? n("head") : 0, ...(v.through === true && { through: true }) } : "Tap where the hole goes.";
    case "move": case "turn": return n("x") || n("y") || n("z") ? { kind: id, x: n("x"), y: n("y"), z: n("z") } : id === "move" ? "Drag an arrow or type how far first." : "Drag a ring or type how far first.";
    case "spin": return on ? { kind: "spin", on, points: points.map(([r, up]): Vec2 => [fine(r), fine(up)]), ...(v.smooth === true && { smooth: true }), ...(v.way === "in" && { cut: true }) } : "Tap where it goes.";
    case "path": {
      if (spots.length < 2) return "Tap at least two places on the part.";
      const cut = v.way === "in", rise = cut ? n("deep") : n("rise");
      return { kind: "path", spots, shape: v.profile === "circle" ? { type: "circle", d: n("d") } : { type: "rectangle", w: n("w"), h: n("h") }, rise, bend: n("bend"), ...(cut ? { cut: true } : v.open === true && rise > 0 && { open: true }) };
    }
    case "resize": {
      if (v.unit === "mm") {
        const [x, y, z] = [fine(n("wide")), fine(n("deep")), fine(n("tall"))];
        return size && [x, y, z].every((value, i) => Math.abs(value - size[i]!) < 0.005) ? "Change the size first." : { kind: "resize", x, y, z, mm: true };
      }
      const [x, y, z] = v.same ? [n("all"), n("all"), n("all")] : [n("x"), n("y"), n("z")];
      return x === 100 && y === 100 && z === 100 ? "Change the size first." : { kind: "resize", x, y, z };
    }
    case "row": return n("every") ? { kind: "row", axis, copies: Math.round(n("copies")), every: n("every") } : "Set how far apart the copies are.";
    case "ring": return n("angle") ? { kind: "ring", axis, copies: Math.round(n("copies")), angle: n("angle"), around } : "Set how far around the copies go.";
    case "mirror": return { kind: "mirror", axis, at: n("at"), keep: v.keep === true };
    case "cutaway": return v.part ? { kind: "cutaway", part: String(v.part), gap: n("gap") } : "This needs a second part. Add one, or copy this one.";
    default: {
      if (!on) return "Tap a face first.";
      const shape = outlineOf(id, v, points), cut = v.way === "in";
      if (shape.type === "text" && !shape.text) return "Type a word first.";
      if (shape.type === "drawn" && shape.points.length < 3) return "Tap at least three points.";
      if (shape.type === "drawn") shape.points = shape.points.map(([right, up]): Vec2 => [fine(right), fine(up)]);
      return { kind: "pull", on, shape, by: cut ? -n("by") : n("by"), ...(cut && v.through === true && { through: true }), ...(n("turn") && { turn: n("turn") }), ...(n("end") !== 100 && { end: n("end") }) };
    }
  }
}

/** The other way around: which tool made a step, and with which settings. Splits can't be changed later. */
export function readStep(step: Step): { tool: Tool; values: Values } | null {
  const open = (id: string, values: Values) => { const tool = toolNamed(id); return { tool, values: { ...defaults(tool), ...values } }; };
  switch (step.kind) {
    case "pull": {
      const { shape } = step, { type, ...sizes } = shape;
      const own: Values = type === "drawn" ? {} : (sizes as Values);
      return open(type === "drawn" ? (shape.type === "drawn" && shape.smooth ? "curve" : "line") : type, { ...own, ...(shape.type === "rectangle" && { corner: shape.round ?? 0 }), way: step.by < 0 ? "in" : "out", by: Math.abs(step.by), through: !!step.through, turn: step.turn ?? 0, end: step.end ?? 100 });
    }
    case "hole": return open("hole", { across: step.across, deep: step.deep, through: !!step.through, sunk: step.head > 0, ...(step.head > 0 && { head: step.head }) });
    case "round": case "bevel": return open(step.kind, { size: step.size });
    case "hollow": return open("hollow", { wall: step.wall });
    case "lighten": return open("lighten", { size: step.size, wall: step.wall, rim: step.rim });
    case "move": case "turn": return open(step.kind, { x: step.x, y: step.y, z: step.z });
    case "spin": return open("spin", { way: step.cut ? "in" : "out", smooth: !!step.smooth });
    case "path": return open("path", { way: step.cut ? "in" : "out", profile: step.shape.type, ...(step.shape.type === "circle" ? { d: step.shape.d } : { w: step.shape.w, h: step.shape.h }), [step.cut ? "deep" : "rise"]: step.rise, bend: step.bend, open: !!step.open });
    // Other numbers stay as they were typed, so changing one of them doesn't change the rest.
    case "resize": if (step.mm) return open("resize", { unit: "mm", same: false, wide: step.x, deep: step.y, tall: step.z }); else { const same = step.x === step.y && step.y === step.z; return open("resize", { unit: "%", same, all: step.x, x: step.x, y: step.y, z: step.z }); }
    case "row": return open("row", { axis: step.axis, copies: step.copies, every: step.every });
    case "ring": return open("ring", { axis: step.axis, copies: step.copies, angle: step.angle });
    case "mirror": return open("mirror", { axis: step.axis, at: step.at, keep: step.keep });
    case "cutaway": return open("cutaway", { part: step.part, gap: step.gap });
    case "slice": return null;
  }
}

/** The icon for a step in the list. */
export const stepIcon = (step: Step): string => (readStep(step)?.tool ?? toolNamed("split")).d;
