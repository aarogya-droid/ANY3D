import { z } from "zod";
import type { Step } from "../engine/steps.ts";
import type { Vec2, Vec3 } from "../engine/vec.ts";

/** What the tools accept. Everything is checked here, so the engine can trust the numbers it gets. */

export const sliderName = z.string().regex(/^[a-z][a-zA-Z0-9]{0,23}$/, "Slider names must look like handleWidth");
export const Slider = z.object({ label: z.string().min(1).max(40), value: z.number(), min: z.number(), max: z.number(), unit: z.enum(["mm", "°", ""]).optional().describe("Default mm. Use an empty text for counts") })
  .refine((s) => s.min < s.max && s.value >= s.min && s.value <= s.max, "A slider's value must be between min and max");
export const partName = z.string().min(1).max(40);
export const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const modelId = z.string().max(20);
export const projectName = z.string().trim().min(1).max(60);
export const folderName = z.string().trim().max(40);

/** Shown to people while Claude works. It isn't saved. */
export const plan = z.string().max(300).optional();

/** The code comes last, so people who watch it being written already see the right name and colour. */
export const Part = z.object({
  name: partName.describe("Plain words, such as: base"),
  piece: partName.optional().describe("Set only when something prints as separate pieces, such as box and lid"),
  color: color.optional().describe("Only for the picture on screen"),
  code: z.string().min(1).max(8000).describe("Body of a function that returns one 3D shape"),
});

const mm = (least: number, most = 300) => z.number().min(least).max(most);
const three = (least: number, most: number) => z.array(z.number().min(least).max(most)).length(3) as unknown as z.ZodType<Vec3>;
const at = three(-0.5, 1.5), axis = z.enum(["x", "y", "z"]), off = z.boolean().optional();
export const Spot = z.object({ at, n: three(-1, 1) });
const Outline = z.discriminatedUnion("type", [
  z.object({ type: z.literal("rectangle"), w: mm(0.5), h: mm(0.5), round: mm(0).optional() }),
  z.object({ type: z.literal("circle"), d: mm(0.5) }),
  z.object({ type: z.literal("slot"), w: mm(0.5), h: mm(0.5) }),
  z.object({ type: z.literal("polygon"), d: mm(0.5), sides: z.number().int().min(3).max(24) }),
  z.object({ type: z.literal("text"), text: z.string().trim().min(1).max(40), h: mm(2, 100) }),
  z.object({ type: z.literal("drawn"), points: z.array(z.array(mm(-300)).length(2) as unknown as z.ZodType<Vec2>).min(3).max(80), smooth: z.boolean().optional() }),
]);

/** Matches Step in steps.ts. The type check below keeps the two the same. */
export const StepInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pull"), on: Spot, shape: Outline, by: mm(-300).refine((v) => v !== 0, "by can't be 0").describe("mm out of the face, or minus to cut in"), through: z.boolean().optional(), turn: z.number().min(-360).max(360).optional(), end: z.number().min(1).max(300).optional().describe("Size at the far end, in percent"), off }),
  z.object({ kind: z.literal("hole"), on: Spot, across: mm(0.5, 100), deep: mm(0.2), head: mm(0, 100).describe("Width of the screw head's cone, or 0"), through: z.boolean().optional(), off }),
  z.object({ kind: z.literal("round"), edges: z.array(at).min(1).max(40), size: mm(0.2, 100), off }),
  z.object({ kind: z.literal("bevel"), edges: z.array(at).min(1).max(40), size: mm(0.2, 100), off }),
  z.object({ kind: z.literal("hollow"), on: Spot.describe("The side to open"), wall: mm(0.4, 50), off }),
  z.object({ kind: z.literal("lighten"), on: Spot.describe("A flat place with the wall to cut through behind it"), size: mm(3, 100).describe("How wide the holes are"), wall: mm(0.8, 50).describe("What stays between the holes"), rim: mm(0.8, 100).describe("What stays along edges, screw holes and things that stand there"), off }),
  z.object({ kind: z.literal("move"), x: mm(-500, 500), y: mm(-500, 500), z: mm(-500, 500), off }),
  z.object({ kind: z.literal("turn"), x: mm(-360, 360), y: mm(-360, 360), z: mm(-360, 360), off }),
  z.object({ kind: z.literal("resize"), x: mm(0.5, 1000), y: mm(0.5, 1000), z: mm(0.5, 1000), mm: z.boolean().optional().describe("true: x, y and z are the part's new size in mm. Otherwise they're percent, 5 or more"), off })
    .refine((step) => step.mm || Math.min(step.x, step.y, step.z) >= 5, "A size in percent must be at least 5"),
  z.object({ kind: z.literal("spin"), on: Spot, points: z.array(z.array(mm(0)).length(2) as unknown as z.ZodType<Vec2>).min(2).max(40).describe("A half outline, spun around a line straight out of the face: [distance from that line, distance out of the face], starting at the face"), smooth: z.boolean().optional(), cut: z.boolean().optional().describe("Cut it into the part instead"), off }),
  z.object({ kind: z.literal("path"), spots: z.array(Spot).min(2).max(20).describe("Places on this part it goes past, in order"), shape: z.discriminatedUnion("type", [z.object({ type: z.literal("circle"), d: mm(0.5, 100) }), z.object({ type: z.literal("rectangle"), w: mm(0.5, 100), h: mm(0.5, 100) })]),
    rise: mm(0).describe("How far it stands off the face on the way, such as 25 for a handle, or how deep a cut dives. 0 follows the face, for a rib or a groove"), bend: mm(0, 150).describe("How wide its bends are"), open: z.boolean().optional().describe("Leave the far end in the air, for a hook"), cut: z.boolean().optional().describe("Cut it out of the part instead, for a cable groove or tunnel"), off }),
  z.object({ kind: z.literal("row"), axis, copies: z.number().int().min(2).max(40), every: mm(-300), off }),
  z.object({ kind: z.literal("ring"), axis, copies: z.number().int().min(2).max(60), angle: mm(-360, 360), around: three(-500, 500), off }),
  z.object({ kind: z.literal("mirror"), axis, at: mm(-500, 500).describe("Where the mirror stands on that axis, in mm"), keep: z.boolean(), off }),
  z.object({ kind: z.literal("cutaway"), part: partName.describe("The part whose shape is cut out of this one"), gap: mm(0, 10), off }),
  z.object({ kind: z.literal("slice"), axis, at: z.number().min(0.01).max(0.99), side: z.union([z.literal(1), z.literal(-1)]), off }),
]);
type Same<A, B> = [A] extends [B] ? true : never;
const _checked: Same<z.infer<typeof StepInput>["kind"], Step["kind"]> & Same<Step["kind"], z.infer<typeof StepInput>["kind"]> = true;
void _checked;
export const Steps = z.array(StepInput).max(40) as unknown as z.ZodType<Step[]>;

/** One change made in the editor. */
export const HandChange = z.discriminatedUnion("do", [
  z.object({ do: z.literal("sliders"), values: z.record(sliderName, z.number()) }),
  z.object({ do: z.literal("steps"), part: partName, steps: Steps }),
  z.object({ do: z.literal("part"), part: partName, name: z.string().trim().min(1).max(40).optional(), color: color.optional(), piece: partName.optional() }),
  z.object({ do: z.literal("remove"), part: partName }),
  z.object({ do: z.literal("copy"), part: partName }),
  z.object({ do: z.literal("split"), part: partName, axis, at: z.number().min(0.01).max(0.99) }),
  z.object({ do: z.literal("add"), shape: z.enum(["block", "cylinder", "ball", "cone"]), x: mm(1), y: mm(1), z: mm(1), to: three(-500, 500), piece: partName.optional() }),
]);
export type HandChange = z.infer<typeof HandChange>;
