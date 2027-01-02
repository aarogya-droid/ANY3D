import { AppBridge, PostMessageTransport, type McpUiHostContext } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { Model } from "../../src/engine/engine.ts";
import type { News } from "../ask-claude.ts";
import { closeJson, formatted } from "./text.ts";

/** The strictest rules a Claude app may use for views: nothing from outside, no eval. */
const RULES = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self' data:; connect-src 'none'";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const checked = (id: string) => $<HTMLInputElement>(id).checked;
const saving = () => $<HTMLSelectElement>("saving").value, messages = () => $<HTMLSelectElement>("messages").value;
const api = async (path: string, body?: unknown) => {
  const response = await fetch(`/api/${path}`, body ? { method: "POST", body: JSON.stringify(body) } : {});
  if (!response.ok) throw new Error(await response.text());
  return response.json();
};
const log = (what: string, detail: unknown) => { $("log").textContent = `${what}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}\n${$("log").textContent}`.slice(0, 6000); };
const theme = () => (checked("dark") ? "dark" : "light");
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const add = <T extends HTMLElement>(made: T): T => { $("chat").append(made); made.scrollIntoView({ block: "end" }); return made; };
const line = (text: string, mine = false) => {
  const made = Object.assign(document.createElement(mine ? "div" : "p"), { className: mine ? "me" : "" });
  made.append(mine ? Object.assign(document.createElement("span"), { textContent: text }) : text);
  add(made);
};
/** Closing the editor leaves nothing on that side, so this says how to get it back. */
const closed = Object.assign(document.createElement("p"), { className: "status-closed", textContent: "The editor is closed. Tap its button above to open it again." });
let open: AppBridge | undefined;
/** What the open view last told Claude, such as which part was tapped. It goes along with the next message. */
let note = "", noteSent = "";

/** Opens our view the way Claude does: beside the chat, or as a card in it. */
async function openView(name: string): Promise<AppBridge> {
  const { text: html } = await api("view", { name }), beside = !checked("card"), frame = document.createElement("iframe");
  frame.sandbox.add("allow-scripts", ...(checked("locked") ? [] : ["allow-same-origin"]));
  frame.title = "ANY3D";
  const move = (full: boolean) => { $("panel").hidden = !full; };
  closed.remove();
  if (beside) { $("panel").replaceChildren(frame); move(true); }
  else $("chat").append(frame);

  const size = (full: boolean) => (full ? { width: frame.clientWidth, height: frame.clientHeight } : { maxHeight: 640, maxWidth: 720 });
  const context: McpUiHostContext = {
    toolInfo: { tool: { name, inputSchema: { type: "object" } } }, theme: theme(), displayMode: beside ? "fullscreen" : "inline", availableDisplayModes: ["inline", "fullscreen"], containerDimensions: size(beside),
    platform: "web", deviceCapabilities: { touch: navigator.maxTouchPoints > 0, hover: matchMedia("(hover: hover)").matches }, locale: "en-US",
  };
  const bridge = new AppBridge(null, { name: "Practice chat", version: "1" }, { openLinks: {}, serverTools: {}, logging: {}, updateModelContext: { text: {} }, ...(messages() !== "missing" && { message: { text: {} } }), ...(saving() !== "missing" && { downloadFile: {} }) }, { hostContext: context });
  const ready = new Promise<void>((done) => bridge.addEventListener("initialized", () => done()));
  bridge.addEventListener("sizechange", ({ height }) => { if (height && frame.parentElement === $("chat")) frame.style.height = `${height}px`; });
  bridge.oncalltool = ({ name, arguments: input }) => { log("view called", { name, ...input }); return api("call", { name, arguments: input }); };
  bridge.onupdatemodelcontext = async ({ content }) => { note = (content?.[0] as any)?.text ?? ""; log("Baldwin will know", note); return {}; };
  bridge.onmessage = async ({ content }) => {
    const said = (content[0] as any).text, how = messages();
    if (how === "refused") return { isError: true };
    // The real app's answer doesn't say whether the words were sent or still wait for the person.
    if (how === "are sent") setTimeout(() => void hear(said), 50);
    else { const box = $<HTMLInputElement>("words"); box.value = `${box.value} ${said.replace(/\n/g, " ")}`.trim(); box.focus(); }
    return {};
  };
  bridge.onopenlink = async ({ url }) => { log("opened link", url); (window as any).lastLink = url; return {}; };
  bridge.ondownloadfile = async ({ contents }) => {
    if (saving() === "refused") return { isError: true };
    const { uri, blob, mimeType } = (contents[0] as any).resource;
    (window as any).lastFile = { uri, mimeType, blob };
    log("saved file", `${uri} (${mimeType}), ${Math.round((blob.length * 3) / 4)} bytes`);
    const link = Object.assign(document.createElement("a"), { href: `data:${mimeType};base64,${blob}`, download: uri.split("/").at(-1) });
    if (!navigator.webdriver) link.click();
    return {};
  };
  bridge.onrequestdisplaymode = async ({ mode }) => {
    if (beside) {
      move(mode === "fullscreen");
      if (mode !== "fullscreen") add(closed);
      return { mode };
    }
    frame.style.cssText = mode === "fullscreen" ? "position: fixed; inset: 0; z-index: 2; height: 100%;" : "";
    void bridge.sendHostContextChange({ displayMode: mode, containerDimensions: size(mode === "fullscreen") });
    return { mode };
  };
  await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
  frame.srcdoc = html.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${RULES}">`);
  await ready;
  open = bridge;
  return bridge;
}

/** Claude writes its request letter by letter, and the view hears about it bit by bit. This is about as fast as Claude does it. */
async function write(bridge: AppBridge, { name, plan, sliders, parts, ...rest }: Record<string, any>): Promise<void> {
  const inOrder = parts?.map(({ name, piece, color, ...part }: any) => ({ name, piece, color, ...part })), text = JSON.stringify({ ...rest, name, plan, sliders, parts: inOrder }), letters = checked("slow") ? 9 : 30;
  for (let end = letters; end < text.length; end += letters) {
    const partial = closeJson(text.slice(0, end));
    if (partial) await bridge.sendToolInputPartial({ arguments: partial });
    await pause(120);
  }
}

async function showView(name: string, args: Record<string, any>, ran?: any): Promise<any> {
  const bridge = await openView(name);
  if (!ran) await write(bridge, args);
  await bridge.sendToolInput({ arguments: args });
  const result = ran ?? (await api("call", { name, arguments: args }));
  if (!ran) log("Baldwin got", result.content.find((item: any) => item.type === "text").text);
  await bridge.sendToolResult(result);
  return result;
}

/** Runs one of Claude's tools and leaves a button in the chat to open its view again. */
async function useTool(name: string, args: Record<string, any>, label: string): Promise<any> {
  const again = opener(label), result = await showView(name, args);
  last = result?.structuredContent?.model_id ?? last;
  again.onclick = () => void showView(name, args, result);
  return result;
}
function opener(label: string): HTMLButtonElement {
  const again = Object.assign(document.createElement("button"), { textContent: label }), row = Object.assign(document.createElement("div"), { className: "used" });
  row.append(again);
  add(row);
  return again;
}

let last = "";
const models: Record<string, Model> = await api("models");
const IDEAS: { ask: string; when: RegExp; model: string; plan: string; reply: string }[] = [
  { ask: "a cool holder for my headphones", when: /headphone|headset/i, model: "headphoneHook", plan: "A wall hook with a wide, curved arm that won't crease the headband, and a lip so nothing slides off.", reply: "Here's a wall hook with a wide, curved arm, so it won't crease the headband. Tap any part to change just that part, or tell me what you'd like different." },
  { ask: "a stand for my phone", when: /phone/i, model: "phoneStand", plan: "A stand that leans your phone back, with a round opening for the charging cable.", reply: "Here's a phone stand with room for a charging cable. Try the sliders, or tap a face and pick a tool." },
  { ask: "a name sign for my dog", when: /sign|name/i, model: "dogSign", plan: "A flat sign with raised letters and two holes for screws.", reply: "Here's a name sign with two screw holes. Tap the letters to change them." },
  { ask: "something to keep my cables tidy", when: /cable/i, model: "cableTidy", plan: "A comb with round slots, so every cable clicks into its own place.", reply: "Here's a cable comb. Each cable clicks into its own slot." },
  { ask: "a box with a lid for dice", when: /dice|box/i, model: "diceBox", plan: "A square box with a loose lid, and five dots on top like a die.", reply: "Here's a box with a lid that lifts off. The box and the lid print apart." },
].filter(({ model }) => models[model]);

/** The ready-made ideas. They need no AI, so they're instant. False means it isn't one of them. */
async function known(words: string): Promise<boolean> {
  const idea = IDEAS.find(({ when }) => when.test(words));
  if (/project|folder/i.test(words)) {
    await useTool("open_projects", {}, "Your projects");
    line("Here are your saved projects.");
  } else if (idea) {
    await useTool("make_model", { ...models[idea.model]!, plan: idea.plan }, models[idea.model]!.name);
    line(idea.reply);
  } else if (/taller lip/i.test(words) && last) {
    const lip = models.headphoneHook!.parts[2]!, result = await useTool("edit_model", { model_id: last, plan: "I'm making the lip at the end of the arm 12 mm taller, and leaving the rest alone.", parts: [{ name: lip.name, code: lip.code.replace("[r, 46]", "[r + 2, 58]") }] }, "Taller lip");
    line(result.isError ? "That one only works on the headphone hook." : "Done. The lip is taller now, and the other parts stayed exactly the same.");
  } else return false;
  return true;
}

let signedIn = false, chat = "", working: AbortController | undefined;
async function checkSignIn(): Promise<{ installed: boolean; command: string }> {
  const status = await api("claude");
  signedIn = status.signedIn;
  $("who").textContent = signedIn ? "answers come from Baldwin" : "not the real app";
  return status;
}

/** Someone typed something, or the editor sent a message for them. */
async function hear(words: string): Promise<void> {
  line(words, true);
  if (working) return line("One moment, I'm still busy with your last message.");
  if (!signedIn) {
    const { installed, command } = await checkSignIn();
    if (!signedIn && (await known(words))) return;
    if (!signedIn) return explainSignIn(installed, command);
  }
  await askClaude(words);
}

function explainSignIn(installed: boolean, command: string): void {
  if (!installed) return line("To make new things, Baldwin needs the Claude Code program on this computer, and it isn't installed. The ideas under this chat work without it.");
  line("To make new things, Baldwin needs you to sign in to the Claude Code program. It's installed, but nobody is signed in to it yet. Run this once in a terminal, sign in on the page that opens, then send your idea again:");
  add(Object.assign(document.createElement("code"), { textContent: command }));
  line("The ideas under this chat work without it.");
}

const DOING: Record<string, string> = { make_model: "Designing it…", edit_model: "Working on the change…", get_model: "Looking at your model…", open_projects: "Getting your projects…", organize_project: "Sorting your projects…" };

/** Asks the Claude Code on this computer and shows its answer the way the Claude app does. */
async function askClaude(words: string): Promise<void> {
  const stop = (working = new AbortController()), status = add(Object.assign(document.createElement("p"), { className: "status", textContent: "Thinking…" }));
  const tell = (text: string) => { status.textContent = text; $("chat").append(status); status.scrollIntoView({ block: "end" }); };
  const tools = new Map<string, { name: string; json: string; input: any; view?: Promise<AppBridge>; again?: HTMLButtonElement; sent: number }>();
  let reply: HTMLElement | undefined, said = "", thoughts = "";
  const thought = Object.assign(document.createElement("div"), { className: "thought" });
  $("send").textContent = "Stop";
  const news = (item: News): void => {
    const tool = "id" in item ? tools.get(item.id) : undefined;
    if (item.type !== "thinking") { thoughts = ""; thought.remove(); }
    switch (item.type) {
      case "thinking": {
        // Only its newest thought, because this can get long.
        thoughts += item.text;
        thought.replaceChildren(...formatted(thoughts.trim().split(/\n\s*\n/).at(-1)!));
        status.after(thought);
        return thought.scrollIntoView({ block: "end" });
      }
      case "chat": chat = item.id; return;
      case "text": {
        if (!reply && !item.text.trim()) { said = ""; return; }
        reply ??= add(Object.assign(document.createElement("div"), { className: "reply" }));
        said += item.text;
        reply.replaceChildren(...formatted(said));
        return tell("…");
      }
      case "tool": {
        reply = undefined; said = "";
        const shows = ["make_model", "edit_model", "open_projects"].includes(item.name);
        tools.set(item.id, { name: item.name, json: "", input: {}, sent: 0, ...(shows && { view: openView(item.name), again: opener(DOING[item.name]!) }) });
        return tell(DOING[item.name] ?? "Working…");
      }
      case "input": {
        if (!tool) return;
        tool.json += item.json;
        // The parts arrive letter by letter. A few updates a second are plenty for the view.
        if (!tool.view || performance.now() - tool.sent < 250) return;
        tool.sent = performance.now();
        const partial = closeJson(tool.json);
        if (partial) void tool.view.then((view) => view.sendToolInputPartial({ arguments: partial }));
        return;
      }
      case "ready": {
        if (!tool) return;
        tool.input = item.input;
        void tool.view?.then((view) => view.sendToolInput({ arguments: tool.input }));
        return tell(tool.view ? "Building and checking it…" : DOING[tool.name] ?? "Working…");
      }
      case "result": {
        if (!tool) return;
        const text = (item.content as any[]).find((block) => block.type === "text")?.text ?? "", [, id, version] = /model_id (\w+), version (\d+)/.exec(text) ?? [];
        // Claude Code keeps the data part of a result to itself, so it's read back from the words.
        const data = tool.name === "open_projects" ? { show: "projects", find: tool.input.find ?? "" } : id ? { model_id: id, version: Number(version) } : undefined;
        const result: any = { content: item.content, isError: item.isError, ...(data && { structuredContent: data }) };
        log("Baldwin got", text);
        if (id) last = id;
        void tool.view?.then((view) => view.sendToolResult(result));
        if (tool.again) {
          tool.again.textContent = tool.name === "open_projects" ? "Your projects" : item.isError ? "A try that didn't work" : text.split(", model_id")[0]!;
          tool.again.onclick = () => void showView(tool.name, tool.input, result);
        }
        return tell("Looking at the result…");
      }
      case "problem": {
        if (item.why === "signed out" || item.why === "missing") { signedIn = false; void checkSignIn().then(({ installed, command }) => explainSignIn(installed, command)); return; }
        return line(item.why === "limit" ? `Your usage limit is used up for now. Baldwin says: ${item.text}` : `That didn't work. Baldwin says: ${item.text}`);
      }
    }
  };
  try {
    const body = JSON.stringify({ words: note && note !== noteSent ? `${words}\n\n(Note from the connector's open editor, not typed by the person: ${note})` : words, chat });
    noteSent = note;
    const response = await fetch("/api/ask", { method: "POST", body, signal: stop.signal });
    if (!response.ok) throw new Error(await response.text());
    let rest = "";
    for (const reading = response.body!.pipeThrough(new TextDecoderStream()).getReader(); ;) {
      const { value, done } = await reading.read();
      if (done) break;
      const lines = (rest + value).split("\n");
      rest = lines.pop()!;
      for (const text of lines) news(JSON.parse(text));
    }
  } catch (error) {
    if (stop.signal.aborted) line("Stopped.");
    else { console.error(error); line("The practice server stopped answering. Start it again with npm run demo."); }
  } finally {
    for (const { again, view } of tools.values()) if (again && !again.onclick) {
      again.closest(".used")!.remove();
      void view?.then((view) => view.sendToolCancelled({ reason: "Stopped" }));
    }
    status.remove();
    thought.remove();
    working = undefined;
    $("send").textContent = "Send";
  }
}

// For building something straight from the browser's console: it runs the same tools and shows up here.
Object.assign(window, { practice: { line, useTool } });

$<HTMLFormElement>("ask").onsubmit = (event) => {
  event.preventDefault();
  if (working) return working.abort();
  const input = $<HTMLInputElement>("words"), words = input.value.trim();
  input.value = "";
  if (words) void hear(words);
};
// Projects come first, because the last ideas are often out of view.
for (const ask of ["show my projects", ...IDEAS.map((idea) => idea.ask), "make a taller lip"]) $("ideas").append(Object.assign(document.createElement("button"), { textContent: ask, onclick: () => { line(ask, true); void known(ask); } }));
$("mistake").onclick = () => void useTool("make_model", { name: "Oops", parts: [{ name: "thing", code: "return bix(1, 1, 1);" }] }, "Oops");
$("loose").onclick = () => void useTool("make_model", { name: "Loose bits", parts: [{ name: "a", code: "return box(30, 30, 5, { edge: 1 });" }, { name: "b", code: "return box(30, 30, 5, { edge: 1 }).move(50, 0, 0);" }] }, "Loose bits");
$("dark").onchange = () => {
  document.documentElement.classList.toggle("dark", checked("dark"));
  void open?.sendHostContextChange({ theme: theme() });
};
line("Hi! Tell me what you'd like to make, or tap an idea below.");
void checkSignIn();
