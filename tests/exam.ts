import { inPlainWords, fixFor, type Check } from "../src/engine/checks.ts";
import type { Engine, Model, Part } from "../src/engine/engine.ts";

/**
 * The critic's exam: everyday things that print well, and things with one fault on purpose. The
 * right answers come from the print company's own rules and from published print tests (PLAN.md
 * lists them), not from what our code happens to say. So when an answer is wrong, fix the critic
 * and not the exam.
 */
export interface Question {
  name: string;
  parts: Part[];
  /** Every problem the critic has to name, like "walls fail". Empty means it prints fine as it is. */
  finds: string[];
  /** Problems it may name as well, where good makers would disagree. */
  may?: string[];
}

const one = (name: string, code: string, finds: string[] = [], may?: string[]): Question => ({ name, parts: [{ name: "thing", code }], finds, ...(may && { may }) });
const two = (name: string, first: string, second: string, finds: string[] = [], may?: string[]): Question => ({ name, parts: [{ name: "first", piece: "first", code: first }, { name: "second", piece: "second", code: second }], finds, ...(may && { may }) });
export const asModel = ({ name, parts }: Question): Model => ({ name, sliders: {}, parts });

/** What the critic missed, and what it complained about for nothing. */
export function mark(engine: Engine, question: Question): { missed: string[]; wrong: string[]; problems: Check[] } {
  const { finds, may = [] } = question, problems = engine.build(asModel(question)).pieces.flatMap((piece) => piece.checks).filter((check) => check.result !== "pass" || check.helped);
  const said = [...new Set(problems.map(nameOf))], about = (problem: string) => problem.split(" ")[0];
  return { missed: finds.filter((problem) => !said.includes(problem) && !may.some((other) => about(other) === about(problem) && said.includes(other))), wrong: said.filter((problem) => !finds.includes(problem) && !may.includes(problem)), problems };
}
export const nameOf = (check: Check) => `${check.id} ${check.helped ? "helped" : check.result}`;
/** People get plain words, and Claude gets a way to fix it. */
export const wellPut = (check: Check): boolean => inPlainWords(check) !== check.detail && !/\bmm\b|\(|\bbed\b/.test(inPlainWords(check)) && !!fixFor(check);

/** Used while building the critic. */
export const PRACTICE: Question[] = [
  // These print well. Any complaint about them is a false alarm.
  one("coaster", "return cylinder(90, 5, { edge: 1 });"),
  one("pen cup", "return cylinder(80, 100, { edge: 1 }).cut(cylinder(74, 100).move(0, 0, 3));"),
  one("flower pot with sloping sides", "return poly([[0, 0], [30, 0], [52, 60], [49, 60], [28, 3], [0, 3]]).spin();"),
  one("door wedge", "return poly([[0, 0], [110, 0], [110, 28], [0, 4]]).stand(40, { edge: 1.5 });"),
  one("s hook", "return stroke([[-12, 26], [-16, 36], [-8, 44], [2, 38], [0, 20], [2, 2], [12, -4], [20, 4], [16, 14]], 6, { round: 9 }).extrude(8, { edge: 1.5 });"),
  one("napkin ring", "return cylinder(46, 30, { edge: 1 }).cut(cylinder(39, 40).move(0, 0, -1));"),
  one("bookend", "return box(100, 90, 4).add(box(100, 4, 110).move(0, 43, 0), poly([[0, 0], [60, 0], [0, 60]]).stand(5).turn({ z: -90 }).move(0, 43, 2));"),
  one("key tag with a raised name", "return rect(70, 24, { round: 8 }).cut(circle(5).move(-28, 0)).extrude(3, { edge: 0.8 }).add(text(\"MIA\", 12).move(5, 0).extrude(2).move(0, 0, 2.5));"),
  one("block with a pointed tunnel", "return box(80, 30, 50).cut(poly([[-15, -1], [15, -1], [15, 14], [0, 30], [-15, 14]]).stand(40));"),
  one("drawer tray with dividers", "return box(150, 90, 32, { round: 4 }).cut(box(71, 84, 40, { round: 2 }).move(-37.500, 0, 2.4), box(71, 84, 40, { round: 2 }).move(37.500, 0, 2.4));"),
  one("toothbrush holder", "const holes = [-30, -10, 10, 30].map((x) => cylinder(14, 90).move(x, 0, 12)); return box(84, 30, 80, { round: 8, edge: 1.5 }).cut(...holes, ...[-30, -10, 10, 30].map((x) => cylinder(4, 20).move(x, 0, -1)));"),
  one("funnel shaped vase", "return cylinder(24, 60, { d2: 100 }).cut(cylinder(18, 60, { d2: 94 }).move(0, 0, 3));"),
  one("jar label standing up, letters stick out a little", "return box(90, 12, 30, { edge: 1 }).add(text(\"MILK\", 16).stand(3).move(0, -6.500, 15));"),
  one("birdhouse wall with a small window", "return box(60, 60, 4).add(box(60, 4, 50).move(0, 28, 0), box(4, 60, 50).move(28, 0, 0)).cut(box(8, 20, 8).move(0, 28, 20));"),
  one("cone with a pointed tip", "return cylinder(40, 60, { d2: 1 });"),
  one("fat pegs on a board", "return box(90, 30, 6, { edge: 1 }).add(cylinder(10, 26).move(-30, 0, 5), cylinder(10, 26).move(0, 0, 5), cylinder(10, 26).move(30, 0, 5));"),
  one("low wall that's thin but fine", "return box(60, 30, 3).add(box(60, 1.6, 20));"),
  one("small sign with small but bold letters", "return box(60, 20, 3).add(text(\"hello there\", 6).extrude(1.5).move(0, 0, 2.5));"),
  one("wall hook on a plate", "return stroke([[3, 5], [3, 75]], 6, { flat: true }).add(stroke([[3, 20], [38, 14], [46, 30]], 7, { round: 8 })).fillet(5).stand(20, { edge: 1.5 });"),
  one("cookie cutter", "const heart = circle(40).move(-14, 10).add(circle(40).move(14, 10), poly([[-33, 4], [33, 4], [0, -38]])); return heart.grow(1.6).cut(heart).extrude(15).add(heart.grow(5).cut(heart).extrude(3));"),
  one("measuring scoop, a cup on a flat handle", "return cylinder(40, 26).cut(cylinder(35, 30).move(0, 0, 2.5)).add(box(60, 14, 5, { edge: 1.5 }).move(46, 0, 0));"),
  one("thin pole with eight sides, which can lie flat", "return poly([0, 1, 2, 3, 4, 5, 6, 7].map((i) => [3.25 * Math.cos((i + 0.5) * Math.PI / 4), 3.25 * Math.sin((i + 0.5) * Math.PI / 4)])).extrude(150);"),
  two("box and drawer with room to slide", "return box(60, 80, 40).cut(box(54.8, 80, 34.8).move(0, -3, 2.6)).turn({ x: -90 }).turn({ x: 90 });", "return box(54, 76, 34).cut(box(49, 71, 40).move(0, 0, 2.5)).move(0, -4, 3);", [], ["overhangs helped"]),

  // Something hangs in the air.
  one("bottle stopper with a wide collar halfway up", "return cylinder(24, 40).add(cylinder(38, 5).move(0, 0, 18));", ["overhangs helped"]),
  one("ring tree with four arms", "const arm = cylinder(7, 26).turn({ y: 90 }); return cylinder(70, 6).add(cylinder(16, 110), ...[0, 90, 180, 270].map((a) => arm.turn({ z: a }).move(0, 0, 80)));", ["overhangs helped"]),
  one("hanging hook whose tip starts in mid-air", "return cylinder(70, 6).add(rod([[0, 0, 5], [0, 0, 100], [30, 0, 100], [30, 0, 70]], 9, { round: 14 }));", ["overhangs helped"]),
  one("basket with a thin straight handle", "return box(90, 60, 30).cut(box(84, 54, 30).move(0, 0, 3)).add(box(6, 6, 80).move(-42, 0, 0), box(6, 6, 80).move(42, 0, 0), box(90, 6, 6).move(0, 0, 74));", ["overhangs helped"]),
  one("box with a lip that points inwards", "return box(80, 80, 40).cut(box(74, 74, 34).move(0, 0, 3), box(60, 60, 20).move(0, 0, 30));", ["overhangs helped"]),
  one("cake stand", "return cylinder(80, 6).add(cylinder(22, 70), cylinder(150, 6).move(0, 0, 66));", ["overhangs helped"]),
  one("lamp shade with a cone that hangs inside", "return cylinder(100, 70).cut(cylinder(92, 64).move(0, 0, -1)).add(cylinder(2, 22, { d2: 44 }).move(0, 0, 44));", [], []),
  one("wall lantern with a pendant inside", "return cylinder(90, 80).cut(cylinder(82, 80).move(0, 0, 3)).add(box(90, 8, 5).move(0, 0, 75), cylinder(1.5, 26, { d2: 26 }).move(0, 0, 50));", ["overhangs helped"]),
  one("christmas tree of flat bottomed cones", "return cylinder(60, 6).add(cylinder(12, 30), cylinder(70, 32, { d2: 20 }).move(0, 0, 22), cylinder(54, 30, { d2: 12 }).move(0, 0, 46), cylinder(38, 32, { d2: 3 }).move(0, 0, 68));", ["overhangs helped"]),
  one("closed money box", "return box(70, 70, 60).cut(box(64, 64, 54).move(0, 0, 3));", ["overhangs warn"]),

  // So slim that it wobbles or snaps.
  one("earring board with pins like needles", "return box(80, 40, 5).add(...[-30, -10, 10, 30].map((x) => cylinder(2, 60).move(x, 0, 4)));", ["snaps fail"]),
  one("earring board with slim pins", "return box(80, 40, 5).add(...[-30, -10, 10, 30].map((x) => cylinder(3, 32).move(x, 0, 4)));", ["snaps warn"]),
  one("goblet on a thin stem", "return cylinder(60, 4).add(cylinder(5, 80), cylinder(5, 24, { d2: 50 }).move(0, 0, 70), cylinder(50, 40).move(0, 0, 94)).cut(cylinder(4, 23, { d2: 45 }).move(0, 0, 74), cylinder(45, 60).move(0, 0, 96.500));", ["snaps warn"], ["snaps fail", "overhangs helped"]),
  one("tall screen with a flimsy wall", "return box(90, 40, 4).add(box(80, 1.4, 120));", ["snaps warn"]),
  one("flag on a stick", "return cylinder(50, 5).add(cylinder(4, 120), box(40, 4, 25).move(18, 0, 95));", ["snaps warn", "overhangs helped"], ["snaps fail"]),

  // Too fine for the plastic.
  one("box with a paper thin wall", "return box(60, 60, 30).cut(box(58.8, 58.8, 30).move(0, 0, 2));", ["walls fail"], ["snaps warn"]),
  one("small sign with letters like hairs", "return box(60, 20, 3).add(text(\"hello there\", 2.5).extrude(1.5).move(0, 0, 2.5));", ["walls fail"], ["walls warn", "holes warn"]),
  one("brush with bristles as thin as wire", "const pins = []; for (let x = -20; x <= 20; x += 8) for (let y = -8; y <= 8; y += 8) pins.push(cylinder(0.9, 6).move(x, y, 4)); return box(56, 28, 5).add(...pins);", ["walls fail"], ["walls warn"]),
  one("salt shaker top with pinholes", "const holes = []; for (let a = 0; a < 360; a += 60) holes.push(cylinder(1.2, 9).turn({ z: a }).move(9 * Math.cos(a * Math.PI / 180), 9 * Math.sin(a * Math.PI / 180), -1)); return cylinder(40, 4).cut(...holes);", ["holes warn"]),
  one("card holder with a slit like a hair", "return box(80, 20, 20).cut(box(70, 0.25, 14).move(0, 0, 10));", ["holes warn"]),
  one("wall plate with a pinhole from front to back", "return box(60, 40, 6).add(box(60, 5, 60).move(0, 17, 0)).cut(cylinder(1.4, 30).turn({ x: 90 }).move(10, 30, 40));", ["holes warn"]),

  // Trouble at the print bed.
  one("pebble with a big round underside", "return poly([[0, 0], [20, 0], ...arc(20, 12, 12, -90, 90), [0, 24]]).spin();", ["bottom warn"], ["overhangs helped"]),
  one("coat hook whose post pokes through its foot", "return cylinder(70, 6).add(rod([[0, 0, 3], [0, 0, 60]], 9), cylinder(9, 20, { d2: 30 }).move(0, 0, 45));", ["bottom warn"], ["overhangs helped", "stands helped"]),
  one("marble", "return ball(8);", ["stands fail"]),
  one("die that's too small to hold on", "return box(5, 5, 5);", ["stands helped"]),
  one("walking stick", "return cylinder(12, 205);", ["stands helped"], ["snaps warn"]),
  one("thin round pole, which rolls away", "return cylinder(6, 150);", ["stands helped"], ["overhangs helped"]),
  one("very wide shelf", "return box(260, 60, 8);", ["size fail"]),
  one("face with eyes that float", "return cylinder(60, 5).add(ball(6).move(-12, 10, 12), ball(6).move(12, 10, 12));", ["joined fail"], ["overhangs helped"]),

  // Two pieces that don't go together.
  two("lid that cuts into its box", "return box(60, 60, 40).cut(box(55, 55, 40).move(0, 0, 2.5));", "return box(60, 60, 3).add(box(56, 56, 8).cut(box(51, 51, 10).move(0, 0, -1)).move(0, 0, -8)).move(0, 0, 40);", ["fits fail"]),
  two("lid that fits like it's glued", "return box(60, 60, 40).cut(box(55, 55, 40).move(0, 0, 2.5));", "return box(60, 60, 3).add(box(54.9, 54.9, 8).cut(box(50, 50, 10).move(0, 0, -1)).move(0, 0, -8)).move(0, 0, 40);", ["fits warn"]),
];

/**
 * Written after the critic was built and before it had seen any of them. PLAN.md says how it did on
 * the first try. Whatever it got wrong was fixed afterwards, so from then on these only guard it.
 */
export const SURPRISE: Question[] = [
  // These print well, some of them only the right way up.
  one("soap dish with slots", "const slots = [-30, -10, 10, 30].map((x) => box(5, 44, 20).move(x, 0, -1)); return box(110, 75, 18, { round: 10, edge: 1.5 }).cut(box(100, 65, 20, { round: 7 }).move(0, 0, 4), ...slots);"),
  one("six-sided pencil pot", "const hex = (r) => poly([0, 60, 120, 180, 240, 300].map((a) => [r * Math.cos(a * Math.PI / 180), r * Math.sin(a * Math.PI / 180)])); return hex(42).extrude(95, { edge: 1 }).cut(hex(38.5).extrude(95).move(0, 0, 3));"),
  one("plant label", "return poly([[-75, 0], [-50, 9], [70, 9], [70, -9], [-50, -9]]).extrude(3, { edge: 0.6 }).add(text(\"BASIL\", 10).extrude(1.4).move(15, 0, 2.8));"),
  one("egg cup with a waist", "return poly([[0, 0], [24, 0], [24, 3], [10, 19], [10, 22], [25, 42], [25, 48], [22, 48], [22, 43], [7, 23], [0, 23]]).spin();"),
  one("cable clip", "return rect(34, 4).move(0, 2).add(circle(16).move(0, 10)).cut(circle(9).move(0, 10), rect(5, 12).move(0, 18)).extrude(12, { edge: 1 });"),
  one("napkin holder", "return box(130, 50, 5, { edge: 1.5 }).add(box(130, 4, 85).move(0, -20, 0), box(130, 4, 85).move(0, 20, 0));"),
  one("drawer knob", "return cylinder(16, 16).add(cylinder(36, 9, { edge: 2 }).move(0, 0, 14)).cut(cylinder(4, 14).move(0, 0, -1));"),
  one("shelf bracket with a window", "return poly([[0, 0], [100, 0], [0, 100]]).cut(poly([[14, 12], [66, 12], [14, 66]])).stand(20);"),
  one("picture frame with an edge for the glass", "return rect(140, 110, { round: 3 }).cut(rect(100, 70)).extrude(10, { top: 1.5 }).cut(box(108, 78, 7).move(0, 0, -1));"),
  one("little house with a door and windows", "return poly([[-25, 0], [25, 0], [25, 35], [0, 60], [-25, 35]]).stand(40).cut(box(9, 50, 18), box(8, 50, 8).move(-14, 0, 22), box(8, 50, 8).move(14, 0, 22));"),
  one("twisted vase", "return rect(54, 54, { round: 10 }).extrude(110, { twist: 60 }).cut(rect(48, 48, { round: 7 }).extrude(112, { twist: 61 }).move(0, 0, 3));"),
  one("toothpaste squeezer", "return rect(94, 18, { round: 9 }).cut(rect(66, 2.6)).extrude(9, { edge: 1 });"),
  one("bangle", "return cylinder(74, 14, { edge: 2 }).cut(cylinder(64, 20).move(0, 0, -1));"),
  one("bag hook that clips on a table", "return stroke([[0, 0], [45, 0], [45, 40], [0, 40]], 8, { round: 6 }).add(stroke([[45, 8], [70, 4], [74, 18]], 8, { round: 8 })).stand(24, { edge: 1.5 });"),
  one("table for a dolls' house", "return box(80, 60, 5).move(0, 0, 45).add(...[[-34, -24], [34, -24], [-34, 24], [34, 24]].map(([x, y]) => box(8, 8, 46).move(x, y, 0)));"),
  one("hair comb", "const teeth = []; for (let i = 0; i < 28; i++) teeth.push(box(2, 40, 3).move(-55 + i * 4.05, -5, 0)); return box(120, 14, 3).move(0, 20, 0).add(...teeth);"),
  two("jar and a lid with room", "return cylinder(70, 60).cut(cylinder(64, 60).move(0, 0, 3));", "return cylinder(70, 4).add(cylinder(63, 6).cut(cylinder(58, 8).move(0, 0, -1)).move(0, 0, -6)).move(0, 0, 60);"),
  one("block with a name on its underside", "return box(80, 50, 20).add(text(\"HELLO\", 12).extrude(1).flip(\"x\").move(0, 0, -0.9));"),
  one("toy bridge", "return box(100, 30, 40).cut(box(60, 40, 30).move(0, 0, -1));"),
  one("ring cone with a tiny ledge", "return cylinder(50, 4).add(cylinder(20, 60, { d2: 8 }), cylinder(14, 3).move(0, 0, 40));"),
  one("staircase", "return poly([[0, 0], [80, 0], [80, 40], [60, 40], [60, 30], [40, 30], [40, 20], [20, 20], [20, 10], [0, 10]]).stand(30);"),
  one("snowman with a flat bottom", "return ball(50).move(0, 0, 20).add(ball(36).move(0, 0, 52), ball(26).move(0, 0, 76)).cut(box(80, 80, 40).move(0, 0, -40));"),
  one("cup with drain holes", "return cylinder(80, 70).cut(cylinder(74, 70).move(0, 0, 3), ...[0, 72, 144, 216, 288].map((a) => cylinder(4, 10).move(20 * Math.cos(a * Math.PI / 180), 20 * Math.sin(a * Math.PI / 180), -1)));"),
  one("drawer handle on two posts", "return box(110, 12, 8, { edge: 1 }).move(0, 0, 22).add(cylinder(10, 23).move(-40, 0, 0), cylinder(10, 23).move(40, 0, 0)).cut(cylinder(3.5, 16).move(-40, 0, -1), cylinder(3.5, 16).move(40, 0, -1));"),
  one("game pawn", "return cylinder(28, 5, { edge: 1 }).add(cylinder(20, 22, { d2: 9 }).move(0, 0, 4), ball(17).move(0, 0, 32));"),
  one("block with a wide tunnel", "return box(100, 40, 30).cut(box(120, 20, 15).move(0, 0, 8));"),
  one("salad fork", "return rect(16, 90, { round: 6 }).move(0, -45).add(rect(26, 30, { round: 5 }).move(0, 10), ...[-10.5, -3.5, 3.5, 10.5].map((x) => rect(3.4, 40).move(x, 40))).extrude(3.5, { edge: 0.6 });"),

  // Something hangs in the air.
  one("bracelet stand shaped like a T", "return cylinder(90, 8).add(cylinder(18, 120), cylinder(18, 150).turn({ y: 90 }).move(-75, 0, 115));", ["overhangs helped"]),
  one("mug with a square handle", "return cylinder(80, 90).cut(cylinder(72, 90).move(0, 0, 4)).add(stroke([[39, 20], [66, 20], [66, 70], [39, 70]], 9, { round: 8, flat: true }).stand(13));", ["overhangs helped"]),
  one("chair for a dolls' house", "return box(40, 40, 4).move(0, 0, 36).add(...[[-17.5, -17.5], [17.5, -17.5], [-17.5, 17.5], [17.5, 17.5]].map(([x, y]) => box(5, 5, 38).move(x, y, 0)), box(40, 4, 44).move(0, 18, 38));", ["overhangs helped"]),
  one("ring that stands up on a foot", "return cylinder(60, 6).cut(cylinder(50, 8).move(0, 0, -1)).turn({ x: 90 }).move(0, 3, 31).add(box(40, 24, 5));", ["overhangs helped"]),
  one("trophy with two ears", "const ear = stroke([[24, 62], [44, 62], [44, 44], [16, 40]], 6, { round: 8 }).stand(8); return cylinder(40, 8).add(cylinder(10, 30), cylinder(14, 45, { d2: 60 }).move(0, 0, 28), ear, ear.flip(\"x\"));", ["overhangs helped"]),
  one("coil on a disc", "const pts = []; for (let i = 0; i <= 96; i++) { const a = i * Math.PI / 12; pts.push([15 * Math.cos(a), 15 * Math.sin(a), 6 + i * 0.5]); } return cylinder(44, 5).add(rod(pts, 5));", ["overhangs helped"], ["snaps warn"]),
  one("lamp arm that leans out far", "return cylinder(90, 8).add(rod([[0, 0, 6], [0, 0, 110], [80, 0, 140]], 12, { round: 20 }));", ["overhangs helped"], ["stands helped"]),
  one("letters that stand on a foot", "return box(150, 30, 6, { edge: 1.5 }).add(text(\"HOME\", 40).stand(12).move(0, 0, 25));", ["overhangs helped"]),
  one("shallow bowl on a small foot", "return poly([[0, 0], [18, 0], [18, 4], [70, 24], [70, 27], [16, 7], [0, 7]]).spin();", ["overhangs helped"]),
  one("notice on two legs", "return box(100, 40, 4).add(box(4, 4, 64).move(-40, 0, 0), box(4, 4, 64).move(40, 0, 0), box(100, 5, 40).move(0, 0, 60));", ["overhangs helped"], ["snaps warn"]),
  one("round money box with only a coin slot", "return ball(80).cut(ball(68), box(34, 4, 20).move(0, 0, 30)).move(0, 0, 36).cut(box(90, 90, 20).move(0, 0, -20));", ["overhangs warn"], ["bottom warn"]),
  one("bottle with flat shoulders and a narrow neck", "return poly([[0, 0], [30, 0], [30, 60], [8, 60], [8, 80], [5, 80], [5, 57], [27, 57], [27, 3], [0, 3]]).spin();", ["overhangs warn"]),

  // Too slim, too fine or badly placed.
  one("flower on a thin stalk", "return cylinder(50, 6).add(cylinder(4, 140), cylinder(40, 6).move(0, 0, 136));", ["snaps fail", "overhangs helped"], ["snaps warn"]),
  one("rack with skewers", "return box(70, 30, 8).add(...[-20, 0, 20].map((x) => cylinder(2.5, 80).move(x, 0, 6)));", ["snaps fail"]),
  one("two cones tip to tip", "return cylinder(60, 50, { d2: 3 }).add(cylinder(3, 50, { d2: 60 }).move(0, 0, 50));", ["snaps warn"], ["snaps fail", "stands helped"]),
  one("phone shell with walls of 1 mm", "return box(150, 76, 10, { round: 8 }).cut(box(148, 74, 10, { round: 7 }).move(0, 0, 1));", ["walls warn"]),
  one("sheet as thin as card", "return box(100, 80, 0.5);", ["walls fail"]),
  one("air grille with bars like foil", "const cuts = []; for (let i = -9; i <= 9; i++) cuts.push(box(60, 3, 9).move(0, i * 3.6, -1)); return box(80, 76, 4).cut(...cuts);", ["walls fail"]),
  one("vase with walls of 0.9 mm", "return cylinder(60, 90).cut(cylinder(58.2, 90).move(0, 0, 2));", ["walls warn"], ["snaps warn"]),
  one("ruler with raised lines like hairs", "const lines = []; for (let x = -70; x <= 70; x += 5) lines.push(box(0.4, 8, 0.6).move(x, -8, 2.9)); return box(150, 25, 3).add(...lines);", ["walls fail"], ["walls warn"]),
  one("little gear with a hole like a pin", "let g = circle(14); for (let a = 0; a < 360; a += 36) g = g.add(rect(3, 3).move(8, 0).turn(a)); return g.cut(circle(1.5)).extrude(6);", ["holes warn"]),
  one("flower pot with drain holes like needles", "return cylinder(70, 60).cut(cylinder(64, 60).move(0, 0, 3), ...[0, 60, 120, 180, 240, 300].map((a) => cylinder(1, 10).move(18 * Math.cos(a * Math.PI / 180), 18 * Math.sin(a * Math.PI / 180), -1)));", ["holes warn"]),
  one("round ornament with a loop", "return ball(60).add(cylinder(14, 5).cut(cylinder(7, 9).move(0, 0, -1)).turn({ x: 90 }).move(0, 2.5, 34));", ["stands helped", "overhangs helped"], ["bottom warn"]),
  one("word with letters that don't touch", "return text(\"Mini\", 30).extrude(5);", ["joined fail"]),
  one("tray for a big oven", "return box(240, 240, 20).cut(box(234, 234, 20).move(0, 0, 3));", ["size fail"]),
  two("pin that's as wide as its hole", "return box(30, 20, 20).cut(cylinder(8.2, 30).move(0, 0, -1));", "return cylinder(8, 40).move(0, 0, -10);", ["fits warn"], ["stands helped"]),
  two("peg that's longer than its hole", "return box(40, 40, 20).cut(cylinder(10.8, 12).move(0, 0, 10));", "return cylinder(10, 30).move(0, 0, 6);", ["fits fail"]),
];
