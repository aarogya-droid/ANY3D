import type { Mesh } from "../engine/engine.ts";
import { fromBase64, unpackMesh } from "../engine/files.ts";
import { frame, pathRings, placements, spotIn, stepName, type Axis, type Spot, type Step, type Stop } from "../engine/steps.ts";
import { add, distance, dot, sub, type Box, type Vec2, type Vec3 } from "../engine/vec.ts";
import type { HandChange } from "../server/schema.ts";
import { lineSizes, profilePad } from "./drawing.ts";
import { app, askClaude, call, can, device, go, host, IN_CHAT, isFull, reportDevice, tellClaude, wordsOf } from "./host.ts";
import { holePreview, pathPreview, shapePreview, sheet, sketchPreview, spinPreview, supportsPreview } from "./previews.ts";
import { ModelScene, type Direction, type Hit } from "./scene.ts";
import type { FilePiece, Price, Shown, ShownPart } from "./shown.ts";
import { defaults, GROUPS, makeStep, outlineOf, readStep, startOutline, stepIcon, toolNamed, TOOLS, type Control, type Group, type Tool, type Values } from "./tools.ts";
import { $, appear, button, controlRow, fill, h, icon, iconButton, ICONS, pieceName, sized, type Child } from "./ui.ts";

/** A tool that's open, with its settings and what has been tapped for it so far. */
interface Active {
  tool: Tool; values: Values; part: string | null;
  /** Set when changing a step that's already on the part. */
  step?: number;
  /** The tapped face. Its middle is where "right" and "up" count from. A drawing starts at `start`, counted from there too. */
  place?: { part: number; triangle: number; middle: Vec3; n: Vec3; start?: Vec2 } | undefined;
  edges: { anchor: Vec3; stretches: number[] }[];
  /** A drawing on a face, or the half outline of a spun shape. */
  points: Vec2[];
  /** The places a path goes past. */
  route: Stop[];
  taps: Vec3[];
  edgeLength?: number | undefined;
  around?: Vec3;
}

/** The print check lists what needs attention first. */
const ORDER = { fail: 0, warn: 1, pass: 3 };
const VERDICT = { pass: "Ready to print", warn: "Printable, with a warning", fail: "Not printable yet" };
const MARK = { pass: ICONS.good, warn: ICONS.care, fail: ICONS.bad };
const COLORS: [string, string][] = [["Silver", "#c3c5ca"], ["Graphite", "#6d6e73"], ["White", "#eeeeef"], ["Blue", "#5b93dd"], ["Green", "#6fa57f"]];
/** Grams per cubic mm of PLA, the most common printing plastic. */
const PLA = 0.00124;
const OWN = "*own";
const AXES = ["x", "y", "z"] as const;

let watched = false, shown: Shown | undefined, scene: ModelScene | undefined, active: Active | undefined, lastHit: Hit | undefined;
/** The side panel shows Download or Price in place of the settings when one of them is open. */
let drawer: "" | "files" | "price" = "";
let group: Group = "Sketch", tab: "edit" | "tree" = "edit", busy = false, note = "", moreOpen = false, historyOpen = false;
/** `retry` is a format that couldn't be saved the usual way, which can go to a folder instead. */
const hidden = new Set<string>(), files = { status: "", link: "", retry: "", only: false, supports: true };
/** The price of the version `of`, and what the person answered about it. */
const price = { of: "", busy: false, error: "", got: null as Price | null, score: 0, thanks: "" };
/** The supports of the version on screen. They're only loaded when someone looks at them. */
const supports: { show: boolean; of: string; mesh?: Mesh | undefined } = { show: true, of: "" };
const say = (v: number) => String(Math.round(v * 10) / 10);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const indexOf = (name: string | null | undefined) => shown?.parts.findIndex((part) => part.name === name) ?? -1;
const partNamed = (name: string | null | undefined): ShownPart | undefined => shown?.parts[indexOf(name)];
const wholeBox = (): Box => shown!.parts.map((part) => part.box).reduce((all, box) => ({ min: all.min.map((v, i) => Math.min(v, box.min[i]!)) as Vec3, max: all.max.map((v, i) => Math.max(v, box.max[i]!)) as Vec3 }));
const middleOf = (box: Box) => add(box.min, sub(box.max, box.min), 0.5), sizeOf = (box: Box) => sub(box.max, box.min);
export const isOpen = () => !!shown;
const hasSupports = () => !!shown?.pieces.some((piece) => piece.extra > 0);

// Loading

export function cover(message: string, state: "wait" | "stopped" = "stopped", retry?: () => void): void {
  clearTimeout(slow);
  $("stage").dataset.state = state;
  fill($("cover"), h("p", { role: "status" }, message), retry && button("Try again", retry));
  // A big design can keep people waiting for minutes, and a screen that never changes looks broken.
  if (state === "wait") slow = window.setTimeout(() => {
    if ($("stage").dataset.state === "wait") $("cover").append(h("p", { class: "soft" }, "Still going. A detailed design can take several minutes. It opens here when Baldwin finishes this step."));
  }, 8000);
}
let slow = 0;

/** The 3D picture, also when there's no model yet. Undefined when this device can't do 3D. */
export function stage(): ModelScene | undefined {
  try {
    scene ??= makeScene();
    device.webgl = true;
  } catch (error) {
    console.error(error);
    device.webgl = false;
  }
  $("canvas").hidden = !scene;
  return scene;
}

/** While people watch Claude build, live.ts has the screen and nothing can be changed. */
export function watching(on: boolean): void {
  watched = on;
  if (on) { $("editor").dataset.live = ""; $("stage").dataset.state = "live"; } else delete $("editor").dataset.live;
  drawAll();
}

/** An empty page: only the grid, with the box to type in over it. Without 3D it's just the box. */
export function blank(on: boolean): void {
  const page = $("editor").dataset;
  if (!on) {
    if ("ask" in page) scene?.stage(null);
    delete page.ask;
    return;
  }
  clearTimeout(slow);
  stage()?.empty();
  $("still").hidden = true;
  $("stage").dataset.state = "blank";
  page.ask = "";
}

/** Whether someone is in the middle of a change, so the screen shouldn't switch to something else under their hands. */
export const inUse = (): boolean => busy || !!active || !!drawer;

/** Claude made a newer version, seen elsewhere. This one stays, with a button to open the new one. */
export function outdated(): void {
  if (!shown) return;
  shown.current = false;
  drawAll();
}

/** Opens a model that was loaded already, right where the picture is now. */
export async function take(next: Shown, mesh: Mesh): Promise<void> {
  await load(next, true, mesh);
  inform();
  void reportDevice();
}

/** Big shapes come in pieces. */
export async function meshOf({ model_id, version, mesh, chunks }: Shown): Promise<Mesh> {
  let packed = mesh;
  for (let chunk = 1; chunk < chunks; chunk++) packed += (await call<{ mesh: string }>("get_mesh", { model_id, version, chunk })).mesh;
  return unpackMesh(fromBase64(packed));
}
export async function supportsOf({ model_id, version }: Shown): Promise<Mesh> {
  const ask = (chunk: number) => call<{ mesh: string; chunks: number }>("get_mesh", { model_id, version, chunk, what: "supports" });
  const first = await ask(0);
  let packed = first.mesh;
  for (let chunk = 1; chunk < first.chunks; chunk++) packed += (await ask(chunk)).mesh;
  return unpackMesh(fromBase64(packed));
}

export async function open(which: { model_id: string; version?: number }): Promise<void> {
  cover("Setting up the 3D view…", "wait");
  try {
    await load(await call<Shown>("open_view", which), false);
  } catch (error) {
    console.error(error);
    return cover(wordsOf(error, "The model didn't load."), "stopped", () => void open(which));
  }
  inform();
  void reportDevice();
}

export function forget(): void {
  stop();
  shown = lastHit = undefined;
  hidden.clear();
  drawAll();
}

async function load(next: Shown, keepView: boolean, ready?: Mesh): Promise<void> {
  const mesh = ready ?? (await meshOf(next));
  if (shown?.model_id !== next.model_id) { drawer = ""; hidden.clear(); Object.assign(files, { status: "", link: "", retry: "", only: false, supports: true }); }
  shown = next;
  lastHit = undefined;
  const first = $("stage").dataset.state !== "ready";
  stage()?.show(mesh, next.parts.map((part) => part.color), keepView);
  if (first) appear([$("canvas")]);
  $("canvas").setAttribute("aria-label", `3D model of ${next.name}. Parts are also listed as buttons.`);
  $("still").hidden = !!scene || !$<HTMLImageElement>("still").src;
  $("stage").dataset.state = "ready";
  drawAll();
}

function makeScene(): ModelScene {
  const canvas = $<HTMLCanvasElement>("canvas"), made = new ModelScene(canvas, tapped);
  made.setFullscreen(isFull());
  canvas.addEventListener("webglcontextlost", () => {
    made.dispose();
    scene = undefined;
    canvas.replaceWith(canvas.cloneNode());
    cover("3D was paused to save memory.", "stopped", () => shown && void open({ model_id: shown.model_id }));
  }, { once: true });
  return made;
}

export function setFullscreen(on: boolean): void {
  scene?.setFullscreen(on);
  if (!on) stop();
  drawAll();
}

/** A note Claude can read with the next message, so "this part" and "here" make sense. */
function inform(): void {
  if (!shown) return;
  const sizes = Object.values(shown.sliders).map((slider) => `${slider.label} ${slider.value}`).join(", ");
  const spot = shown.selected && lastHit ? ` at (${lastHit.point.map(say).join(", ")}) mm${lastHit.edge >= 0 ? ", on an edge" : ""}` : "";
  tellClaude(`In the 3D editor: ${shown.name}, model_id ${shown.model_id}, version ${shown.version}. ${shown.selected ? `The person tapped the part "${shown.selected}"${spot}.` : "No part is tapped."}${sizes && ` Sizes: ${sizes}.`} get_model has the details.`);
}

// Making changes

async function save(work: () => Promise<Shown>): Promise<boolean> {
  if (busy || !shown) return false;
  busy = true;
  $("editor").dataset.busy = "";
  note = "";
  try {
    const next = await work();
    stop();
    await load(next, true);
    inform();
    return true;
  } catch (error) {
    note = wordsOf(error, "That didn't work. Try again.");
    drawSide();
    return false;
  } finally {
    busy = false;
    delete $("editor").dataset.busy;
  }
}
const change = (what: HandChange) => save(() => call<Shown>("edit_by_hand", { model_id: shown!.model_id, version: shown!.version, change: what }));
const goTo = (to: number | null) => { if (to !== null && shown?.current && to !== shown.version) void save(() => call<Shown>("go_to_version", { model_id: shown!.model_id, version: shown!.version, to })); };

let wanted: Record<string, number> = {}, timer = 0;
/** Waits a moment, so dragging a slider makes one new version and not twenty. */
function resizeSoon(name: string, value: number): void {
  wanted[name] = value;
  clearTimeout(timer);
  timer = window.setTimeout(async () => {
    if (busy) return resizeSoon(name, value);
    const values = wanted;
    wanted = {};
    await change({ do: "sliders", values });
  }, 300);
}

function apply(): void {
  if (!active || busy) return;
  const made = changeFor(active);
  if (typeof made === "string") { note = made; return drawSide(); }
  void change(made);
}

/** Turns the open tool into a change for the server, or says what's still missing. */
function changeFor({ tool, values, part: name, step: index, ...now }: Active): HandChange | string {
  if (tool.needs === "place") {
    const { size, to } = standing(active!), place = now.place;
    return { do: "add", shape: tool.id as "block", x: size[0], y: size[1], z: size[2], to, ...(place && { piece: shown!.parts[place.part]!.piece }) };
  }
  const part = partNamed(name);
  if (!part) return tool.needs === "part" ? "Tap the part you want to change." : tool.needs === "edges" ? "Tap an edge first." : tool.needs === "spots" ? "Tap at least two places on the part." : "Tap a face first.";
  if (tool.id === "split") return { do: "split", part: part.name, axis: values.axis as Axis, at: Number(values.at) / 100 };
  if (tool.id === "join") return values.piece ? { do: "part", part: part.name, piece: values.piece === OWN ? part.name : String(values.piece) } : "This needs a second part. Add one, or copy this one.";
  const old = index === undefined ? undefined : part.steps[index];
  const made = makeStep(tool.id, values, {
    on: now.place ? spotOf(active!) : old && "on" in old ? old.on : undefined,
    edges: [...(old && "edges" in old ? old.edges : []), ...now.edges.map((edge) => edge.anchor)],
    points: now.points,
    spots: now.route.length ? now.route.map(({ point, n }) => ({ at: spotIn(part.box, point), n: tidyWay(n) })) : old?.kind === "path" ? old.spots : [],
    size: old ? undefined : sizeOf(part.box),
    around: now.around ?? (old?.kind === "ring" ? old.around : middleOf(wholeBox())),
  });
  if (typeof made === "string") return made;
  const steps = old ? part.steps.map((step, i): Step => (i === index ? { ...made, ...(old.off && { off: true }) } : step)) : [...part.steps, made];
  return { do: "steps", part: part.name, steps };
}

/** The middle of what's being placed, on the tapped face. */
function pointOf({ place, values }: Active): Vec3 {
  const { x, y } = frame(place!.n), [right, up] = place!.start ?? [Number(values.right ?? 0), Number(values.up ?? 0)];
  return add(add(place!.middle, x, right), y, up);
}
function spotOf(now: Active): Spot {
  return { at: spotIn(shown!.parts[now.place!.part]!.box, pointOf(now)), n: tidyWay(now.place!.n) };
}
const tidyWay = (n: Vec3) => n.map((v) => Math.max(-1, Math.min(1, Math.round(v * 1e6) / 1e6))) as Vec3;

/** Size of a new shape and where the middle of its underside goes. */
function standing({ values, place }: Active): { size: Vec3; to: Vec3 } {
  const x = Number(values.x), size: Vec3 = [x, Number(values.y ?? x), Number(values.z ?? x)], box = wholeBox();
  if (!place) return { size, to: [Math.ceil(box.max[0] + size[0] / 2 + 5), Math.round(middleOf(box)[1]), box.min[2]] };
  // Half a mm goes into the face, so the two join instead of only touching.
  const { middle, n } = place, reach = Math.abs(n[0]) * size[0] / 2 + Math.abs(n[1]) * size[1] / 2 + Math.abs(n[2]) * size[2] / 2 - 0.5;
  const centre = add(middle, n, reach);
  return { size, to: [centre[0], centre[1], centre[2] - size[2] / 2].map((v) => Math.round(v * 100) / 100) as Vec3 };
}

// Tapping

function tapped(hit: Hit | null, at: { x: number; y: number }): void {
  if (!shown || !scene || watched) return;
  note = "";
  if (active && aim(active, hit, at)) { drawSide(); drawExtras(); return; }
  choose(hit ? shown.parts[hit.part]!.name : null, hit ?? undefined);
}

/** Gives a tap to the open tool. False means the tap should just pick a part. */
function aim(now: Active, hit: Hit | null, at: { x: number; y: number }): boolean {
  const { needs, id } = now.tool, name = hit ? shown!.parts[hit.part]!.name : null;
  if (needs === "nothing") return false;
  if (needs === "part") {
    if (id === "ring" && hit && now.part) { now.around = hit.point.map((v) => Math.round(v * 2) / 2) as Vec3; return true; }
    return now.step !== undefined || !hit;
  }
  if (needs === "draw" && now.place) {
    const { n } = now.place, middle = pointOf(now), spot = scene!.onPlane(at, middle, n), { x, y } = frame(n);
    if (!spot || now.points.length >= 80) return true;
    const point: Vec2 = [Math.round(dot(sub(spot, middle), x) * 2) / 2, Math.round(dot(sub(spot, middle), y) * 2) / 2], last = now.points.at(-1);
    if (!last || last[0] !== point[0] || last[1] !== point[1]) now.points.push(point);
    return true;
  }
  if (!hit) return true;
  if (now.step !== undefined && name !== now.part) { note = `This step belongs to the ${now.part}. Tap that part.`; return true; }
  if (needs === "points") {
    const edges = scene!.edges, near = hit.edge >= 0 ? edges.stretches[hit.edge]! : null, corners = near ? [edges.point(near.a), edges.point(near.b)] : [];
    const corner = corners.sort((a, b) => distance(a, hit.point) - distance(b, hit.point)).find((spot) => distance(spot, hit.point) < scene!.pixel(spot) * 12);
    if (now.taps.length === 2) now.taps = [];
    now.taps.push(corner ?? hit.point);
    now.edgeLength = near && now.taps.length === 1 ? lengthOf(edges.follow(hit.edge)) : undefined;
    return true;
  }
  if (needs === "spots") {
    if (now.route.length && now.part !== name) { note = `Keep the whole path on the ${now.part}, or start over.`; return true; }
    now.part = name;
    const { middle, n, x, y, right, up } = faceAt(hit), point = add(add(middle, x, right), y, up);
    if (now.route.length < 20 && !now.route.some((stop) => distance(stop.point, point) < 1)) now.route.push({ point, n });
    return true;
  }
  if (now.part !== name) { now.edges = []; now.part = name; }
  if (needs === "edges") {
    const edges = scene!.edges;
    const starts = hit.edge >= 0 ? [hit.edge] : edges.around(hit.triangle);
    if (!starts.length) { note = "The edges here are already soft. Tap a sharp one."; return true; }
    for (const start of starts) {
      const had = now.edges.findIndex((edge) => edge.stretches.includes(start));
      if (had >= 0) { if (hit.edge >= 0) now.edges.splice(had, 1); continue; }
      if (now.edges.length >= 40) break;
      const { a, b } = edges.stretches[start]!;
      now.edges.push({ anchor: spotIn(shown!.parts[hit.part]!.box, add(edges.point(a), sub(edges.point(b), edges.point(a)), 0.5)), stretches: edges.follow(start).stretches });
    }
    return true;
  }
  place(now, hit);
  return true;
}

/** The face someone tapped, and where on it the tap was, counting from its middle. */
function faceAt(hit: Hit): { middle: Vec3; n: Vec3; x: Vec3; y: Vec3; right: number; up: number } {
  const edges = scene!.edges, n = edges.normal(hit.triangle), { x, y } = frame(n), face = edges.face(hit.triangle);
  const { triangles } = scene!.shape, low: Vec2 = [Infinity, Infinity], high: Vec2 = [-Infinity, -Infinity];
  for (const t of face) for (let i = t * 3; i < t * 3 + 3; i++) {
    const away = sub(edges.point(triangles[i]!), hit.point), spot: Vec2 = [dot(away, x), dot(away, y)];
    for (const k of [0, 1] as const) { low[k] = Math.min(low[k], spot[k]); high[k] = Math.max(high[k], spot[k]); }
  }
  const middle = add(add(hit.point, x, (low[0] + high[0]) / 2), y, (low[1] + high[1]) / 2);
  // Close to the middle counts as the middle, because that's nearly always what's meant.
  const snap = scene!.pixel(hit.point) * 9, tidy = (v: number) => (Math.abs(v) < snap ? 0 : Math.round(v * 2) / 2);
  return { middle, n, x, y, right: tidy(-(low[0] + high[0]) / 2), up: tidy(-(low[1] + high[1]) / 2) };
}

/** Puts a tool's shape where someone tapped. The middle of a face can lie over a hole, so tools that need a wall there use the tap itself. */
function place(now: Active, hit: Hit): void {
  const { middle, n, right, up } = faceAt(hit), { needs } = now.tool;
  now.place = { part: hit.part, triangle: hit.triangle, middle: needs === "place" || now.tool.id === "lighten" ? hit.point : middle, n, ...(needs === "draw" && { start: [right, up] }) };
  if ("right" in now.values) Object.assign(now.values, { right, up });
  if (needs === "draw") now.points = [[0, 0]];
}

const lengthOf = ({ points, closed }: { points: Vec3[]; closed: boolean }) => points.reduce((sum, point, i) => sum + (i ? distance(point, points[i - 1]!) : closed ? distance(point, points.at(-1)!) : 0), 0);

function choose(name: string | null, hit?: Hit): void {
  if (!shown) return;
  shown.selected = name;
  lastHit = hit;
  note = "";
  if (active?.tool.needs === "part" && active.step === undefined) { active.part = name; prepare(active); }
  drawSide(); drawTree(); drawExtras(); inform();
  const box = partNamed(name)?.box, spot = box && hit && { at: spotIn(box, hit.point), n: tidyWay(scene!.edges.normal(hit.triangle)), point: hit.point, edge: hit.edge >= 0 };
  // Saved on the server as well, because Claude can always look it up there.
  call("select_part", { model_id: shown.model_id, part: name, ...(spot && { spot }) }).catch(console.error);
}

// Tools

function start(tool: Tool): void {
  if (!shown) return;
  if (active?.tool === tool && active.step === undefined) { stop(); return drawAll(); }
  const hit = lastHit;
  stop();
  openGroup(tool);
  drawer = "";
  tab = "edit";
  if (tool.needs === "part" && !shown.selected && shown.parts.length === 1) shown.selected = shown.parts[0]!.name;
  active = { tool, values: defaults(tool), part: shown.selected, edges: [], points: tool.id === "spin" ? startOutline(false) : [], route: [], taps: [] };
  if (tool.needs === "part") prepare(active);
  // Whatever was tapped just before counts, so people can tap first and pick the tool second.
  else if (hit && ["face", "place"].includes(tool.needs)) { active.part = shown.parts[hit.part]!.name; place(active, hit); }
  else if (hit && (tool.needs === "spots" || (tool.needs === "edges" && hit.edge >= 0))) aim(active, hit, { x: 0, y: 0 });
  drawAll();
}

const openGroup = (tool: Tool) => { group = GROUPS.find((name) => TOOLS[name].includes(tool)) ?? group; };

/** Sensible starting values that depend on the picked part. */
function prepare({ tool, values, part: name }: Active): void {
  const part = partNamed(name), whole = wholeBox();
  if (!part) return;
  const others = shown!.parts.filter((p) => p !== part), i = AXES.indexOf(values.axis as Axis);
  if (tool.id === "resize") putSize(values, part);
  if (tool.id === "row") values.every = Math.ceil(part.box.max[i]! - part.box.min[i]! + 5);
  if (tool.id === "mirror") {
    const middle = middleOf(whole)[i]!;
    values.at = Math.round((Math.abs(middleOf(part.box)[i]! - middle) < 1 ? part.box.max[i]! : middle) * 100) / 100;
  }
  if (tool.id === "cutaway") values.part = others[0]?.name ?? "";
  if (tool.id === "join") values.piece = joinOptions(part)[0]?.[0] ?? "";
}

function putSize(values: Values, part: ShownPart): void {
  const [wide, deep, tall] = sizeOf(part.box);
  Object.assign(values, { wide, deep, tall });
}
const SIDES = ["wide", "deep", "tall"];
/** With its proportions kept, the other two sizes grow or shrink along with the one that was typed. */
function keepShape(values: Values, key: string, before: number): void {
  for (const side of SIDES) if (side !== key) {
    values[side] = Math.min(1000, Math.max(0.5, (Number(values[side]) * Number(values[key])) / before));
    $("side").querySelector(`[data-key="${side}"]`)?.dispatchEvent(new CustomEvent("put", { detail: values[side] }));
  }
}

function joinOptions(part: ShownPart): [string, string][] {
  const pieces = shown!.pieces.filter((piece) => piece.name !== part.piece).map((piece): [string, string] => [piece.name, `As one piece with ${piece.parts.join(", ")}`]);
  return shown!.parts.some((p) => p !== part && p.piece === part.piece) ? [...pieces, [OWN, "On its own"]] : pieces;
}

function controlsOf({ tool, part: name }: Active): Control[] {
  const part = partNamed(name), options: [string, string][] = !part ? [] : tool.id === "cutaway" ? shown!.parts.filter((p) => p !== part).map((p) => [p.name, p.name]) : tool.id === "join" ? joinOptions(part) : [];
  return tool.controls.flatMap((control) => (control.type === "choice" && !control.options[0]![0] ? (options.length ? [{ ...control, options }] : []) : [control]));
}

function editStep(part: ShownPart, index: number): void {
  const step = part.steps[index]!, read = readStep(step);
  stop();
  shown!.selected = part.name;
  if (read) {
    const points = step.kind === "spin" ? step.points : step.kind === "pull" && step.shape.type === "drawn" ? step.shape.points : [];
    active = { ...read, part: part.name, step: index, edges: [], points: points.map(([a, b]): Vec2 => [a, b]), route: [], taps: [] };
    if (step.kind === "resize" && !step.mm) putSize(active.values, part);
    openGroup(read.tool);
  }
  tab = "edit";
  drawAll();
}

function stop(): void {
  active = undefined;
  note = "";
  scene?.slice(null);
  scene?.handles(null);
}
const close = () => { stop(); drawer = ""; drawAll(); };

// Drawing over the model

function drawExtras(): void {
  if (!scene || !shown) return;
  scene.clearExtras();
  scene.fade(null);
  // Picked edges and measured lines are orange too, so then the part itself gets no outline.
  const chosen = active && ["edges", "points"].includes(active.tool.needs) ? -1 : indexOf(active?.part ?? shown.selected);
  scene.select(chosen < 0 ? null : chosen);
  scene.hide(new Set([...hidden].map(indexOf)));
  if (!active) {
    if (lastHit && isFull()) { if (lastHit.edge >= 0) scene.highlight(scene.edges.follow(lastHit.edge).stretches); else if (!scene.edges.round(lastHit.triangle)) scene.face(scene.edges.face(lastHit.triangle)); }
    return;
  }
  const { tool, values, part: name, step, taps, points } = active, part = partNamed(name), at = indexOf(name), n = (key: string) => Number(values[key]);
  switch (tool.needs) {
    case "edges": scene.highlight(active.edges.flatMap((edge) => edge.stretches)); return;
    case "points": scene.dots(taps, true); return;
    case "spots": {
      const { route } = active, made = makeStep("path", values, { spots: route.map(({ n }) => ({ at: [0, 0, 0], n })) });
      scene.dots(route.map(({ point }) => point), false);
      if (typeof made === "string" || made.kind !== "path") return;
      const rings = pathRings(route, made, [0, 0]);
      if (typeof rings !== "string") scene.preview(pathPreview(rings));
      return scene.labels(route.slice(1).map(({ point }, i) => ({ at: add(route[i]!.point, sub(point, route[i]!.point), 0.5), text: `${say(distance(point, route[i]!.point))} mm` })));
    }
    case "place": { const { size, to } = standing(active); scene.preview(shapePreview(tool.id, ...size, to)); return; }
    case "nothing": {
      if (tool.id === "check" && supports.show && hasSupports()) return showSupports();
      if (tool.id !== "slice") return;
      const box = wholeBox(), i = AXES.indexOf(values.axis as Axis);
      // The usual view is from the front right, a little above. So take away the half on that side.
      scene.slice(values.axis as Axis, box.min[i]! + ((box.max[i]! - box.min[i]!) * n("at")) / 100, (values.flip === true) !== (i === 1));
      return;
    }
    case "face": case "draw": {
      if (!active.place) return;
      if (tool.id === "hollow" || tool.id === "lighten") return scene.face(scene.edges.face(active.place.triangle));
      const point = pointOf(active), way = active.place.n, far = through(shown.parts[active.place.part]!.box, point, way);
      if (tool.id === "hole") return scene.preview(...holePreview(n("across"), values.through ? far : n("deep"), values.sunk ? n("head") : 0, point, way));
      if (tool.id === "spin") return scene.preview(spinPreview(points, values.smooth === true, values.way === "in", point, way));
      if (tool.needs === "draw") {
        const { x, y } = frame(way), spots = points.map(([u, v]) => add(add(point, x, u), y, v));
        scene.dots(spots, true);
        if (tool.id === "line") scene.labels(spots.slice(1).map((spot, i) => ({ at: add(spots[i]!, sub(spot, spots[i]!), 0.5), text: `${i + 1}: ${say(distance(spot, spots[i]!))} mm` })));
        if (points.length < 3) return;
      }
      const shape = outlineOf(tool.id, values, points);
      if (shape.type === "text" && !shape.text) return;
      return scene.preview(sketchPreview(shape, values.way === "in" ? -(values.through ? far : n("by")) : n("by"), n("turn"), n("end"), point, way));
    }
    case "part": {
      if (!part || step !== undefined) return;
      const mode = ({ move: "translate", turn: "rotate" } as const)[tool.id];
      if (mode) scene.handles(mode, middleOf(part.box), [n("x"), n("y"), n("z")], ([x, y, z]) => { Object.assign(values, { x, y, z }); drawSide(); drawExtras(); });
      if (tool.id === "split") { const i = AXES.indexOf(values.axis as Axis); return scene.preview(sheet(values.axis as Axis, part.box.min[i]! + ((part.box.max[i]! - part.box.min[i]!) * n("at")) / 100, part.box)); }
      if (tool.id === "mirror") scene.preview(sheet(values.axis as Axis, n("at"), part.box));
      const around = active.around ?? middleOf(wholeBox()), made = makeStep(tool.id, values, { around, size: sizeOf(part.box) });
      if (tool.id === "ring") scene.dots([around], false);
      if (typeof made === "string" || !["move", "turn", "resize", "row", "ring", "mirror"].includes(made.kind)) return;
      const copies = placements(made as Parameters<typeof placements>[0], part.box), moves = copies.length === 1;
      if (moves) scene.fade(at);
      return scene.preview(...scene.copies(at, moves ? copies : copies.slice(1), moves));
    }
  }
}

function showSupports(): void {
  const of = `${shown!.model_id}:${shown!.version}`;
  if (supports.of === of) { if (supports.mesh) scene!.preview(supportsPreview(supports.mesh)); return; }
  Object.assign(supports, { of, mesh: undefined });
  supportsOf(shown!).then((mesh) => {
    if (supports.of !== of) return;
    supports.mesh = mesh;
    drawExtras();
  }).catch((error) => { console.error(error); supports.of = ""; note = "The supports couldn't be shown. They're still in the download."; drawSide(); });
}

/** How deep the preview of a cut goes to come out on the other side of a part. */
const through = ({ min, max }: Box, point: Vec3, n: Vec3) => n.reduce((sum, v, i) => sum + Math.max(v * (point[i]! - min[i]!), v * (point[i]! - max[i]!)), 2);

// The panels

export function drawAll(): void { drawTop(); drawBar(); drawTree(); drawSide(); drawExtras(); }

function drawTop(): void {
  const name = $<HTMLInputElement>("name"), full = isFull(), offers = host.context.availableDisplayModes ?? [];
  if (document.activeElement !== name) name.value = shown?.name ?? name.value;
  name.readOnly = !full || !shown?.current;
  $("folder").textContent = shown?.folder ?? "";
  const verdict = $("verdict");
  verdict.hidden = !shown;
  if (shown) {
    verdict.dataset.result = shown.result;
    fill(verdict, icon(MARK[shown.result], 18, 2), h("span", {}, shown.result === "pass" && hasSupports() ? "Ready to print, with supports" : VERDICT[shown.result]));
  }
  $("get").hidden = !shown;
  $("price").hidden = !shown;
  $("resize").hidden = !offers.includes(full ? "inline" : "fullscreen");
  $("resize").setAttribute("aria-label", full ? "Leave full screen" : "Full screen");
  fill($("resize"), icon(full ? ICONS.smaller : ICONS.bigger, 20));
  $("editor").dataset.tab = tab;
  for (const key of ["edit", "tree"]) $(`tab-${key}`).setAttribute("aria-pressed", String(key === tab));
  $("editor").dataset.panel = drawer ? "files" : "";
  $("card").hidden = !shown;
  $("open-editor").hidden = !offers.includes("fullscreen");
  $("hint").textContent = shown?.selected ? `You picked the ${shown.selected}. Tell Baldwin what to change, like “make it thicker”.` : "Drag to turn it. Tap a part to change just that part.";
}

function drawBar(): void {
  if (!shown) return fill($("bar"));
  const { undo, redo, current } = shown, locked = !current;
  const tools = GROUPS.map((name) => h("div", { class: "tools", role: "group", "aria-label": name, "data-open": name === group },
    ...TOOLS[name].map((tool) => h("button", {
      type: "button", class: "tool", "aria-pressed": String(active?.tool === tool), "aria-label": tool.name, title: tool.name === tool.cad ? tool.name : `${tool.name} (${tool.cad})`, "data-key": tool.id, disabled: locked && name !== "Check", onClick: () => start(tool),
    }, icon(tool.d), h("span", {}, tool.name)))));
  fill($("bar"),
    h("div", { class: "undo" }, iconButton(ICONS.undo, "Undo", () => goTo(shown!.undo), { disabled: locked || undo === null, "data-key": "undo" }), iconButton(ICONS.redo, "Redo", () => goTo(shown!.redo), { disabled: locked || redo === null, "data-key": "redo" })),
    h("div", { class: "groups", role: "group", "aria-label": "Kinds of tools" }, ...GROUPS.map((name) => button(name, () => { group = name; drawBar(); appear($("bar").querySelectorAll(".tools[data-open] .tool"), 24); }, { "aria-pressed": String(name === group), "data-key": `group-${name}` }))),
    ...tools);
}

function drawTree(): void {
  if (!shown) return fill($("tree"));
  const { parts, current } = shown;
  fill($("tree"),
    h("h2", {}, "Parts"),
    ...parts.map((part) => {
      const off = hidden.has(part.name);
      return h("div", { class: "branch" },
        h("div", { class: "leaf", "data-on": part.name === shown!.selected },
          button(capital(part.name), () => choose(shown!.selected === part.name ? null : part.name), { "aria-pressed": String(part.name === shown!.selected), "data-key": `part-${part.name}` }),
          iconButton(off ? ICONS.hidden : ICONS.shown, `${off ? "Show" : "Hide"} ${part.name}`, () => { if (off) hidden.delete(part.name); else hidden.add(part.name); drawTree(); drawExtras(); }, { "data-key": `eye-${part.name}` })),
        ...part.steps.map((step, i) => {
          const problem = part.remarks.find((remark) => remark.step === i), on = active?.step === i && active.part === part.name;
          return h("div", { class: "leaf step", "data-on": on, "data-off": !!step.off, "data-bad": !!problem?.skipped },
            h("button", { type: "button", onClick: () => editStep(part, i), "data-key": `step-${part.name}-${i}`, title: problem?.text }, icon(stepIcon(step), 17), h("span", {}, stepName(step), problem && h("small", {}, problem.text))),
            current && iconButton(step.off ? ICONS.hidden : ICONS.shown, `Turn ${step.off ? "on" : "off"}: ${stepName(step)}`, () => void change({ do: "steps", part: part.name, steps: part.steps.map((s, k) => (k === i ? { ...s, off: !step.off } : s)) }), { "data-key": `off-${part.name}-${i}` }));
        }));
    }),
    h("details", { open: historyOpen, onToggle: (event: Event) => { historyOpen = (event.target as HTMLDetailsElement).open; } },
      h("summary", {}, "History"),
      ...shown.history.map((past) => h("button", { type: "button", class: "past", "aria-current": past.version === shown!.version ? "true" : undefined, disabled: !current, "data-key": `past-${past.version}`, onClick: () => goTo(past.version) }, capital(past.label)))));
}

function drawSide(): void {
  drawTop();
  if (!shown) { sideShows = ""; return fill($("side")); }
  fill($("side"),
    !shown.current && h("div", { class: "notice" }, h("p", {}, "There's a newer version of this model."), button("Open the newest", () => void open({ model_id: shown!.model_id }), { class: "main" })),
    ...(drawer === "files" ? filesPanel() : drawer === "price" ? pricePanel() : active ? toolPanel(active) : partPanel()));
  // The panel is redrawn often. It only slides in when it's about something else.
  const about = drawer ? `${drawer}:${drawer === "price" && !!price.got}` : active ? `tool:${active.tool.id}:${active.step ?? ""}` : `part:${shown.selected ?? ""}`;
  if (about !== sideShows) appear($("side").children, 22);
  sideShows = about;
}
let sideShows = "";

const title = (text: string) => h("div", { class: "title" }, h("h2", {}, text), iconButton(ICONS.close, "Close", close, { "data-key": "close" }));
const message = () => h("p", { class: "note", role: "alert" }, note);
const facts = (rows: [string, string][]) => h("dl", {}, ...rows.flatMap(([name, value]) => [h("dt", {}, name), h("dd", {}, value)]));
const sizesOf = ({ min, max }: Box): [string, string][] => ["Wide", "Deep", "Tall"].map((name, i) => [name, `${say(max[i]! - min[i]!)} mm`]);

function toolPanel(now: Active): Child[] {
  const { tool, values, step } = now;
  if (tool.id === "check") return checkPanel();
  if (tool.id === "weight") return weightPanel();
  const editing = step !== undefined, part = partNamed(now.part), visible = controlsOf(now).filter((control) => (!control.when || control.when(values)) && !(editing && !now.place && ["right", "up"].includes(control.key)));
  const row = (control: Control) => controlRow(control, values[control.key]!, (value, redraw) => {
    const before = values[control.key];
    values[control.key] = value;
    note = "";
    if (control.key === "axis") prepare(now);
    if (values.same && SIDES.includes(control.key) && tool.id === "resize") keepShape(values, control.key, Number(before));
    // An outline that nobody touched yet turns from a knob into a dish, and back.
    if (tool.id === "spin" && control.key === "way" && JSON.stringify(now.points) === JSON.stringify(startOutline(before === "in"))) now.points = startOutline(value === "in");
    if (redraw) drawSide();
    drawExtras();
  }, apply);
  const plain = visible.filter((control) => !control.more).map(row), change3D = () => { note = ""; drawExtras(); };
  // The drawing comes right after the first choice, because it's what the tool is about.
  if (tool.id === "spin") plain.splice(1, 0, profilePad({ points: now.points, smooth: values.smooth === true, cut: values.way === "in", changed: change3D, enter: apply }));
  const { place } = now, start = place?.start && { at: place.start, move: (to: Vec2) => { place.start = to; } };
  if (tool.needs === "draw" && now.points.length && (start || now.points.length > 1)) plain.push(lineSizes({ points: now.points, curve: tool.id === "curve", start, changed: change3D, enter: apply }));
  const more = visible.filter((control) => control.more), ready = tool.needs !== "points" && tool.needs !== "nothing";
  const hint = editing && (tool.needs === "face" || tool.needs === "draw") ? "Change the numbers, or tap a face to put it somewhere else." : editing && tool.needs === "edges" ? "Change the size, or tap more edges to add them." : editing && tool.needs === "spots" ? "Change the numbers, or tap new places for the whole path." : tool.hint;
  const about = tool.needs === "part" && !part ? "Tap the part you want to change." : tool.needs === "part" ? `Changing: ${now.part}` : "";
  const problem = editing && part?.remarks.find((remark) => remark.step === step);
  return [
    title(tool.name), h("p", { class: "soft" }, hint), about && h("p", {}, about), problem && h("p", { class: "note" }, problem.text),
    ...plain,
    more.length > 0 && h("details", { open: moreOpen, onToggle: (event: Event) => { moreOpen = (event.target as HTMLDetailsElement).open; } }, h("summary", {}, "More"), ...more.map(row)),
    tool.needs === "face" && now.place && (values.right || values.up) ? button("Put it in the middle", () => { Object.assign(values, { right: 0, up: 0 }); drawSide(); drawExtras(); }, { "data-key": "middle" }) : null,
    tool.needs === "spots" && now.route.length > 0 && h("div", { class: "pair" }, button("Take back a place", () => { now.route.pop(); drawSide(); drawExtras(); }, { "data-key": "back" }), button("Start over", () => { now.route = []; drawSide(); drawExtras(); }, { "data-key": "over" })),
    tool.needs === "draw" && now.place && now.points.length > 0 && h("div", { class: "pair" }, button("Take back a point", () => { now.points.pop(); if (!now.points.length) now.place = undefined; drawSide(); drawExtras(); }, { "data-key": "back" }), button("Start over", () => { now.points = []; now.place = undefined; drawSide(); drawExtras(); }, { "data-key": "over" })),
    tool.needs === "edges" && now.edges.length > 0 && h("p", {}, now.edges.length === 1 ? "1 edge picked" : `${now.edges.length} edges picked`),
    ...measured(now),
    // Kept together and always in view, or pressing the button could seem to do nothing.
    (note || ready) && h("div", { class: "done" }, note && message(), ready && button(editing ? "Save" : tool.button ?? "Apply", apply, { class: "main", "data-key": "apply" })),
    editing && part && button("Remove this step", () => void change({ do: "steps", part: part.name, steps: part.steps.filter((_, i) => i !== step) }), { "data-key": "remove" }),
  ];
}

function measured({ tool, taps: [a, b], edgeLength }: Active): Child[] {
  if (tool.needs !== "points") return [];
  if (a && b) return [h("p", { class: "big" }, `${say(distance(a, b))} mm`), facts((["Left-right", "Front-back", "Up-down"] as const).map((name, i) => [name, `${say(Math.abs(a[i]! - b[i]!))} mm`]))];
  return [edgeLength !== undefined && h("p", { class: "big" }, `${say(edgeLength)} mm`), edgeLength !== undefined && h("p", { class: "soft" }, "That's the whole edge. Tap a second place to measure between the two.")];
}

/** Asks Claude for something in the chat. An app that can't pass it on gets the words shown instead, to type over. */
async function sendToChat(words: string): Promise<void> {
  note = (await askClaude(words)) ? `Now look at Claude's chat. ${IN_CHAT} The new version shows up there.` : `Type this in the chat: “${words}”`;
  drawSide();
}

function checkPanel(): Child[] {
  const { pieces, name, current } = shown!, problems = pieces.flatMap((piece) => piece.checks.filter((check) => check.result !== "pass")), held = hasSupports();
  return [title("Print check"), ...pieces.flatMap((piece) => [
    pieces.length > 1 && h("h3", {}, pieceName(piece.name)),
    h("ul", { class: "checks" }, ...piece.checks.toSorted((a, b) => (a.helped ? 2 : ORDER[a.result]) - (b.helped ? 2 : ORDER[b.result])).map((check) => h("li", { "data-result": check.result }, icon(MARK[check.result], 18, 2), h("span", {}, check.text)))),
    piece.extra > 0 && piece.pose !== "standing as shown" && h("p", { class: "soft" }, `It's printed ${piece.pose}, so the supports point that way.`),
  ]),
  held && h("label", { class: "row" }, h("span", {}, "Show the supports"), h("input", { type: "checkbox", role: "switch", checked: supports.show, "data-key": "supports", onChange: (event: Event) => { supports.show = (event.target as HTMLInputElement).checked; drawExtras(); } })),
  note && message(),
  current && problems.length > 0 && button("Ask Baldwin to fix it", () => void sendToChat(`Fix ${name} so it can be printed. The print check says: ${problems.map((check) => check.text).join(" ")}`), { class: "main", "data-key": "fix" }),
  current && !problems.length && held && button("Ask for a shape without supports", () => void sendToChat(`Change ${name} so it prints without supports. Keep the look as close as you can.`), { "data-key": "fix" }),
  h("p", { class: "soft" }, "These are checks by our code. Nothing beats a small test print.")];
}

/** The big number is the one Claude gets too, so what it says in the chat matches what people see here. */
function weightPanel(): Child[] {
  const grams = (v: number) => `${say(v)} g`, { pieces, name, current } = shown!, extra = pieces.reduce((sum, piece) => sum + piece.extra, 0) * PLA;
  const all = pieces.reduce((sum, piece) => sum + piece.plastic, extra), solid = pieces.reduce((sum, piece) => sum + piece.volume, 0) * PLA;
  return [title("Weight"), h("p", { class: "big" }, `About ${grams(all)}`), h("p", { class: "soft" }, "That's in PLA, the most common printing plastic, and mostly air inside, the way most things are printed. Your printer's app shows the exact amount."),
    facts([...(pieces.length > 1 ? pieces.map((piece): [string, string] => [pieceName(piece.name), grams(piece.plastic)]) : []), ...(extra > 0 ? [["Supports, which you throw away", grams(extra)] as [string, string]] : []), ["If printed solid", grams(solid)]]),
    note && message(),
    current && button("Ask Baldwin to use less plastic", () => void sendToChat(`Make ${name} use less plastic. Keep it strong enough, and tell me how much it saves.`), { class: "main", "data-key": "less" }),
    h("p", { class: "soft" }, "Small holes don't save plastic, because the printer builds a wall around each one. One big opening saves most. To keep a wall stiff, use Lighten, under Edit: it cuts a honeycomb.")];
}

function partPanel(): Child[] {
  const { sliders, pieces, current } = shown!, part = partNamed(shown!.selected), entries = Object.entries(sliders);
  const sizes = entries.length > 0 && h("div", { class: "sliders" }, h("h3", {}, "Sizes"), ...entries.map(([name, slider]) => {
    const unit = slider.unit ?? "mm", step = unit === "" || slider.max - slider.min > 20 ? 1 : 0.5, show = (v: number | string) => sized(v, unit);
    const value = wanted[name] ?? slider.value, output = h("output", {}, show(value));
    return h("label", {}, h("span", {}, slider.label), output, h("input", {
      type: "range", min: slider.min, max: slider.max, step, value, disabled: !current, "data-key": `slider-${name}`,
      onInput: (event: Event) => { output.textContent = show((event.target as HTMLInputElement).value); }, onChange: (event: Event) => resizeSoon(name, Number((event.target as HTMLInputElement).value)),
    }));
  }));
  if (!part) return [
    h("h2", {}, "Whole model"), h("p", { class: "soft" }, "Tap a part to change just that part, pick a tool, or tell Baldwin what you want."), note && message(), sizes,
    h("h3", {}, "How big it is"), ...pieces.flatMap((piece) => [pieces.length > 1 && h("p", { class: "soft" }, pieceName(piece.name)), facts([["Printed size", `${piece.size.map(say).join(" × ")} mm`]])]),
  ];
  const color = (hex: string) => () => void change({ do: "part", part: part.name, color: hex });
  return [
    h("div", { class: "title" }, h("h2", {}, capital(part.name)), iconButton(ICONS.close, "Unpick this part", () => choose(null), { "data-key": "close" })),
    h("p", { class: "soft" }, "Pick a tool, or tell Baldwin what to change, like “make this thicker”."), note && message(),
    current && h("div", { class: "stack", role: "group", "aria-label": "Color" }, h("span", {}, "Color"), h("div", { class: "swatches" },
      ...COLORS.map(([name, hex]) => button("", color(hex), { "aria-label": name, title: name, "aria-pressed": String(hex === part.color.toLowerCase()), style: `--swatch: ${hex}`, "data-key": `color-${name}` })),
      h("input", { type: "color", value: part.color, "aria-label": "Another color", title: "Another color", onChange: (event: Event) => color((event.target as HTMLInputElement).value)() }))),
    facts(sizesOf(part.box)),
    current && h("label", { class: "stack" }, h("span", {}, "Name"), h("input", { type: "text", maxlength: 40, value: part.name, "data-key": "part-name", onChange: (event: Event) => { const name = (event.target as HTMLInputElement).value.trim(); if (name && name !== part.name) void change({ do: "part", part: part.name, name }); } })),
    current && h("div", { class: "pair" }, button("Copy", () => void change({ do: "copy", part: part.name }), { "data-key": "copy" }), button("Remove", () => void change({ do: "remove", part: part.name }), { "data-key": "remove-part" })),
    sizes,
  ];
}

// Downloads

function filesPanel(): Child[] {
  const { selected, parts } = shown!, choice = (format: string, name: string, about: string) => h("button", { type: "button", class: "file", "data-key": format, onClick: () => void download(format) }, h("strong", {}, name), h("span", {}, about));
  if (shown!.result === "fail") return [title("Download"), h("p", { class: "note" }, "This model isn't printable yet, so there's no file to download. The print check says why.")];
  return [
    title("Download"),
    selected && parts.length > 1 && h("label", { class: "row" }, h("span", {}, `Only the ${selected}`), h("input", { type: "checkbox", role: "switch", checked: files.only, "data-key": "only", onChange: (event: Event) => { files.only = (event.target as HTMLInputElement).checked; } })),
    hasSupports() && h("label", { class: "row" }, h("span", {}, "Include the supports"), h("input", { type: "checkbox", role: "switch", checked: files.supports, "data-key": "with-supports", onChange: (event: Event) => { files.supports = (event.target as HTMLInputElement).checked; } })),
    hasSupports() && h("p", { class: "soft" }, "Keep this on unless your 3D printing app adds its own."),
    choice("3mf", "3MF", "Best for most 3D printing apps"), choice("stl", "STL", "For older apps and print shops"),
    files.status && h("p", { role: "status" }, files.status),
    files.link && button("Open the download link", () => void openLink(files.link), { "data-key": "link" }),
    files.retry && button("Save it to a folder instead", () => void download(files.retry, true), { "data-key": "keep" }),
    h("p", { class: "soft" }, "You can have this file printed anywhere you like."),
  ];
}

// What printing would cost. Nothing can be ordered.

const money = (usd: number) => `$${usd.toFixed(2)}`;

function pricePanel(): Child[] {
  if (shown!.result === "fail") return [title("Price"), h("p", { class: "note" }, "This model isn't printable yet, so it has no price. The print check says why.")];
  const ours = price.of === `${shown!.model_id}:${shown!.version}`, got = ours ? price.got : null;
  if (!got) return [
    title("Price"),
    h("p", { class: "soft" }, "To find what printing this would cost, the print file is sent to Slant 3D, a print company. Nothing gets ordered."),
    button(ours && price.busy ? "Asking Slant 3D…" : "Get the price", () => void getPrice(), { class: "main", "data-key": "get-price", disabled: ours && price.busy }),
    ours && price.error && h("p", { class: "note", role: "alert" }, price.error),
  ];
  return [
    title("Price"),
    h("p", { class: "big" }, money(got.usd)),
    h("p", { class: "soft" }, `To print it${got.days ? `, made in ${got.days}` : ""}. Shipping is extra, often about $7 in the US.`),
    got.pieces.length > 1 && facts(got.pieces.map((piece) => [pieceName(piece.name), money(piece.usd)])),
    h("h3", {}, "How likely would you order at this price?"),
    h("div", { class: "scores", role: "group", "aria-label": "From 1 to 10" }, ...Array.from({ length: 10 }, (_, i) => button(String(i + 1), () => void rate(i + 1), { "aria-pressed": String(price.score === i + 1), "data-key": `score-${i + 1}` }))),
    h("p", { class: "soft" }, "1 means never, 10 means right away."),
    price.thanks && h("p", { role: "status" }, price.thanks),
    h("p", { class: "soft" }, "You can't order here. Download the file to have it printed anywhere you like."),
  ];
}

async function getPrice(): Promise<void> {
  const { model_id, version } = shown!, of = `${model_id}:${version}`;
  Object.assign(price, { of, busy: true, error: "", got: null, score: 0, thanks: "" });
  drawSide();
  try {
    const got = await call<Price>("get_price", { model_id, version });
    if (price.of === of) price.got = got;
  } catch (error) {
    if (price.of === of) price.error = wordsOf(error, "The price didn't come through. Try again.");
  }
  if (price.of === of) price.busy = false;
  drawSide();
}

async function rate(score: number): Promise<void> {
  const { model_id, version } = shown!;
  Object.assign(price, { score, thanks: "" });
  drawSide();
  try {
    const { sent } = await call<{ sent: boolean }>("rate_price", { model_id, version, score });
    price.thanks = sent ? "Thanks! Your number and the price went to the maker of this app." : "Thanks, noted.";
  } catch (error) {
    price.thanks = wordsOf(error, "That didn't save. Tap it again.");
  }
  drawSide();
}

/** `keep` writes it to a folder, which only works when our server runs on the person's own computer. */
async function download(format: string, keep = false): Promise<void> {
  const { model_id, version, selected } = shown!, part = files.only && selected && shown!.parts.length > 1 ? selected : undefined;
  const ask = (chunk: number, kept = false) => call<FilePiece>("get_file", { model_id, version, format, chunk, supports: files.supports, ...(part && { part }), ...(kept && { keep: true }) });
  const status = (text: string, link = "", retry = "") => { Object.assign(files, { status: text, link, retry }); drawSide(); };
  status("Getting your file ready…");
  try {
    const first = await ask(0, keep);
    if (keep) status(`Saved on your computer: ${first.kept}`);
    else if (can()?.downloadFile) {
      let blob = first.data;
      for (let chunk = 1; chunk < first.chunks; chunk++) blob += (await ask(chunk)).data;
      // Claude asks the person first, so give them plenty of time to answer.
      const { isError } = await app.downloadFile({ contents: [{ type: "resource", resource: { uri: `file:///${first.name}`, mimeType: first.mime, blob } }] }, { timeout: 600_000 });
      device.download = isError ? "not saved" : "saved";
      if (!isError) status(`Saved ${first.name}. Open it in a 3D printing app.`);
      else if (first.link) status("It wasn't saved. You can also get it with a link:", first.link);
      else status("It wasn't saved.", "", format);
    } else if (first.link) {
      device.download = "link";
      status("Your file opens in the browser. The link works for one hour.", first.link);
      await openLink(first.link);
    } else status(`Saved on your computer: ${(await ask(0, true)).kept}`);
  } catch (error) {
    device.download = "failed";
    status(wordsOf(error, "The download didn't work. Try again."));
  }
  void reportDevice();
}

async function openLink(url: string): Promise<void> {
  const { isError } = await app.openLink({ url });
  if (isError) { files.status = `Copy this link into your browser: ${url}`; drawSide(); }
}

// Buttons that are always there

const toggle = (name: "files" | "price") => { stop(); drawer = drawer === name ? "" : name; tab = "edit"; drawAll(); };
$("get").onclick = $("card-get").onclick = () => toggle("files");
$("price").onclick = $("card-price").onclick = () => toggle("price");
$("open-editor").onclick = () => void go.full(true);
$("resize").onclick = () => void go.full(!isFull());
$("to-projects").onclick = () => go.projects();
$("start-new").onclick = () => go.projects(true);
fill($("start-new"), icon(ICONS.more, 18), h("span", {}, "New"));
fill($("to-projects"), icon(ICONS.back, 20), h("span", {}, "Projects"));
$("verdict").onclick = () => { if (isFull() && active?.tool.id !== "check") start(toolNamed("check")); };
for (const key of ["edit", "tree"] as const) $(`tab-${key}`).onclick = () => { if (tab !== key) appear($(key === "edit" ? "side" : "tree").children, 22); tab = key; drawTop(); };
for (const key of ["top", "front", "right", "home"] as Direction[]) $(`look-${key}`).onclick = () => scene?.look(key);

$<HTMLInputElement>("name").onchange = async (event) => {
  const input = event.target as HTMLInputElement, name = input.value.trim();
  if (!shown || !name || name === shown.name) { input.value = shown?.name ?? ""; return; }
  try {
    shown.name = (await call<{ name: string }>("organize_project", { model_id: shown.model_id, name })).name;
    inform();
  } catch (error) {
    input.value = shown.name;
    note = wordsOf(error, "The new name wasn't saved.");
    drawSide();
  }
};
$("name").onkeydown = (event) => { if (event.key === "Enter") $("name").blur(); };

document.addEventListener("keydown", (event) => {
  if (!shown || !isFull() || watched || $("editor").hidden) return;
  const typing = (event.target as HTMLElement).matches("input[type=text], input[type=search], select");
  if (event.key === "Escape" && (active || drawer)) { event.preventDefault(); close(); }
  if (typing || !(event.ctrlKey || event.metaKey)) return;
  const key = event.key.toLowerCase(), redo = key === "y" || (key === "z" && event.shiftKey);
  if (!redo && key !== "z") return;
  event.preventDefault();
  goTo(redo ? shown.redo : shown.undo);
});
