import type { Model } from "../src/engine/engine.ts";

/**
 * The step 1 proof: a wall hook for headphones. Every part is one side view with the same width,
 * so it prints lying on its side. That needs no supports and keeps the layers running along the arm.
 */
export const headphoneHook: Model = {
  name: "Headphone hook",
  sliders: {
    width: { label: "Width", value: 34, min: 24, max: 60 },
    reach: { label: "How far it sticks out", value: 52, min: 40, max: 80 },
    thick: { label: "Thickness", value: 7, min: 5, max: 12 },
  },
  parts: [
    {
      name: "wall plate",
      color: "#3d8bd9",
      code: `
const plate = rect(6, 92, { round: 2.9 }).move(3, 46).stand(p.width, { edge: 2 });
const hole = screwHole(4.5, 10, { head: 9 }).turn({ y: 90 });
return plate
  .cut(hole.move(6, 0, 82), hole.move(6, 0, 66))
  .turn({ z: -90 });`,
    },
    {
      name: "arm",
      color: "#f2a03d",
      code: `
// Side view: x is how far out from the wall, y is height.
const r = p.reach, t = p.thick;
const rest = stroke([[4, 34], [r - 20, 28], [r - 8, 30]], t, { round: 40 });
const brace = stroke([[4, 8], [r * 0.5, 28]], t, { round: 10 });
return rest.add(brace).fillet(6).stand(p.width, { edge: 2 }).turn({ z: -90 });`,
    },
    {
      name: "lip",
      color: "#4fb286",
      code: `
const r = p.reach, t = p.thick;
return stroke([[r - 14, 29], [r - 3, 31], [r, 46]], t, { round: 9 })
  .stand(p.width, { edge: 2 }).turn({ z: -90 });`,
    },
  ],
};

/** "a cool holder for my headphones" */
export const headphoneStand: Model = {
  name: "Headphone stand",
  sliders: {
    height: { label: "Height", value: 205, min: 160, max: 215 },
    base: { label: "Base size", value: 112, min: 90, max: 140 },
  },
  parts: [
    { name: "base", code: `return cylinder(p.base, 10, { edge: 3 });` },
    { name: "post", code: `return hull(cylinder(42, 1).move(0, 0, 8), cylinder(24, 1).move(0, 0, p.height - 35));` },
    {
      name: "headband rest",
      code: `
// Flares out from the round post, with a top that curves like a headband and a lip front and back.
const arch = cylinder(190, 90).turn({ x: 90 }).move(0, 45, 30 - 95);
const seat = hull(cylinder(26, 1), box(48, 66, 6, { round: 10 }).move(0, 0, 25)).overlap(arch);
const lip = rect(40, 9, { round: 4 }).move(0, 4.5).stand(6, { edge: 2 });
return seat.add(lip.move(0, 29.5, 25), lip.move(0, -29.5, 25)).move(0, 0, p.height - 36);`,
    },
  ],
};

/** "something to keep my cables tidy" */
export const cableTidy: Model = {
  name: "Cable tidy",
  sliders: {
    slots: { label: "Number of cables", value: 5, min: 2, max: 9, unit: "" },
    cable: { label: "Cable thickness", value: 6, min: 4, max: 10 },
  },
  parts: [
    {
      name: "cable comb",
      code: `
const gap = p.cable + 10;
let face = rect(p.slots * gap + 6, 20, { round: 5 }).move(0, 10);
for (let i = 0; i < p.slots; i++) {
  const x = (i - (p.slots - 1) / 2) * gap;
  face = face.cut(circle(p.cable).move(x, 10), rect(p.cable * 0.65, 12).move(x, 16));
}
return face.round(1.2).stand(24, { edge: 1.5 });`,
    },
  ],
};

/** "a little sign with my dog's name" */
export const dogSign: Model = {
  name: "Dog name sign",
  sliders: { letters: { label: "Letter height", value: 18, min: 12, max: 24 } },
  parts: [
    { name: "plate", code: `return rect(150, 48, { round: 12 }).cut(circle(4).move(64, 17), circle(4).move(-64, 17)).extrude(3.2, { edge: 1 });` },
    { name: "name", code: `return text("Biscuit", p.letters).move(14, -2).extrude(4).move(0, 0, 1.6);` },
    {
      name: "paw",
      code: `
const toes = [[-8, 5], [-3, 10], [3, 10], [8, 5]].map(([x, y]) => circle(5.4).move(x, y));
return circle(13).add(...toes).move(-52, -6).extrude(4).move(0, 0, 1.6);`,
    },
  ],
};

/** "a box for my dice" */
export const diceBox: Model = {
  name: "Dice box",
  sliders: {
    inside: { label: "Inside width", value: 70, min: 40, max: 140 },
    height: { label: "Inside height", value: 34, min: 20, max: 80 },
  },
  parts: [
    {
      name: "box",
      piece: "box",
      code: `
const o = p.inside + 5;
return box(o, o, p.height + 2.4, { round: 10, bottom: 1 })
  .cut(box(p.inside, p.inside, p.height + 1, { round: 7.5 }).move(0, 0, 2.4));`,
    },
    {
      name: "lid",
      piece: "lid",
      code: `
const o = p.inside + 5, fit = p.inside - 0.6;
const rim = rect(fit, fit, { round: 7.2 }).cut(rect(fit - 5, fit - 5, { round: 4.7 })).extrude(6).move(0, 0, -5);
const s = p.inside * 0.26;
const pips = [[0, 0], [s, s], [s, -s], [-s, s], [-s, -s]].map(([x, y]) => cylinder(p.inside * 0.14, 3).move(x, y, 2.8));
return box(o, o, 4, { round: 10, edge: 1.2 }).add(rim).cut(...pips).move(0, 0, p.height + 2.4);`,
    },
  ],
};

/** "a thing to hold my phone while I cook" */
export const phoneStand: Model = {
  name: "Kitchen phone stand",
  sliders: {
    width: { label: "Width", value: 74, min: 50, max: 110 },
    lean: { label: "Lean back", value: 32, min: 18, max: 50 },
  },
  parts: [
    {
      name: "stand",
      code: `
// Side view: x is towards you, y is up.
const rest = stroke([[72, 22], [74, 2.5], [50, 2.5], [50 - p.lean, 96]], 5, { round: 4 });
const foot = stroke([[74, 2.5], [2.5, 2.5], [50 - p.lean * 0.65, 62]], 5, { round: 3 });
const cable = cylinder(11, 20).turn({ y: 90 }).move(64, 0, 12.5);
return rest.add(foot).fillet(4).stand(p.width, { edge: 1.5 }).cut(cable).turn({ z: -90 });`,
    },
  ],
};