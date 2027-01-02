import type { Mesh } from "../engine/engine.ts";
import type { Moment } from "../engine/live.ts";
import { beginnings, partsSoFar, removedSoFar, settled, sizesIn, slidersSoFar, words, type PartSoFar } from "../engine/reading.ts";
import { Bench, TAKES, type Act } from "./bench.ts";
import * as editor from "./editor.ts";
import { call, isFull } from "./host.ts";
import type { Shown, WatchedPart } from "./shown.ts";
import { $, button, fill, h, icon, ICONS, pieceName, sized } from "./ui.ts";

/**
 * Lets people watch Claude build. Claude's request comes in letter by letter. The server says which
 * shapes the code makes so far, and they're played here one after another, with words beside them.
 * After that the critic goes over the finished model, and the editor opens.
 */

type Input = Record<string, unknown>;
/**
 * `stuck` means its code couldn't be shown yet, so it's only tried again once it's complete. `quiet` is
 * for parts Claude didn't mention: those are only told about when a new size changed them too. A new
 * `round` starts when a size changes after its shapes were already looked at.
 */
interface Job extends PartSoFar { seen: number; asked: boolean; finished: boolean; stuck: boolean; quiet: boolean; round: number }
interface Finished { shown: Shown; mesh: Mesh; supports?: Mesh | undefined }
interface Session {
  input: Input; whole: boolean;
  /** Whether the request came in bit by bit, so people could follow it while it was written. */
  followed: boolean;
  changing: boolean;
  bench: Bench | undefined;
  /** For a change: how the model was. Undefined until it's asked for, null while it's loading or when it couldn't be. */
  before: Shown | null | undefined; loading: boolean;
  /** `complete` means no more jobs will come. */
  jobs: Job[]; complete: boolean; params: string; removed: string[];
  /** What's still to be shown, and about how long it takes. */
  queue: { ms: number; start: () => Act }[];
  act: Act | undefined; at: number;
  asking: boolean; failures: number;
  done: Finished | undefined; doneAt: number;
  phase: "building" | "critic" | "stopped";
  /** When it last did something, and when it last ran. */
  busyAt: number; last: number; frame: number; timer: number;
}

const SILVER = "#c3c5ca";
const LOOKS: Record<Moment["how"], string> = {
  new: ICONS.more, add: ICONS.more, cut: ICONS.less, move: "M5 12h14M13 6l6 6-6 6", pull: "M12 20V5M6 11l6-6 6 6", stand: "M5 19A14 14 0 0 1 19 5M13 5h6v6", shape: "M5 19v-8a6 6 0 0 1 6-6h8", size: "M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4", done: ICONS.good,
};
const VERDICT = { pass: "Ready to print", warn: "It prints, with a warning", fail: "Not printable yet" };
const MARK = { pass: ICONS.good, warn: ICONS.care, fail: ICONS.bad };
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** After this many questions without an answer, the rest is only told in words. */
const ENOUGH = 3;

let on: Session | undefined, soon = 0, soonBefore = 0, early: Promise<Shown> | undefined;

/** A long chat holds many of these cards. One that's out of sight waits, so they don't all load at once. */
const inSight = () => new Promise<void>((resolve) => {
  if (!("IntersectionObserver" in window)) return resolve();
  const watcher = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    watcher.disconnect();
    resolve();
  });
  watcher.observe(document.body);
});

// What main.ts passes on from Claude

/** Claude's request so far. `whole` means it's finished, and `sure` that it isn't from an old chat. */
export function hear(input: Input, whole: boolean, sure = !whole): void {
  clearTimeout(soon);
  if (text(input.name)) $<HTMLInputElement>("name").value = text(input.name);
  if (!on) {
    const changing = "model_id" in input, news = Object.keys(input).some((key) => key !== "model_id");
    // Opening a model without changes has nothing to watch.
    if (changing && !news) return;
    // Old chats send everything at once. A short wait tells them apart from Claude still being at work.
    if (!sure) {
      // The model as it was has to be loaded before the change is saved. In an old chat the result is
      // right behind, and then this isn't needed.
      if (changing) soonBefore = window.setTimeout(() => { early = call<Shown>("open_view", { model_id: text(input.model_id) }); early.catch(() => {}); }, 100);
      soon = window.setTimeout(() => start(input, true, changing), 700);
      return;
    }
    start(input, whole, changing);
  }
  on!.input = input;
  on!.whole ||= whole;
  read(on!);
}

/** The model is saved. Finish the story, let the critic have a look, and open the editor. */
export async function finish(which: { model_id: string; version: number }): Promise<void> {
  clearTimeout(soon);
  clearTimeout(soonBefore);
  const session = on;
  if (!session) {
    await inSight();
    return editor.open(which);
  }
  try {
    const shown = await call<Shown>("open_view", which);
    // Nobody wants to watch an old story again when they open a chat from last week.
    const old = !session.followed && shown.age > 30, mesh = await editor.meshOf(shown);
    if (on !== session) return;
    if (old) return end(session, { shown, mesh });
    const supports = shown.pieces.some((piece) => piece.extra > 0) ? await editor.supportsOf(shown).catch(() => undefined) : undefined;
    if (on !== session) return;
    session.done = { shown, mesh, supports };
    session.doneAt = performance.now();
    fill($("live-buttons"), button("Skip to the end", () => end(session, session.done!)));
  } catch (error) {
    console.error(error);
    if (on === session) leave();
    return editor.open(which);
  }
}

/** Shows how a model was built that's finished already, for a page that heard nothing of it before. */
export function replay(input: Input, which: { model_id: string; version: number }): Promise<void> {
  leave();
  hear(input, true, true);
  return finish(which);
}

export const isOn = (): boolean => !!on;

/** Claude stopped, or its try had a mistake in it. What was built so far stays in view. `again` is for people who'd rather start over. */
export function stop(message: string, again?: () => void): void {
  clearTimeout(soon);
  clearTimeout(soonBefore);
  const session = on;
  if (!session) return editor.cover(message);
  session.phase = "stopped";
  session.queue = [];
  session.busyAt = performance.now();
  say(message, "");
  $("live").dataset.result = "fail";
  const { before } = session;
  if (before) fill($("live-buttons"), button("Open it as it was", () => { leave(); void editor.open({ model_id: before.model_id }); }));
  else if (again) fill($("live-buttons"), button("Start over", again));
}

/** Leaves without waiting for anything, such as when someone opens their projects. */
export function leave(): void {
  clearTimeout(soon);
  clearTimeout(soonBefore);
  // A page can watch more than one request, and the next may be about another model.
  early = undefined;
  if (!on) return;
  cancelAnimationFrame(on.frame);
  clearTimeout(on.timer);
  on.bench?.dispose();
  on = undefined;
  editor.watching(false);
}

function end(session: Session, { shown, mesh }: Finished): void {
  if (on !== session) return;
  void editor.take(shown, mesh);
  leave();
}

// Following what Claude writes

function start(input: Input, whole: boolean, changing: boolean): void {
  const scene = editor.stage(), now = performance.now();
  editor.watching(true);
  const session: Session = on = {
    input, whole, followed: !whole, changing, bench: scene && new Bench(scene, calm()), before: changing ? undefined : null, loading: false, jobs: [], complete: false, params: "{}", removed: [], queue: [], act: undefined, at: 0,
    asking: false, failures: 0, done: undefined, doneAt: 0, phase: "building", busyAt: now, last: now, frame: 0, timer: 0,
  };
  fill($("story"));
  fill($("live-buttons"));
  say(changing ? "Baldwin is changing it" : "Baldwin is building it", "Thinking about the shape…");
  read(session);
  loop(session);
}

function read(session: Session): void {
  const { input, whole, changing } = session;
  if (changing && session.before === undefined && settled(input, "model_id", whole)) { session.before = null; void loadBefore(session); }
  if (text(input.plan)) $("plan").textContent = text(input.plan);
  $("plan").hidden = !text(input.plan);
  const sliders = slidersSoFar(input, whole), params = JSON.stringify(Object.fromEntries(Object.entries(sliders).map(([name, slider]) => [name, slider.value])));
  const known = sizesOf(session);
  session.params = params;
  const now = sizesOf(session), changed = Object.keys(known).filter((name) => known[name] !== now[name]);
  // Shapes that were already shown start again when a size they use gets another value.
  if (changed.length) for (const job of session.jobs) if (job.asked && (!job.code || sizesIn(job.code)?.some((name) => changed.includes(name)) !== false)) Object.assign(job, { seen: 0, finished: false, round: job.round + 1 });
  drawSizes(session, sliders);
  for (const name of removedSoFar(input, whole)) {
    if (session.removed.includes(name)) continue;
    session.removed.push(name);
    session.queue.push({ ms: 500, start: () => { tellStep(chapter(session, name), "cut", "", "Took it away", name); return session.bench?.remove(name) ?? { ms: 300, show: () => {} }; } });
  }
  partsSoFar(input, whole).forEach((part, i) => {
    const job = session.jobs[i];
    if (job) Object.assign(job, part);
    else session.jobs.push(newJob(part));
  });
  void next(session);
}

const newJob = (part: PartSoFar, quiet = false): Job => ({ ...part, seen: 0, asked: false, finished: false, stuck: false, quiet, round: 0 });
/** Every size that's known so far. In a change, that starts with how the model was. */
const sizesOf = ({ before, params }: Session): Record<string, number> => ({ ...Object.fromEntries(Object.entries(before?.sliders ?? {}).map(([name, { value }]) => [name, value])), ...(JSON.parse(params) as Record<string, number>) });

/** A new size can change parts Claude doesn't mention, so those get a look when everything else is told. */
function addOthers(session: Session): void {
  const { whole, before, complete, jobs, removed, params } = session;
  if (!whole || complete) return;
  session.complete = true;
  if (!before || !Object.entries(JSON.parse(params) as Record<string, number>).some(([name, value]) => before.sliders[name]?.value !== value)) return;
  for (const { name } of before.parts) if (!removed.includes(name) && !jobs.some((job) => job.name === name)) jobs.push(newJob({ name, ready: true }, true));
}

/** For a change, people first see the model as it is, and what the critic said about it. */
async function loadBefore(session: Session): Promise<void> {
  session.loading = true;
  try {
    const shown = await (early ?? call<Shown>("open_view", { model_id: text(session.input.model_id) })), mesh = await editor.meshOf(shown);
    if (on !== session) return;
    session.before = shown;
    session.bench?.before(mesh, shown.parts);
    const name = $<HTMLInputElement>("name");
    if (!text(session.input.name)) name.value = shown.name;
    const problems = found(shown).filter((check) => check.result !== "pass");
    drawSizes(session, slidersSoFar(session.input, session.whole));
    if (problems.length) $("story").prepend(h("section", { class: "said" }, h("h3", {}, "What the critic said"), h("ul", { class: "checks" }, ...problems.map(verdictLine))));
  } catch (error) {
    console.error(error);
  } finally {
    session.loading = false;
  }
  if (on === session) void next(session);
}

/** Asks the server about the next bit of code. One question at a time, always about the newest text. */
async function next(session: Session): Promise<void> {
  if (on !== session || session.asking || session.failures >= ENOUGH || session.phase !== "building" || (session.changing && (session.loading || session.before === undefined))) return;
  addOthers(session);
  const job = session.jobs.find((one) => !one.finished);
  if (!job) return;
  const { name, code, steps, ready, seen, stuck, round } = job;
  if (!ready && (stuck || !code || (beginnings(code).at(-1)?.end ?? 0) <= seen)) return;
  // Claude can also write the sizes after the parts. Then a part has to wait for the ones it uses.
  if (code && !session.whole && !settled(session.input, "sliders", false)) {
    const known = sizesOf(session);
    if (sizesIn(code)?.every((size) => size in known) !== true) return;
  }
  session.asking = job.asked = true;
  const { params } = session;
  try {
    const told = await call<WatchedPart>("watch_part", {
      ...(session.before && { model_id: session.before.model_id, version: session.before.version }), name, sliders: JSON.parse(params), ...(code && { code }), ...(ready && steps && { steps }), seen, done: ready, have: session.bench?.have ?? [],
    });
    if (on !== session || session.phase !== "building") return;
    session.bench?.learn(told);
    // If one of its sizes changed in the meantime, this part starts again.
    if (round === job.round) Object.assign(job, { seen: told.seen, finished: ready });
    if (round === job.round && (!job.quiet || told.moments.some((moment) => !moment.same))) session.queue.push(...told.moments.map((moment) => ({ ms: moment.same ? 0 : TAKES[moment.how], start: () => play(session, job, moment) })));
  } catch (error) {
    // The model itself doesn't depend on any of this, so going on without a part's shapes is fine.
    console.error(error);
    session.failures++;
    job.stuck = true;
    job.finished = ready;
  } finally {
    session.asking = false;
  }
  void next(session);
}

// Playing it

/** Goes on when the page is hidden too, where no frames are drawn. */
function loop(session: Session): void {
  if (on !== session) return;
  const go = () => {
    cancelAnimationFrame(session.frame);
    clearTimeout(session.timer);
    if (on !== session) return;
    try { tick(session, performance.now()); } catch (error) {
      console.error(error);
      // Never let a drawing problem stand between people and their model.
      if (session.done) return end(session, session.done);
      session.queue = [];
      session.act = undefined;
    }
    loop(session);
  };
  // Once it's stopped and still, there's nothing left to draw.
  if (session.phase === "stopped" && performance.now() - session.busyAt > 3000) return;
  session.frame = requestAnimationFrame(go);
  session.timer = window.setTimeout(go, 400);
}

function tick(session: Session, now: number): void {
  const passed = Math.min(1500, now - session.last), waiting = session.queue.reduce((sum, { ms }) => sum + ms, 0);
  session.last = now;
  // When Claude writes faster than this can show, it speeds up instead of falling behind.
  const room = !session.done ? 2600 : session.followed ? 1100 : 5000;
  let time = passed * Math.max(1, waiting / room);
  for (;;) {
    if (!session.act) {
      const item = session.queue.shift();
      if (!item) break;
      session.act = item.start();
      session.at = 0;
    }
    const { act } = session, step = Math.min(time, act.ms - session.at);
    session.at += step;
    time -= step;
    act.show(act.ms ? session.at / act.ms : 1);
    if (session.at < act.ms) break;
    session.act = undefined;
  }
  session.bench?.tick(passed, session.phase === "building");
  if (session.phase !== "building") return;
  if (session.act || session.queue.length) { session.busyAt = now; return; }
  const told = session.failures >= ENOUGH || (!session.asking && session.complete && session.jobs.every((job) => job.finished));
  if (session.done && (told || now - session.doneAt > 4000)) return judge(session, session.done);
  if (session.whole && told) return status("The critic is checking every layer…");
  // Claude is still writing, but there's nothing new to see yet.
  const { name } = session.jobs.find((job) => !job.finished) ?? {};
  if (now - session.busyAt > 1800 && session.jobs.length) status(name ? `Working on the ${small(name)}…` : "Thinking about the next part…");
}

function play(session: Session, job: Job, moment: Moment): Act {
  const act = session.bench?.begin(job.name, colorOf(session, job.name), moment) ?? { ms: moment.same ? 0 : 300, show: () => {} };
  if (moment.same && moment.how !== "done") return act;
  const list = chapter(session, job.name);
  if (moment.how === "done") {
    list.parentElement!.dataset.done = "";
    const old = session.before?.parts.find((part) => part.name === job.name)?.color, painted = old && job.color && old.toLowerCase() !== job.color.toLowerCase();
    if (!list.children.length) list.append(painted ? line("shape", "", "New color") : line("done", "", "Stays as it was"));
    return act;
  }
  const label = words(moment.key);
  tellStep(list, moment.how, label === job.name.toLowerCase() ? "" : label, moment.text, job.name);
  return act;
}

/** The critic's round: it prints the model layer by layer in its head, and ticks off what it looked at. */
function judge(session: Session, { shown, mesh, supports }: Finished): void {
  session.phase = "critic";
  say("The critic is checking it", "Printing it in its head, layer by layer…");
  // Good news is told once, and only when it's true for every piece.
  const all = found(shown), problems = all.filter((check) => check.result !== "pass" || check.helped);
  const good = [...new Map(all.filter(({ id }) => !problems.some((check) => check.id === id)).map((check) => [check.id, check])).values()];
  const lines = [...good, ...problems].map(verdictLine);
  const list = h("ul", { class: "checks" });
  $("story").append(h("section", { class: "critic" }, h("h3", {}, "The critic"), list));
  const sweep = session.bench?.inspect(mesh, shown, supports) ?? { ms: 1200, show: () => {} }, { before } = session;
  session.act = { ms: sweep.ms, show: (t) => {
    sweep.show(t);
    while (list.children.length < Math.floor(t * lines.length)) { list.append(lines[list.children.length]!); follow(); }
    if (t < 1) return;
    // What the critic found last time and doesn't find any more gets crossed out.
    const open = new Set(problems.filter((check) => check.result !== "pass").flatMap(places));
    if (before) for (const old of $("story").querySelectorAll<HTMLElement>(".said [data-check]")) if (!JSON.parse(old.dataset.check!).some((place: string) => open.has(place))) { old.dataset.result = "pass"; fill(old, icon(ICONS.good, 18, 2), h("span", {}, "Solved: ", h("s", {}, old.textContent ?? ""))); }
    const held = shown.result === "pass" && !!supports;
    // The card in the chat has no room for the list, so it tells what's most wrong.
    const worst = problems.find((check) => check.result === shown.result)?.text ?? "";
    say(held ? "Ready to print, with supports" : VERDICT[shown.result], shown.result === "pass" ? "" : isFull() ? "Baldwin got this list too, so it can fix it." : worst);
    $("live").dataset.result = shown.result;
    // Time to read it, then the editor opens by itself.
    session.queue = [];
    fill($("live-buttons"), button("Open the editor", () => end(session, { shown, mesh })));
    setTimeout(() => end(session, { shown, mesh }), shown.result === "pass" ? 2000 : 4000);
  } };
  session.at = 0;
}

type Verdict = Shown["pieces"][number]["checks"][number] & { who: string[] };
/** Everything the critic looked at. Pieces that are alike, such as four legs, often have the same problem. That's told once, with their names. */
function found({ pieces }: Shown): Verdict[] {
  const all = new Map<string, Verdict>();
  for (const { name, checks } of pieces) for (const check of checks) {
    const key = JSON.stringify(check), same = all.get(key);
    if (same) same.who.push(name); else all.set(key, { ...check, who: [name] });
  }
  return [...all.values()].map((one) => ({ ...one, text: pieces.length > 1 && (one.result !== "pass" || one.helped) ? `${capital(listed(one.who))}: ${one.text}` : one.text }));
}
const listed = (pieces: string[]) => named(pieces.map((name) => small(pieceName(name))));
const named = (names: string[]) => (names.length > 4 ? `${names.length} pieces` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]!);
const places = ({ id, who }: Verdict) => who.map((name) => `${name}, ${id}`);
const verdictLine = (one: Verdict) => h("li", { "data-result": one.result, "data-check": JSON.stringify(places(one)) }, icon(MARK[one.result], 18, 2), h("span", {}, one.text));

// The words beside the picture

function say(title: string, below: string): void {
  $("live-title").textContent = title;
  delete $("live").dataset.result;
  status(below);
}
const status = (words: string) => { const now = $("live-now"); if (now.textContent !== words) now.textContent = words; };

/** In a change, a part keeps its colour unless Claude sends a new one. */
const colorOf = ({ jobs, before }: Session, name: string) => jobs.find((job) => job.name === name)?.color ?? before?.parts.find((part) => part.name === name)?.color ?? SILVER;

function chapter(session: Session, name: string): HTMLElement {
  const had = [...$("story").querySelectorAll<HTMLElement>("section[data-part]")].find((section) => section.dataset.part === name), color = colorOf(session, name);
  if (had) { had.style.setProperty("--swatch", color); return had.querySelector("ol")!; }
  const list = h("ol", {});
  $("story").append(h("section", { "data-part": name, style: `--swatch: ${color}` }, h("h3", {}, h("i", {}), capital(name), icon(ICONS.good, 16, 2.2)), list));
  return list;
}

const small = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
/** "Hole: cylinder, 11 mm wide", or only "Cylinder, 11 mm wide" when it's about the part itself. */
const line = (how: Moment["how"], label: string, text: string) =>
  h("li", { "data-how": how }, icon(LOOKS[how], 16, 2), h("span", {}, label && h("b", {}, capital(label)), label ? `: ${small(text)}` : text));

function tellStep(list: HTMLElement, how: Moment["how"], label: string, text: string, part: string): void {
  const made = line(how, label, text);
  for (const old of $("story").querySelectorAll<HTMLElement>("[data-now]")) delete old.dataset.now;
  made.dataset.now = "";
  list.append(made);
  status(`${capital(part)}${label && `, ${label}`}: ${small(text)}`);
  follow();
}

/** The sizes Claude picks come first in its request. In a change, only what gets a new value is worth telling. */
function drawSizes({ before, changing }: Session, sliders: ReturnType<typeof slidersSoFar>): void {
  const lines = Object.entries(sliders).flatMap(([name, { label, value, unit }]) => {
    const old = before?.sliders[name]?.value, size = sized(value, unit);
    return changing && (!before || old === value) ? [] : [h("li", {}, h("span", {}, label), h("b", {}, old === undefined ? size : `${old} → ${size}`))];
  });
  let list = $("story").querySelector<HTMLElement>(".sizes ul");
  if (!lines.length || list?.children.length === lines.length) return;
  if (!list) { list = h("ul", {}); $("story").prepend(h("section", { class: "sizes" }, h("h3", {}, changing ? "New sizes" : "Sizes you can change later"), list)); }
  list.append(...lines.slice(list.children.length));
}

/** Keeps the newest line in view, unless someone scrolled up to read. */
function follow(): void {
  const box = $("story");
  if (box.scrollHeight - box.scrollTop - box.clientHeight < 160) box.scrollTop = box.scrollHeight;
}
