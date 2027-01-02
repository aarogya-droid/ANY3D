import { toBase64 } from "../engine/files.ts";
import { app, askClaude, call, go, isFull, wordsOf } from "./host.ts";
import type { Project, ProjectList, Shown } from "./shown.ts";
import { $, appear, button, fill, h, icon, ICONS, type Child } from "./ui.ts";

const FEEDBACK = "https://github.com/aarogya-droid/ANY3D/issues/new";
const IDEAS = ["a cool holder for my headphones", "a stand for my phone", "a name sign for my desk", "a box with a lid for dice", "something to keep my cables tidy"];

let list: ProjectList = { folders: [], projects: [], total: 0 }, folder: string | null = null, find = "", note = "", loaded = false;
/** What's being opened, in words, while a file is on its way to the server. */
let opening = "";
let menu: string | null = null, sure: string | null = null, adding = false, renaming = false, starting = false;
const pictures = new Map<string, string>();
/** Set when the cards should come in one after another: a screen or folder was just opened. */
let fresh = true;
const seen = new Set<string>();

export async function openProjects(search?: string, start = false): Promise<void> {
  if (search !== undefined) find = search;
  menu = sure = null;
  adding = renaming = false;
  starting = start;
  note = "";
  fresh = true;
  seen.clear();
  draw();
  await refresh();
}

async function refresh(): Promise<void> {
  try {
    list = await call<ProjectList>("list_projects", { find });
    if (folder !== null && !list.folders.includes(folder)) folder = null;
  } catch (error) {
    note = wordsOf(error, "Your projects didn't load. Try again.");
  }
  loaded = true;
  draw();
  // Pictures come a few at a time, so the list itself shows right away.
  const missing = list.projects.filter((project) => pictures.get(project.id)?.startsWith(project.when) !== true);
  for (let i = 0; i < missing.length; i += 8) {
    const some = missing.slice(i, i + 8), got = await call<{ pictures: Record<string, string> }>("get_pictures", { ids: some.map((project) => project.id) }).catch(() => ({ pictures: {} as Record<string, string> }));
    for (const project of some) pictures.set(project.id, `${project.when}|${got.pictures[project.id] ?? ""}`);
    draw();
  }
}

/** Does something on the server, then shows the list again. */
async function change(work: () => Promise<unknown>): Promise<void> {
  note = "";
  try {
    await work();
    menu = sure = null;
    adding = renaming = false;
    draw();
  } catch (error) {
    note = wordsOf(error, "That didn't work. Try again.");
  }
  await refresh();
}

function draw(): void {
  const all = list.projects, shown = folder === null ? all : all.filter((project) => project.folder === folder);
  fill($("projects"),
    h("nav", { "aria-label": "Folders" },
      h("p", { class: "brand" }, "ANY3D"),
      place(null, "All projects", all.length),
      ...list.folders.map((name) => place(name, name, all.filter((project) => project.folder === name).length)),
      adding ? nameForm("Folder name", "", "Add", (name) => change(async () => { await call("change_folder", { name }); folder = name; })) : h("button", { type: "button", class: "folder new", "data-key": "new-folder", onClick: () => { adding = true; draw(); $("projects").querySelector<HTMLElement>(".naming input")?.focus(); } }, icon(ICONS.more, 20), h("span", {}, "New folder"))),
    h("section", {},
      h("header", {},
        renaming && folder !== null ? nameForm("Folder name", folder, "Save", (name) => change(async () => { await call("change_folder", { name: folder, rename: name }); folder = name; })) : h("h1", {}, folder ?? (isFull() ? "All projects" : "Your projects")),
        folder !== null && !renaming && h("div", { class: "pair" },
          button("Rename", () => { renaming = true; draw(); }, { "data-key": "rename-folder" }),
          button(sure === "folder" ? "Yes, remove it" : "Remove folder", () => { if (sure === "folder") void change(() => call("change_folder", { name: folder, remove: true })); else { sure = "folder"; draw(); } }, { "data-key": "remove-folder", class: sure === "folder" ? "danger" : "" })),
        h("label", { class: "find" }, icon(ICONS.find, 18), h("input", { type: "search", placeholder: "Search", "aria-label": "Search projects", value: find, "data-key": "find", onChange: search, onInput: searchSoon })),
        h("button", { type: "button", class: "main", "data-key": "new", "aria-expanded": String(starting), onClick: () => { starting = !starting; draw(); appear($("projects").querySelectorAll(".ideas")); } }, "New design"),
        h("button", { type: "button", "data-key": "open-file", disabled: !!opening, onClick: pickFile }, "Open a file")),
      sure === "folder" && h("p", { class: "soft" }, "The projects in it stay. They move to All projects."),
      opening && h("p", { class: "soft", role: "status" }, opening),
      note && h("p", { class: "note", role: "alert" }, note),
      starting && newDesign(),
      h("div", { class: "cards" }, ...shown.map(card)),
      !shown.length && h("p", { class: "empty" }, !loaded ? "Getting your projects…" : find ? "Nothing with that name." : folder !== null ? "Nothing here yet. Move a project in from All projects." : "Nothing here yet. Tell Baldwin what you'd like to make, press New design, or open an STL or 3MF file you already have."),
      h("p", { class: "feedback" }, button("Give feedback on GitHub", () => void feedback(), { "data-key": "feedback" }))));
  if (fresh && loaded) { appear($("projects").querySelectorAll(".cards > article"), 45); fresh = false; }
}

const place = (name: string | null, label: string, count: number) => h("button", {
  type: "button", class: "folder", "aria-pressed": String(folder === name), "data-key": `folder-${name ?? ""}`, onClick: () => { fresh = folder !== name; folder = name; menu = sure = null; renaming = false; draw(); },
}, icon(ICONS.folder, 20), h("span", {}, label), h("span", { class: "count" }, String(count)));

/** A name and a button. Not a real form, because Claude's locked frame can block those. */
function nameForm(label: string, value: string, action: string, done: (name: string) => Promise<void>): HTMLElement {
  const save = () => { if (input.value.trim()) void done(input.value.trim()); };
  const input: HTMLInputElement = h("input", { type: "text", onKeydown: (event: KeyboardEvent) => { if (event.key === "Enter") save(); }, "aria-label": label, placeholder: label, maxlength: label === "Folder name" ? 40 : 60, value, "data-key": `form-${label}` });
  return h("div", { class: "naming" }, input, button(action, save, { class: "main", "data-key": `save-${label}` }));
}

let timer = 0;
const search = (event: Event) => { find = (event.target as HTMLInputElement).value.trim(); clearTimeout(timer); void refresh(); };
const searchSoon = (event: Event) => { clearTimeout(timer); timer = window.setTimeout(() => search(event), 350); };

function card(project: Project): HTMLElement {
  const { id, name, result } = project, picture = pictures.get(id)?.split("|")[1], opened = menu === id;
  const where = [project.folder, day(project.when), result === "fail" && "not printable yet"].filter(Boolean).join(", ");
  return h("article", {},
    h("button", { type: "button", class: "picture", "aria-label": `Open ${name}`, "data-key": `open-${id}`, onClick: () => go.project(id) }, picture && shownOnce(id, h("img", { src: `data:image/png;base64,${picture}`, alt: "" }))),
    h("div", { class: "about" }, h("div", {}, h("h2", {}, name), h("p", {}, where)),
      button(opened ? "Done" : "Change", () => { menu = opened ? null : id; sure = null; draw(); }, { "aria-expanded": String(opened), "aria-label": opened ? "Done" : `Change ${name}`, "data-key": `menu-${id}` })),
    opened && h("div", { class: "manage" },
      nameForm("Project name", name, "Save", (next) => change(() => call("organize_project", { model_id: id, name: next }))),
      h("label", { class: "stack" }, h("span", {}, "Folder"), h("select", { "data-key": `move-${id}`, onChange: (event: Event) => void change(() => call("organize_project", { model_id: id, folder: (event.target as HTMLSelectElement).value })) },
        h("option", { value: "", selected: !project.folder }, "No folder"), ...list.folders.map((option) => h("option", { value: option, selected: option === project.folder }, option)))),
      button(sure === id ? "Yes, delete it for good" : "Delete", () => { if (sure === id) void change(() => call("delete_project", { model_id: id })); else { sure = id; draw(); } }, { class: sure === id ? "danger" : "", "data-key": `delete-${id}` })));
}

/** Fades a picture in the first time it appears. */
function shownOnce(id: string, picture: HTMLImageElement): HTMLImageElement {
  if (!seen.has(id)) picture.animate([{ opacity: 0 }, { opacity: 1 }], 400);
  seen.add(id);
  return picture;
}

async function feedback(): Promise<void> {
  const { isError } = await app.openLink({ url: FEEDBACK });
  if (isError) { note = `Copy this link into your browser: ${FEEDBACK}`; draw(); }
}

function newDesign(): Child {
  const ask = async (idea: string) => { note = (await askClaude(`Make me ${idea}.`)) ? "Sent to Baldwin. Your design shows up in the chat." : `Type this in the chat: “Make me ${idea}.”`; starting = false; draw(); };
  return h("div", { class: "ideas" },
    h("p", {}, "Tell Baldwin what you'd like: type or talk in Claude's own chat box, beside this panel. Or try one of these:"),
    h("div", {}, ...IDEAS.map((idea) => button(idea.charAt(0).toUpperCase() + idea.slice(1), () => void ask(idea), { "data-key": idea }))),
    h("p", {}, "Rather build it yourself?"),
    button("Start with a plain block", () => void change(async () => { const { model_id } = await call<Shown>("start_project", { name: "My design", ...(folder !== null && { folder }) }); starting = false; go.project(model_id); }), { "data-key": "by-hand" }));
}

/** As many bytes as fit in one message. Three bytes become four letters, so this has to divide by three. */
const PIECE = 72_000, MOST = 30_000_000;

function pickFile(): void {
  const input = h("input", { type: "file", accept: ".stl,.3mf,model/stl,model/3mf" });
  input.addEventListener("change", () => { if (input.files?.[0]) void openFile(input.files[0]); });
  input.click();
}

/** Sends a model file to the server, which makes a project of it, and opens that. */
async function openFile(file: File): Promise<void> {
  const tell = (text: string) => { opening = text; draw(); };
  note = "";
  starting = false;
  try {
    if (!/\.(stl|3mf)$/i.test(file.name)) throw new Error("Only STL and 3MF files can be opened. Most 3D programs can save or export as one of those.");
    if (file.size > MOST) throw new Error(`This file is too big. The most is ${MOST / 1e6} MB. Save it with less detail first.`);
    if (!file.size) throw new Error("This file is empty.");
    tell(`Opening ${file.name}…`);
    const bytes = new Uint8Array(await file.arrayBuffer()), chunks = Math.ceil(bytes.length / PIECE), upload = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => (byte % 36).toString(36)).join("");
    let model_id = "";
    for (let chunk = 0; chunk < chunks; chunk++) {
      if (chunk === chunks - 1) tell(`Checking ${file.name}. A detailed model can take a while…`);
      else if (chunk && chunk % 10 === 0) tell(`Opening ${file.name}, ${Math.round((chunk / chunks) * 100)}%…`);
      ({ model_id } = await call<{ model_id: string }>("send_file", { upload, name: file.name, chunk, chunks, data: toBase64(bytes.subarray(chunk * PIECE, (chunk + 1) * PIECE)), ...(folder !== null && { folder }) }));
    }
    opening = "";
    // Someone may have opened another project in the meantime. Then the new one waits in the list.
    if (!$("projects").hidden) go.project(model_id);
  } catch (error) {
    opening = "";
    note = wordsOf(error, "The file couldn't be opened. Try again.");
    draw();
  }
}

/** "Today", "Yesterday", or a short date. The server's times are in UTC. */
function day(when: string): string {
  const date = new Date(`${when.replace(" ", "T")}Z`), midnight = new Date().setHours(0, 0, 0, 0);
  if (date.getTime() >= midnight) return "today";
  if (date.getTime() >= midnight - 86_400_000) return "yesterday";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(date.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) });
}
