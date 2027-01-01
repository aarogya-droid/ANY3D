import { spunOutline } from "../engine/steps.ts";
import type { Vec2 } from "../engine/vec.ts";
import { fill, h, iconButton, ICONS } from "./ui.ts";

/**
 * The parts of a tool's panel where people draw or type exact sizes. They keep themselves up to date
 * instead of being drawn again, so a drag isn't cut off and a click on the next box isn't lost.
 */

const tidy = (v: number) => Math.round(v * 100) / 100;

/** A small box for one exact number. `put` changes what it shows without telling anyone. */
function exact(key: string, label: string, min: number, max: number, set: (v: number) => void, enter: () => void): { box: HTMLInputElement; put: (v: number) => void } {
  let now = 0;
  const put = (v: number) => { now = v; box.value = String(tidy(v)); };
  const take = (v: number) => { const next = Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : now, same = tidy(next) === tidy(now); if (same) put(now); else { put(next); set(next); } };
  const read = () => take(box.value.trim() ? Number(box.value.replace(",", ".")) : NaN);
  const box = h("input", {
    type: "text", inputmode: "decimal", "data-key": key, "aria-label": label, onChange: read,
    onKeydown: (event: KeyboardEvent) => {
      const way = { ArrowUp: 1, ArrowDown: -1 }[event.key];
      if (way) { event.preventDefault(); take(now + way); }
      if (event.key === "Enter") { read(); enter(); }
    },
  });
  return { box, put };
}

const row = (...cells: (Node | string)[]) => h("div", { class: "exact" }, ...cells.map((cell) => (typeof cell === "string" ? h("span", {}, cell) : cell)));

// Lines

interface Lines { points: Vec2[]; curve: boolean; /** Where the first point is, from the middle of the face. */ start?: { at: Vec2; move: (to: Vec2) => void } | undefined; changed: () => void; enter: () => void }

/** Exact lengths and directions of drawn lines, or exact places of the points of a curve. */
export function lineSizes({ points, curve, start, changed, enter }: Lines): HTMLElement {
  const closing = h("p", { class: "soft" }), fields: (() => void)[] = [];
  const sync = () => { for (const field of fields) field(); const [a, b] = [points[0]!, points.at(-1)!]; closing.textContent = curve || points.length < 3 ? "" : `Direction 0 is to the right and 90 is up. The last line closes the shape by itself, and it's ${tidy(Math.hypot(a[0] - b[0], a[1] - b[1]))} mm.`; };
  const field = (key: string, label: string, min: number, max: number, get: () => number, set: (v: number) => void) => {
    const { box, put } = exact(key, label, min, max, (v) => { set(v); sync(); changed(); }, enter);
    fields.push(() => put(get()));
    return box;
  };
  /** Changes one line and carries everything after it along, so the other lines keep their length and direction. */
  const redirect = (i: number, long: number, angle: number) => {
    const from = points[i]!, old = points[i + 1]!, a = (angle * Math.PI) / 180, by: Vec2 = [from[0] + long * Math.cos(a) - old[0], from[1] + long * Math.sin(a) - old[1]];
    for (let k = i + 1; k < points.length; k++) points[k] = [points[k]![0] + by[0], points[k]![1] + by[1]];
  };
  const long = (i: number) => Math.hypot(points[i + 1]![0] - points[i]![0], points[i + 1]![1] - points[i]![1]);
  const angle = (i: number) => { const a = (Math.atan2(points[i + 1]![1] - points[i]![1], points[i + 1]![0] - points[i]![0]) * 180) / Math.PI; return tidy(a < -0.005 ? a + 360 : Math.max(0, a)); };
  const rows = points.slice(1).map((_, i) => curve
    ? row(`Point ${i + 2}`, field(`right-${i}`, `Point ${i + 2}, right, mm`, -300, 300, () => points[i + 1]![0], (v) => { points[i + 1]![0] = v; }), field(`up-${i}`, `Point ${i + 2}, up, mm`, -300, 300, () => points[i + 1]![1], (v) => { points[i + 1]![1] = v; }))
    : row(`Line ${i + 1}`, field(`long-${i}`, `Line ${i + 1}, length, mm`, 0.5, 300, () => long(i), (v) => redirect(i, v, angle(i))), field(`angle-${i}`, `Line ${i + 1}, direction, degrees`, -360, 360, () => angle(i), (v) => redirect(i, long(i), v))));
  const made = h("div", { class: "sizes" },
    start && row("", "Right, mm", "Up, mm"),
    start && row("Start", field("start-right", "Start, right of the middle, mm", -300, 300, () => start.at[0], (v) => { start.at[0] = v; start.move(start.at); }), field("start-up", "Start, up from the middle, mm", -300, 300, () => start.at[1], (v) => { start.at[1] = v; start.move(start.at); })),
    rows.length > 0 && row("", curve ? "Right, mm" : "Length, mm", curve ? "Up, mm" : "Direction, °"), ...rows, closing);
  sync();
  return made;
}

// Half outlines

const WIDE = 240, TALL = 190, EDGE = 14;
const svg = <K extends keyof SVGElementTagNameMap>(tag: K, props: Record<string, string | number>, ...children: Node[]): SVGElementTagNameMap[K] => {
  const made = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(props)) made.setAttribute(key, String(value));
  made.append(...children);
  return made;
};

interface Half { points: Vec2[]; smooth: boolean; cut: boolean; changed: () => void; enter: () => void }

/** A pad to draw half of a round shape on, with the exact sizes of every point under it. */
export function profilePad({ points, smooth, cut, changed, enter }: Half): HTMLElement {
  const shape = svg("path", { class: "shape" }), dots = svg("g", {}), rows = h("div", { class: "sizes" });
  const face = cut ? EDGE : TALL - EDGE, pad = svg("svg", { class: "pad", viewBox: `0 0 ${WIDE} ${TALL}`, role: "img", "aria-label": "Half of the shape, seen from the side. The boxes under it change it too." },
    svg("rect", { class: "ground", x: 0, y: cut ? EDGE : face, width: WIDE, height: cut ? TALL - EDGE : EDGE }), shape,
    svg("line", { class: "middle", x1: WIDE / 2, x2: WIDE / 2, y1: 0, y2: TALL }), dots);
  let scale = 1, held = -1, puts: (() => void)[] = [];
  const fit = () => { scale = Math.min((WIDE / 2 - EDGE) / (Math.max(8, ...points.map(([r]) => r)) * 1.2), (TALL - EDGE * 2) / (Math.max(8, ...points.map(([, up]) => up)) * 1.15)); };
  const x = (r: number) => WIDE / 2 + r * scale, y = (up: number) => (cut ? face + up * scale : face - up * scale);

  const draw = () => {
    const half = spunOutline(points, smooth, 0), whole = [...half, ...half.map(([r, up]): Vec2 => [-r, up]).reverse()];
    shape.setAttribute("d", `M${whole.map(([r, up]) => `${tidy(x(r))} ${tidy(y(up))}`).join("L")}Z`);
    dots.replaceChildren(...points.map(([r, up], i) => svg("circle", { cx: x(r), cy: y(up), r: i === held ? 8 : 6 })));
    for (const put of puts) put();
  };
  const list = () => {
    puts = [];
    const field = (i: number, k: 0 | 1, label: string) => {
      const times = k ? 1 : 2, { box, put } = exact(`profile-${i}-${k}`, `Point ${i + 1}, ${label}, mm`, i || k ? 0 : 1, 300 * times, (v) => { points[i]![k] = v / times; fit(); draw(); changed(); }, enter);
      puts.push(() => put(points[i]![k] * times));
      return box;
    };
    fill(rows, row("", "Across, mm", "Height, mm", ""), ...points.map((_, i) => row(`Point ${i + 1}`, field(i, 0, "across"), i ? field(i, 1, "height") : "0",
      i && points.length > 2 ? iconButton(ICONS.close, `Remove point ${i + 1}`, () => { points.splice(i, 1); refresh(); }, { "data-key": `profile-remove-${i}` }) : "")));
  };
  const refresh = () => { fit(); list(); draw(); changed(); };

  /** Where a finger or mouse is on the drawing: how far from the middle, and how far from the face. */
  const spot = (event: PointerEvent): Vec2 => {
    const at = new DOMPoint(event.clientX, event.clientY).matrixTransform(pad.getScreenCTM()!.inverse()), half = (v: number) => Math.round(v * 2) / 2;
    return [half(Math.min(300, Math.max(0, Math.min(WIDE / 2 - 3, Math.abs(at.x - WIDE / 2)) / scale))), half(Math.min(300, Math.max(0, Math.min(TALL - EDGE - 3, cut ? at.y - face : face - at.y) / scale)))];
  };
  const far = ([r, up]: Vec2, [a, b]: Vec2) => Math.hypot(r - a, up - b) * scale;
  const move = (event: PointerEvent) => {
    if (held < 0) return;
    const [r, up] = spot(event);
    points[held] = held ? [r, up] : [Math.max(1, r), 0];
    draw(); changed();
  };
  const drop = () => { if (held < 0) return; held = -1; fit(); draw(); };
  pad.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button) return;
    event.preventDefault();
    const at = spot(event), near = points.map((point) => far(point, at)), best = near.indexOf(Math.min(...near));
    if (near[best]! < 15) held = best;
    else if (points.length < 40) {
      // A new point goes into the stretch it's closest to, or on top when it's above the last one.
      const away = points.slice(1).map((b, i) => { const a = points[i]!, dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((at[0] - a[0]) * dx + (at[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))); return far([a[0] + dx * t, a[1] + dy * t], at); });
      held = near.at(-1)! <= Math.min(...away) + 0.01 ? points.length : away.indexOf(Math.min(...away)) + 1;
      points.splice(held, 0, at);
      list();
    } else return;
    pad.setPointerCapture(event.pointerId);
    move(event);
  });
  pad.addEventListener("pointermove", move);
  pad.addEventListener("pointerup", drop);
  pad.addEventListener("pointercancel", drop);

  fit(); list(); draw();
  return h("div", { class: "lathe" }, h("div", {}, pad as unknown as HTMLElement, h("p", { class: "soft" }, "Drag the dots. Tap beside the line to add one.")), rows);
}
