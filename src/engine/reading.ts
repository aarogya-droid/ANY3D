/** Reads a part's code while Claude is still writing it. The 3D view uses this too, so it imports nothing. */

/** The code up to `end` can probably run. `names` are the things it has made by then. */
export interface Beginning { end: number; names: string[] }

/** Every place where what's there so far could run: after a call, a block or a statement. */
export function beginnings(code: string): Beginning[] {
  // The code with everything inside brackets, text and comments blanked out. Places stay the same.
  let bare = "", depth = 0, quote = "";
  const ends: number[] = [];
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    let kept = " ";
    if (quote) {
      if (c === "\\") { bare += " "; i++; }
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "/" && (code[i + 1] === "/" || code[i + 1] === "*")) {
      const line = code[i + 1] === "/", close = code.indexOf(line ? "\n" : "*/", i + 2);
      if (close < 0) break;
      const next = line ? close : close + 2;
      bare += " ".repeat(next - i);
      i = next - 1;
      continue;
    } else if ("([{".includes(c)) { if (depth++ === 0) kept = c; }
    else if (")]}".includes(c)) { if (--depth === 0) { kept = c; ends.push(i + 1); } }
    else if (depth === 0) {
      kept = c;
      if (c === ";" && ends.at(-1) !== i) ends.push(i + 1);
    }
    bare += kept;
  }
  return ends.map((end) => ({ end, names: namesIn(bare.slice(0, end)) }));
}

// Claude's request comes in letter by letter. The app closes what's still open, so the last thing in every list or group may be half written.

/** One part of the request, as far as it's written. `ready` means nothing about it can change any more. */
export interface PartSoFar { name: string; color?: string; code?: string; steps?: unknown[]; ready: boolean }
type Input = Record<string, unknown>;

/** Whether a value is there and complete. */
export const settled = (input: Input, key: string, whole: boolean): boolean => key in input && (whole || Object.keys(input).at(-1) !== key);

export function partsSoFar(input: Input, whole: boolean): PartSoFar[] {
  const list = Array.isArray(input.parts) ? (input.parts as unknown[]).filter((part): part is Input => typeof part === "object" && part !== null) : [], over = whole || settled(input, "parts", false);
  return list.flatMap((part, i): PartSoFar[] => {
    const ready = over || i < list.length - 1, { name, color, code, steps } = part;
    if (typeof name !== "string" || !settled(part, "name", ready)) return [];
    return [{ name, ready, ...(typeof color === "string" && settled(part, "color", ready) && { color }), ...(typeof code === "string" && { code }), ...(Array.isArray(steps) && ready && { steps }) }];
  });
}

export function slidersSoFar(input: Input, whole: boolean): Record<string, { label: string; value: number; unit?: string }> {
  const all = Object.entries((typeof input.sliders === "object" && input.sliders) || {}) as [string, { label: string; value: number } | null][];
  return Object.fromEntries((settled(input, "sliders", whole) ? all : all.slice(0, -1)).flatMap(([name, slider]) => (typeof slider?.value === "number" ? [[name, slider]] : [])));
}

/** The sizes this code reads so far, such as p.width. Null means it could be any of them, as in "const { width } = p". */
export function sizesIn(code: string): string[] | null {
  if (/(?<![\w$.])p(?![\w$]|\s*\.)/.test(code)) return null;
  // A name at the very end may only be half written.
  return [...new Set([...code.matchAll(/(?<![\w$.])p\s*\.\s*([A-Za-z]\w*)(?=\W)/g)].map(([, name]) => name!))];
}

/** The parts a change takes away. */
export function removedSoFar(input: Input, whole: boolean): string[] {
  const all = (Array.isArray(input.remove) ? input.remove : []).filter((name): name is string => typeof name === "string");
  return settled(input, "remove", whole) ? all : all.slice(0, -1);
}

/** Names that only mean something to whoever wrote the code. */
const EMPTY = /^(one|all|out|tmp|temp|res|result|shape|solid|obj|thing|part|item|acc|final)$/;
/** "cableSlot" becomes "cable slot". Names that say nothing, such as "s" or "tmp", become "". */
export function words(name: string): string {
  const said = name.replace(/([a-z])([A-Z0-9])/g, "$1 $2").replace(/[_$]+/g, " ").trim().toLowerCase();
  return said.length > 2 && !EMPTY.test(said) ? said : "";
}

const DECLARING = /\b(?:const|let|var)\b((?:(?!\b(?:const|let|var|return|for|if|while|function)\b)[^;])*)/g;
function namesIn(bare: string): string[] {
  const found = [...bare.matchAll(DECLARING)].flatMap(([, list]) => [...list!.matchAll(/(?:^|,)\s*([A-Za-z_$][\w$]*)\s*(?=[=,]|$)/g)].map(([, name]) => name!));
  return [...new Set(found)];
}
