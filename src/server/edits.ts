import type { Built, Model, Part } from "../engine/engine.ts";
import { ModelError } from "../engine/sandbox.ts";
import { stepName, type Step } from "../engine/steps.ts";
import type { HandChange } from "./schema.ts";

const MOST_PARTS = 24;

/** Claude's edit: only the parts it names change. Steps made by hand stay unless it sends new ones. */
export function applyEdit(model: Model, edit: { parts: (Omit<Part, "code"> & { code?: string | undefined })[]; remove: string[]; sliders?: Model["sliders"] | undefined; name?: string | undefined }): Model {
  const names = new Set(model.parts.map((part) => part.name));
  const unknown = edit.remove.find((name) => !names.has(name));
  if (unknown) throw new ModelError(`There is no part called "${unknown}". Parts: ${[...names].join(", ")}.`);
  const changed = new Map(edit.parts.map((part) => [part.name, part]));
  const parts = model.parts.filter((part) => !edit.remove.includes(part.name)).map((part): Part => {
    const next = changed.get(part.name);
    changed.delete(part.name);
    // Whatever the edit leaves out stays as it was.
    return next ? { ...part, ...next, code: next.code ?? part.code } : part;
  });
  for (const part of changed.values()) {
    if (!part.code) throw new ModelError(`"${part.name}" is a new part, so it needs code. Parts: ${[...names].join(", ")}.`);
    parts.push({ ...part, code: part.code });
  }
  if (!parts.length) throw new ModelError("That would remove every part.");
  if (parts.length > MOST_PARTS) throw new ModelError(`A model can have up to ${MOST_PARTS} parts.`);
  return { name: edit.name ?? model.name, sliders: { ...model.sliders, ...edit.sliders }, parts };
}

/** A change made in the editor. `check` says which step has to work, or the change isn't saved. */
export interface HandEdit { model: Model; label: string; check?: { part: string; step: number }; selected?: string | null }

export function applyByHand(model: Model, change: HandChange, before: () => Promise<Built>): Promise<HandEdit> | HandEdit {
  const find = (name: string): Part => {
    const part = model.parts.find((p) => p.name === name);
    if (!part) throw new ModelError(`There's no part called "${name}" any more.`);
    return part;
  };
  const swap = (part: Part, next: Part[]): Model => ({ ...model, parts: model.parts.flatMap((p) => (p === part ? next : [p])) });
  const room = () => { if (model.parts.length >= MOST_PARTS) throw new ModelError(`A model can have up to ${MOST_PARTS} parts.`); };

  switch (change.do) {
    case "sliders": {
      const sliders = { ...model.sliders }, said: string[] = [];
      for (const [name, value] of Object.entries(change.values)) {
        const slider = sliders[name];
        if (!slider) throw new ModelError(`There is no slider called "${name}".`);
        const next = Math.min(slider.max, Math.max(slider.min, slider.unit === "" ? Math.round(value) : value));
        sliders[name] = { ...slider, value: next };
        said.push(`${slider.label} ${next}${slider.unit === undefined || slider.unit === "mm" ? " mm" : slider.unit}`);
      }
      return { model: { ...model, sliders }, label: said.join(", ") };
    }
    case "steps": {
      const part = find(change.part), old = part.steps ?? [], { steps } = change;
      const at = steps.findIndex((step, i) => JSON.stringify(step) !== JSON.stringify(old[i]));
      if (at < 0 && steps.length === old.length) throw new ModelError("Nothing changed.");
      const gone = at < 0 ? old.at(-1) : steps.length < old.length ? old[at] : undefined, now = steps[at];
      const what = gone ? `Removed ${stepName(gone)}` : now!.off && !old[at]?.off ? `Turned off ${stepName(now!)}` : stepName(now!);
      return { model: swap(part, [{ ...part, steps }]), label: `${part.name}: ${what}`, ...(!gone && !now!.off && { check: { part: part.name, step: at } }) };
    }
    case "part": {
      const part = find(change.part), { name = part.name, color = part.color, piece } = change;
      if (name !== part.name && model.parts.some((p) => p.name === name)) throw new ModelError(`There's already a part called "${name}".`);
      const next: Part = { ...part, name, ...(color && { color }), ...(piece && { piece }) };
      const changed = swap(part, [next]);
      // Other parts may cut this one out of themselves, so they need its new name.
      if (name !== part.name) changed.parts = changed.parts.map((p) => (p.steps ? { ...p, steps: p.steps.map((step): Step => (step.kind === "cutaway" && step.part === part.name ? { ...step, part: name } : step)) } : p));
      return { model: changed, label: name !== part.name ? `Renamed ${part.name} to ${name}` : piece ? `${name}: joined to other parts or apart` : `${name}: new color`, selected: name };
    }
    case "remove": {
      const part = find(change.part);
      if (model.parts.length === 1) throw new ModelError("This is the only part, so it has to stay.");
      return { model: swap(part, []), label: `Removed ${part.name}`, selected: null };
    }
    case "copy": {
      room();
      const part = find(change.part), name = freeName(model, part.name);
      return before().then((built) => {
        const box = built.parts.find((p) => p.name === part.name)!.box, x = Math.ceil(box.max[0] - box.min[0] + 5);
        return { model: swap(part, [part, { ...part, name, piece: name, steps: [...(part.steps ?? []), { kind: "move", x, y: 0, z: 0 }] }]), label: `Copied ${part.name}`, selected: name };
      });
    }
    case "split": {
      room();
      const part = find(change.part), name = freeName(model, part.name);
      const half = (side: 1 | -1): Step[] => [...(part.steps ?? []), { kind: "slice", axis: change.axis, at: change.at, side }];
      return { model: swap(part, [{ ...part, steps: half(-1) }, { ...part, name, piece: name, steps: half(1) }]), label: `Split ${part.name}`, check: { part: part.name, step: (part.steps ?? []).length } };
    }
    case "add": {
      room();
      const { shape, x, y, z, to, piece } = change, name = freeName(model, shape, true);
      const code = { block: `return box(${x}, ${y}, ${z});`, cylinder: `return cylinder(${x}, ${z});`, ball: `return ball(${x}).move(0, 0, ${x / 2});`, cone: `return cylinder(${x}, ${z}, { d2: ${Math.max(1, x * 0.2)} });` }[shape];
      const steps: Step[] = to.some((v) => v !== 0) ? [{ kind: "move", x: to[0], y: to[1], z: to[2] }] : [];
      return { model: { ...model, parts: [...model.parts, { name, code, piece: piece ?? name, steps }] }, label: `Added a ${shape}`, selected: name };
    }
  }
}

/** "arm" becomes "arm 2", then "arm 3". */
function freeName(model: Model, wanted: string, plainFirst = false): string {
  const names = new Set(model.parts.map((part) => part.name)), base = wanted.replace(/ \d+$/, "").slice(0, 36);
  if (plainFirst && !names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** What a project started without Claude begins as. */
export const blank = (name: string): Model => ({ name, sliders: {}, parts: [{ name: "block", code: "return box(40, 40, 20);" }] });
