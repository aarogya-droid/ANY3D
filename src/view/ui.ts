import type { Control, Value } from "./tools.ts";

export type Child = Node | string | false | null | undefined | 0;
type Props = Record<string, unknown>;

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** Makes an element. Names that start with "on" are events, and everything else is an attribute. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === "function") made.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    else if (value === true) made.setAttribute(key, "");
    else if (value !== undefined && value !== false && value !== null) made.setAttribute(key, String(value));
  }
  made.append(...children.filter((child): child is Node | string => !!child));
  return made;
}

/** Quick to start and soft to stop. */
export const EASE = "cubic-bezier(0.22, 0.9, 0.3, 1)";
export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Lets new things slide into place, one after another. Only for what really is new, or each redraw would flicker. */
export function appear(things: Iterable<Element>, gap = 0): void {
  if (calm()) return;
  [...things].forEach((thing, i) => thing.animate([{ opacity: 0, translate: "0 10px" }, { opacity: 1, translate: "0 0" }], { duration: 300, delay: Math.min(i, 11) * gap, easing: EASE, fill: "backwards" }));
}

/** Swaps what's inside, but keeps the keyboard and the scroll position where they were. */
export function fill(box: HTMLElement, ...children: Child[]): void {
  const focused = box.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined, { scrollTop } = box;
  box.replaceChildren(...children.filter((child): child is Node | string => !!child));
  box.scrollTop = scrollTop;
  if (focused) box.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
}

export function icon(d: string, size = 22, width = 1.6): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  for (const [key, value] of Object.entries({ width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": width, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(key, String(value));
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

export const ICONS = {
  undo: "M9 7l-5 5 5 5M4 12h10a6 6 0 0 1 6 6", redo: "M15 7l5 5-5 5M20 12H10a6 6 0 0 0-6 6",
  close: "M6 6l12 12M18 6 6 18", less: "M5 12h14", more: "M12 5v14M5 12h14", folder: "M3 6.500h6l2 2.500h10v10H3z", find: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  shown: "M2.500 12S6 6 12 6s9.500 6 9.500 6S18 18 12 18s-9.500-6-9.500-6zM12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z",
  hidden: "M4 4l16 16M9.500 6.400A9 9 0 0 1 12 6c6 0 9.500 6 9.500 6a16 16 0 0 1-3 3.500M6 8.200A16 16 0 0 0 2.500 12S6 18 12 18a9 9 0 0 0 3.500-.7",
  bigger: "M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7", smaller: "M13 5v6h6M11 19v-6H5M13 11l7-7M11 13l-7 7", back: "M15 5l-7 7 7 7",
  good: "M5 12.500l4.500 4.500L19 7.500", care: "M12 6v7M12 17.500h.01", bad: "M7 7l10 10M17 7 7 17", send: "M12 19V5M6 11l6-6 6 6",
};

/** Parts without a piece of their own are printed as "main", or as no name at all in a price. People need a real name. */
export const pieceName = (name: string) => { const known = !name || name === "main" ? "main piece" : name; return known.charAt(0).toUpperCase() + known.slice(1); };

/** "34 mm", "15°", or just "5" for counts. */
export const sized = (value: number | string, unit = "mm") => `${value}${unit === "mm" ? " mm" : unit}`;

export const button = (label: Child, action: () => void, props: Props = {}, ...more: Child[]) => h("button", { type: "button", onClick: action, ...props }, label, ...more);
export const iconButton = (d: string, label: string, action: () => void, props: Props = {}) => h("button", { type: "button", "aria-label": label, title: label, onClick: action, ...props, class: `icon ${props.class ?? ""}` }, icon(d));

/**
 * The right input for one setting of a tool. Numbers and text update themselves, because swapping
 * the whole panel while someone clicks the next button would swallow that click.
 */
export function controlRow(control: Control, value: Value, change: (value: Value, redraw: boolean) => void, enter: () => void): HTMLElement {
  const { key, label } = control;
  switch (control.type) {
    case "switch": return h("label", { class: "row" }, h("span", {}, label), h("input", { type: "checkbox", role: "switch", "data-key": key, checked: value === true, onChange: (event: Event) => change((event.target as HTMLInputElement).checked, true) }));
    case "text": return h("label", { class: "stack" }, h("span", {}, label), h("input", { type: "text", maxlength: 40, "data-key": key, value, onInput: (event: Event) => change((event.target as HTMLInputElement).value, false), onKeydown: (event: KeyboardEvent) => { if (event.key === "Enter") enter(); } }));
    case "choice": {
      const pick = (option: string) => () => change(option, true);
      if (control.options.length > 3 || control.options.some(([, name]) => name.length > 14)) return h("label", { class: "stack" }, h("span", {}, label), h("select", { "data-key": key, onChange: (event: Event) => change((event.target as HTMLSelectElement).value, true) }, ...control.options.map(([option, name]) => h("option", { value: option, selected: option === value }, name))));
      return h("div", { class: "stack", role: "group", "aria-label": label }, h("span", {}, label), h("div", { class: "segments" }, ...control.options.map(([option, name]) => button(name, pick(option), { "aria-pressed": String(option === value), "data-key": `${key}:${option}` }))));
    }
    case "number": {
      const { min, max, step, unit } = control, tidy = (v: number) => Math.round(Math.min(max, Math.max(min, v)) * 100) / 100;
      let now = Number(value);
      const show = (v: number) => { now = tidy(v); input.value = String(now); }, set = (v: number) => { show(v); change(now, false); };
      const nudge = (by: number) => () => set(now + by);
      const input: HTMLInputElement = h("input", {
        type: "text", inputmode: "decimal", "data-key": key, value: tidy(now), "aria-label": unit ? `${label}, ${unit}` : label,
        // Another setting changed this one along with it.
        onPut: (event: Event) => show((event as CustomEvent<number>).detail),
        onChange: (event: Event) => { const typed = Number((event.target as HTMLInputElement).value.replace(",", ".")); set(Number.isFinite(typed) ? typed : now); },
        onKeydown: (event: KeyboardEvent) => {
          const way = { ArrowUp: step, ArrowDown: -step }[event.key];
          if (way) { event.preventDefault(); nudge(way)(); }
          if (event.key === "Enter") { (event.target as HTMLInputElement).dispatchEvent(new Event("change")); enter(); }
        },
      });
      return h("div", { class: "row" }, h("span", {}, label), h("div", { class: "number" }, iconButton(ICONS.less, `${label}: less`, nudge(-step), { "data-key": `${key}-` }), h("span", { class: "value" }, input, unit && h("span", {}, unit)), iconButton(ICONS.more, `${label}: more`, nudge(step), { "data-key": `${key}+` })));
    }
  }
}
