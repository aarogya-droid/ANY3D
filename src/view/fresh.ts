import { settled } from "../engine/reading.ts";
import * as editor from "./editor.ts";
import { askClaude, call, host, IN_CHAT, randomId } from "./host.ts";
import * as live from "./live.ts";
import type { Followed } from "./shown.ts";
import { $, appear, button, fill, h, icon, ICONS } from "./ui.ts";

/**
 * The empty page of a new design: a box to type in, and then everything that gets built. Only Claude's own app
 * can start Claude, so the words go to its chat. What Claude makes opens in a view of its own, in this one's
 * place or in another tab. That view passes on what it hears, so a page that's still there shows it too.
 */

type Input = Record<string, unknown>;
interface Page {
  /** The words that went to the chat from here, and whether Claude's app took them. */
  sent: string; passed: boolean;
  /** When it started listening, by the server's clock. The first answer says so. */
  since: number | undefined;
  /** The last request it heard about, how much of it, and the name of the design in it. */
  call: string; step: number; name: string;
  /** Whether that request is on screen, and whether its model is saved. Then only the end of its story is left. */
  showing: boolean; ending: boolean;
  /** The design that was made here. From then on the page shows what Claude changes about it. */
  made: { model_id: string; version: number } | undefined;
  /** When there was last any news, and whether it has been quiet for so long that people may need help. */
  newsAt: number; late: boolean;
}

/** It names the app, or Claude may pick another way to make something. */
const ASK = "Use ANY3D to make this: ";
const HELP = "Nothing yet? Check that the message was sent. If Claude says ANY3D is switched off, turn on ANY3D and its tools in the + menu next to the message box.";
const SECOND = 1000, MINUTE = 60 * SECOND;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

let page: Page | undefined;

/** Made once, so nothing that's typed gets lost when the page is drawn again. */
const words = h("textarea", {
  id: "words", rows: 1, maxlength: 1000, placeholder: "Type your idea here",
  onInput: () => { sendIt.disabled = !words.value.trim(); },
  onKeydown: (event: KeyboardEvent) => {
    // Some languages are typed with a list of words to pick from, and Enter picks one.
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    sendIt.click();
  },
});
const sendIt: HTMLButtonElement = h("button", { type: "button", class: "main", "aria-label": "Send", title: "Send", onClick: () => void send(words.value.trim()) }, icon(ICONS.send, 20, 2.2));

/** Opens an empty page. An idea that's picked from the list is sent right away. */
export function open(idea = ""): void {
  if (idea) return void send(idea);
  begin();
  showBox();
}
export const isOpen = (): boolean => !!page;
export function leave(): void {
  page = undefined;
  editor.blank(false);
}

function begin(sent = ""): Page {
  const now: Page = page = { sent, passed: true, since: undefined, call: "", step: 0, name: "", showing: false, ending: false, made: undefined, newsAt: performance.now(), late: false };
  void listen(now);
  return now;
}

async function send(idea: string): Promise<void> {
  if (!idea) return;
  const now = begin(idea);
  showWaiting(now);
  now.passed = await askClaude(ASK + idea);
  // It can take a while before someone answers Claude. By then they may be changing their words here.
  if (page === now && !now.passed && !now.showing && !now.made && !words.isConnected) showWaiting(now);
}

// What's on the page before there's anything to see

function empty(...children: Parameters<typeof fill>[1][]): void {
  editor.blank(true);
  $<HTMLInputElement>("name").value = "New design";
  fill($("ask"), ...children);
  appear($("ask").children, 40);
}

function showBox(text = ""): void {
  words.value = text;
  sendIt.disabled = !text;
  empty(h("label", { for: "words" }, "What do you want to make?"), h("div", { class: "box" }, words, sendIt));
  words.focus({ preventScroll: true });
}

function showWaiting({ sent, passed, late }: Page): void {
  const text = h("p", { class: "sent" }, passed ? sent : ASK + sent), title = h("h2", { role: "status" }, passed ? "Now look at Claude's chat" : "Type this in Claude's chat");
  empty(...(passed ? [text, title] : [title, text]),
    h("p", { class: "soft" }, `${passed ? IN_CHAT : "Your words couldn't be passed on from here."} Then your design gets built right here.`),
    late && h("p", { class: "soft" }, HELP),
    h("div", { class: "pair" }, button("Change the words", () => showBox(sent)), late && passed && button("Send it again", () => void send(sent))));
}

// Following what Claude builds

/** Asks the server for news for as long as this page is there. */
async function listen(now: Page): Promise<void> {
  const quiet = () => performance.now() - now.newsAt;
  for (let failures = 0; page === now && failures < 10 && quiet() < 60 * MINUTE;) {
    // What Claude is still making for this view itself belongs to an earlier question, so that comes first.
    if (performance.now() > busyUntil) {
      const { since, call: known, step, sent, made } = now;
      try {
        const news = await call<Followed>("follow_design", { ...(since !== undefined && { since }), ...(known && { call: known, step }), asked: !!sent, ...made });
        failures = 0;
        if (page === now) take(now, news);
      } catch (error) {
        console.error(error);
        failures++;
      }
    }
    if (page !== now) return;
    if (now.showing && !now.ending && quiet() > 3 * MINUTE) halt(now, "Nothing new for a while. Look at Claude's chat to see what happened.");
    // Once it heard of any request, the message did arrive.
    if (now.sent && !now.late && !now.call && !now.made && quiet() > MINUTE) {
      now.late = true;
      if (!words.isConnected) showWaiting(now);
    }
    await pause(failures ? 5 * SECOND : now.showing && !now.ending ? 700 : quiet() > 10 * MINUTE ? 10 * SECOND : 1.5 * SECOND);
  }
}

function take(now: Page, { since, writing, made }: Followed): void {
  now.since = since;
  // Someone who's typing here isn't waiting for what Claude makes from an earlier question.
  const typed = words.isConnected ? words.value.trim() : "";
  if (!now.showing && !now.made && typed && typed !== now.sent) return;
  if (writing) follow(now, writing);
  if (made) finish(now, made);
}

/** News that can't be shown yet isn't noted down, so the server tells it again. */
function follow(now: Page, { call, step, input, whole, stopped }: NonNullable<Followed["writing"]>): void {
  const other = call !== now.call;
  if (other && ((now.ending && live.isOn()) || editor.inUse())) return;
  Object.assign(now, { call, step, name: String(input.name ?? "").trim(), newsAt: performance.now() });
  if (stopped) { if (!other) halt(now, stopped); return; }
  if (other || !now.showing) {
    makeRoom(now);
    Object.assign(now, { showing: true, ending: false });
  }
  // The last words of a request can come in after its model is saved, and even after its story was told.
  if (!now.ending || live.isOn()) live.hear(input, whole, true);
}

function finish(now: Page, { input, ...which }: NonNullable<Followed["made"]>): void {
  if (now.showing && !now.ending) {
    // A design with another name is from before this request, unless that has been quiet for a while.
    if (!now.made && input && input.name !== now.name && performance.now() - now.newsAt < MINUTE) return;
    Object.assign(now, { made: which, ending: true, newsAt: performance.now() });
    // Opening a model to look at has no story.
    return void (live.isOn() ? live.finish(which) : editor.open(which));
  }
  if (now.ending && live.isOn()) return;
  const first = !now.made, inUse = !first && editor.inUse();
  if (!inUse) makeRoom(now);
  Object.assign(now, { made: which, ending: true, newsAt: performance.now() });
  if (inUse) return editor.outdated();
  void (first && input ? live.replay(input, which) : editor.open(which));
}

/** A change plays over the model that's there. A new design starts with nothing. */
function makeRoom(now: Page): void {
  live.leave();
  if (now.made) return;
  editor.blank(false);
  editor.forget();
}

/** It ended without a model. Claude often tries again by itself, and then that shows up here. */
function halt(now: Page, why: string): void {
  now.showing = false;
  if (live.isOn()) live.stop(why, () => { live.leave(); editor.forget(); showBox(now.sent); });
}

// The other side: a view that Claude opened for a request passes on what it hears

const mine = randomId();
let busyUntil = 0, streamed = false, wanted = true, passing = false, news: { input?: Input; whole?: boolean; stopped?: string } | undefined;

/** Claude's request to this view, as far as it's written. */
export function overhear(input: Input, whole: boolean): void {
  busyUntil = performance.now() + 3 * MINUTE;
  // Old chats send everything at once, and that isn't news.
  if (whole && !streamed) return;
  streamed = true;
  // Until the model_id is there, nobody can tell which design a change is about.
  if (!Object.keys(input).length || (host.context.toolInfo?.tool.name === "edit_model" && !settled(input, "model_id", whole))) return;
  pass({ input, whole });
}

/** That request is over. `stopped` is what went wrong, if anything did. */
export function overheard(stopped = ""): void {
  busyUntil = 0;
  if (stopped && streamed) pass({ stopped });
}

function pass(more: NonNullable<typeof news>): void {
  news = { ...news, ...more };
  if (!passing && wanted) void passOn();
}

/** One message at a time, always with the newest text. It stops for good when nobody is waiting. */
async function passOn(): Promise<void> {
  passing = true;
  while (news && wanted) {
    const now = news;
    news = undefined;
    ({ wanted } = await call<{ wanted: boolean }>("share_progress", { call: mine, ...now }).catch(() => ({ wanted: false })));
    await pause(400);
  }
  passing = false;
}
