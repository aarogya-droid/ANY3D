/**
 * What Claude is writing right now, for a New design page that waits for it. Claude's request opens a view of
 * its own, which hears it letter by letter and passes it on here. It's only held in memory, for a short time,
 * and only while such a page is waiting. That memory isn't always shared: online, or when two copies of us run
 * on one computer, the page can miss all of it. Then it finds the design once it's saved.
 */
export interface Writing {
  /** Which request this is. Claude may need more than one try. */
  call: string;
  /** Goes up with every bit that's passed on. */
  step: number;
  input: Record<string, unknown>; whole: boolean;
  /** What people are told when it ended without a model. Empty while it's going well. */
  stopped: string;
}

/** A page in a tab that nobody looks at may get to ask only once a minute. */
const PATIENCE = 90_000;
const waiting = new Map<string, number>(), writing = new Map<string, Writing & { person: string; from: number; at: number }>();

function forgetOld(): void {
  const old = Date.now() - PATIENCE;
  for (const [person, at] of waiting) if (at < old) waiting.delete(person);
  for (const [key, { at }] of writing) if (at < old) writing.delete(key);
}

/** Takes in a request as far as it's written. False means that nobody waits for it, and then it isn't held. */
export function passOn(person: string, call: string, { input, whole, stopped }: { input?: Writing["input"] | undefined; whole: boolean; stopped: string }): boolean {
  forgetOld();
  if (!waiting.has(person)) return false;
  const key = `${person} ${call}`, had = writing.get(key), at = Date.now();
  writing.set(key, { person, call, step: (had?.step ?? 0) + 1, input: input ?? had?.input ?? {}, whole: whole || !!had?.whole, stopped, from: had?.from ?? at, at });
  return true;
}

/**
 * What Claude started writing since a page opened: the newest request, unless the one that page is following
 * isn't finished yet. With `model` it's about changes to that design, and otherwise only about new ones.
 */
export function heard(person: string, since: number, following = "", model?: string): Writing | undefined {
  forgetOld();
  waiting.set(person, Date.now());
  const mine = [...writing.values()].filter((one) => one.person === person && one.from >= since && (model ? one.input.model_id === model : !("model_id" in one.input)));
  const found = mine.find((one) => one.call === following && !one.stopped && !one.whole) ?? mine.at(-1);
  return found && { call: found.call, step: found.step, input: found.input, whole: found.whole, stopped: found.stopped };
}

/** What Claude wrote and the design that came out of it have the same sizes and code. */
const recipe = ({ sliders, parts }: { sliders?: unknown; parts?: unknown }) =>
  JSON.stringify([Object.values(sliders ?? {}).map((slider) => slider?.value), Array.isArray(parts) && parts.map((part) => part?.code)]);

/**
 * Whether a design answers an earlier question: one with its name was already being written before that moment.
 * Asking for the same thing again often gives the same name again, so then what's in it decides.
 */
export function wasUnderWay(person: string, since: number, design: { name: string; sliders: unknown; parts: unknown }): boolean {
  const named = [...writing.values()].filter((one) => one.person === person && String(one.input.name).trim() === design.name);
  return named.some((one) => one.from < since) && !named.some((one) => one.from >= since && recipe(one.input) === recipe(design));
}
