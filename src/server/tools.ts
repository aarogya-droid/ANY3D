import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, ResourceTemplate, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import viewHtml from "../../dist/view/index.html";
import { fixFor, plasticFor, wasted } from "../engine/checks.ts";
import { PALETTE, type Built, type Model, type Piece } from "../engine/engine.ts";
import { toBase64 } from "../engine/files.ts";
import { bigFaces } from "../engine/faces.ts";
import { LIBRARY_GUIDE } from "../engine/library.ts";
import { opensFiles } from "../engine/opened.ts";
import { renderViews } from "../engine/render.ts";
import { ModelError } from "../engine/sandbox.ts";
import { stepName } from "../engine/steps.ts";
import type { Box } from "../engine/vec.ts";
import { refuseBlocked } from "./blocked.ts";
import { buildModel, builtVersion, remember } from "./builds.ts";
import { makeFile } from "./download.ts";
import { applyEdit } from "./edits.ts";
import type { Env } from "./env.ts";
import { openFile } from "./open.ts";
import { priceOf, tellMaker } from "./price.ts";
import { folderName, modelId, Part, plan, projectName, Slider, sliderName, Steps } from "./schema.ts";
import * as store from "./store.ts";
import { addViewTools } from "./view-tools.ts";

/**
 * Claude's app keeps a view in memory by its address until the app is restarted. With one fixed address, people
 * who updated went on seeing the old view. So its address has a number in it that changes when the view does.
 */
const VIEW = `ui://any3d/view-${sumOf(viewHtml)}.html`;
function sumOf(text: string): string {
  let sum = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) sum = Math.imul(sum ^ text.charCodeAt(i), 0x01000193);
  return (sum >>> 0).toString(36);
}

const MAKE = `Makes a 3D-printable model from named parts, checks it, saves it as a project, and shows it to the person in a 3D editor. Use it when someone wants a physical object, even from a vague idea.

- In this app your name is Baldwin. Use that name when you speak about yourself. If someone asks which AI model you are, say truthfully.
- If the idea is vague, make your best guess right away, then offer up to three other directions in one line. Ask first only when it must fit something you can't guess, such as which phone.
- Split it into parts people would point at, such as base, arm and lip.
- Add 2 to 4 sliders for the sizes people are likely to change.
- A critic then prints it layer by layer in its head and tells you what would go wrong and how to fix it. Do what it says with edit_model, and it looks again. Go on until it's happy, up to three tries, before you reply. If something still fails, say why and don't call the model printable.
- You also get pictures from four sides. Look for anything floating, poking through, blocked or ugly, and fix that too.
- The critic only checks that it prints, not that it works. Before you reply, picture it being put together and used. What pulls on each piece, such as its own weight, a drink or a hand, and what stops it coming off, tipping or sliding? A piece that hangs on another has to rest on something under it, such as a ledge, a slot with a closed end or a peg that points up. From a peg that points down it drops off. Is there room to get things in and out? Work that out from your numbers, and only tell the person sizes you worked out.
- Supports and a rim are added by themselves where a piece hangs in the air or has little to stand on. They cost plastic and leave rough spots, so first try a shape that doesn't need them. Keep them when changing the shape would spoil the idea, and tell the person they snap off after printing.
- The person watches the shapes appear while you write the code, so start as soon as you know the rough shape. Write the sliders before the parts, and the parts in the order you'd build them, from the bottom up. Give shapes plain names in the code, such as cableSlot.
- Reply in plain words for someone who has never 3D printed. Don't show code.
- Say so when it holds weight, touches food, gets hot, or has small parts near young children.
- Don't make weapons, parts or accessories for them, or copyrighted characters. Offer an original design instead.

${LIBRARY_GUIDE}`;

const EDIT = `Changes a model and shows the new version. Send only the parts that change: every other part stays exactly as it is. Parts attached to a changed part may need to move, so send those too and say so.
If the person says "this", "here" or "this part", or you haven't seen the current code, call get_model first. It tells you which part and spot they tapped, and what they changed by hand.

A part can have steps: changes made by hand in the editor, such as a hole or a rounded edge. They run in order after the part's code, and stay when you change the code. You can use them too, and they're the best way to work on an edge or face the person tapped. To add, change or take away steps, send the part's whole new list. "at" and "edges" say where on the part: from 0 to 1 along its box on x, y and z.

When the person wants to use less plastic, filament or material: a print is a solid skin about 0.8 mm thick around an inside that's mostly air, so plastic goes by how much surface there is, not by how solid it looks. What saves, best first:
- Wide openings right through flat areas that carry nothing, leaving a frame. One big opening saves more than many small ones. Holes narrower than the slab is thick save nothing or even cost plastic, because each gets its own wall. So if they ask for holes, make them wide and say why.
- A "lighten" step, where a flat wall has to stay stiff. It cuts a honeycomb through the wall behind a face, clear of edges, screw holes and the parts joined to it. Start with size 14, wall 3 and rim 4. It saves less than one opening would: with 14 mm holes about half as much in a 2.4 mm wall, and a fifth in a 10 mm one. Holes up to 14 mm wide need no supports whichever way up it prints. Wider ones save more, but may need supports in a wall that prints upright.
- A smaller size, where that still does the job.
- Thinner slabs: 2.4 mm, or 4 where they carry weight.
- Hollowing out blocks more than 40 mm thick. In smaller ones it saves little.
Leave what holds, carries or closes something, and keep it steady. In a wall that stands upright while it prints, an opening wider than 10 mm has to come to a point at the end that's printed last, or it gets supports, which cost plastic too. The results say which way up it prints. Every result says how much plastic the print takes, and took before. Tell the person both numbers and where it got weaker, claim no saving they don't show, and take back a change that saved nothing.

A part with opened("…") in its code is a file the person opened. You can only cut, add to, move, turn and scale that shape, as in opened("…").cut(cylinder(5, 50)), or use steps. Call get_model first, because it shows what the shape looks like and where its flat faces are.`;

const GET = `Reads a model: its parts' code and hand-made steps, sliders, check results, how much plastic it takes, and which part and spot the person tapped in the 3D view. For a model that came from a file you also get pictures and its flat faces.`;

const PROJECTS = `Opens ANY3D: shows the person their saved 3D projects and folders, and lists them for you. Use it when they ask to open ANY3D, or want to see, find, open or sort earlier models. To open one in the editor yourself, call edit_model with its model_id and no changes. The person can start a new design there, or bring in an STL or 3MF file made elsewhere with the Open a file button. If they already say what they want made, use make_model right away instead.`;

const OPEN = `Opens an STL or 3MF file from the person's computer as a new project, so you can change it and they can edit it by hand. Only for a file the person named. Give its full path, or only its name when it's in Downloads, Desktop or Documents. Don't help with files that are weapon parts or copyrighted characters.`;

export type Result = CallToolResult;
export const say = (text: string, more: Partial<Result> = {}): Result => ({ content: [{ type: "text", text }], ...more });
/**
 * For results Claude reads that also carry data for the view. Some apps, Claude Code among them, show Claude
 * only the data when there is any, so the words go in both places.
 */
const tell = (text: string, data: Record<string, unknown>): Result => say(text, { structuredContent: { report: text, ...data } });

export function makeServer(env: Env, person: string, origin: string): McpServer {
  const server = new McpServer({ name: "any3d", title: "ANY3D", version: "0.4.1" });
  const forClaude = { ui: { resourceUri: VIEW } };

  // preferredDisplayMode is Claude's own addition: it opens the editor beside the chat without a click.
  const page = (uri: string) => ({ contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: viewHtml, _meta: { ui: { prefersBorder: false, availableDisplayModes: ["inline", "fullscreen"], preferredDisplayMode: "fullscreen" } } }] });
  registerAppResource(server, "3D editor", VIEW, { description: "Shows a model so people can turn it, change it by hand and download it, and shows their projects" }, async () => page(VIEW));
  // Chats from before an update may still ask for an older address. They get today's view too.
  server.registerResource("3D editor, older addresses", new ResourceTemplate("ui://any3d/{page}", { list: undefined }), { mimeType: RESOURCE_MIME_TYPE }, async (uri) => page(uri.href));

  registerAppTool(server, "make_model", {
    title: "Make a 3D model",
    description: MAKE,
    inputSchema: z.object({ name: projectName, plan: plan.describe("What you're going to make, in one plain sentence. The person reads it while you work"), sliders: z.record(sliderName, Slider).default({}), parts: z.array(Part).min(1).max(24) }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    _meta: forClaude,
  }, ({ plan: _shown, ...input }) => answer(async () => {
    refuseBlocked(input);
    await store.countBuild(env.DB, person);
    const built = await buildModel(input), { id, version } = await store.saveNew(env.DB, person, input, built);
    remember(id, version, built);
    return report(id, version, input, built);
  }));

  registerAppTool(server, "edit_model", {
    title: "Change a 3D model",
    description: EDIT,
    inputSchema: z.object({
      model_id: modelId,
      plan: plan.describe("What you're changing and why, in one plain sentence. The person reads it while you work"),
      name: projectName.optional(),
      // Before the parts, so people who watch see parts made with the new sizes.
      sliders: z.record(sliderName, Slider).optional().describe("Sliders to change or add"),
      remove: z.array(z.string()).max(24).default([]).describe("Names of parts to take away"),
      parts: z.array(Part.extend({ code: Part.shape.code.optional().describe("Full new code. Leave it out to keep the code"), steps: Steps.optional() })).max(24).default([]).describe("Parts to change or add"),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    _meta: forClaude,
  }, (input) => answer(async () => {
    const before = await store.load(env.DB, person, input.model_id);
    const model = applyEdit(before.model, input);
    refuseBlocked(model);
    await store.countBuild(env.DB, person);
    const built = await buildModel(model, await store.filesOf(env.DB, before.id, model));
    if (JSON.stringify(model) === JSON.stringify(before.model)) return report(before.id, before.version, model, built, "Nothing was changed.");
    const kept = built.parts.filter((part) => part.fingerprint === before.outcome.prints[part.name]).map((part) => part.name);
    const touched = new Set(input.parts.map((part) => part.name));
    const moved = model.parts.filter((part) => !touched.has(part.name) && !kept.includes(part.name));
    // Without a slider change, a part nobody edited must come out identical, unless it has another part cut out of it or a honeycomb that keeps clear of one.
    const wrong = moved.filter((part) => !part.steps?.some((step) => step.kind === "cutaway" || step.kind === "lighten"));
    if (wrong.length && !input.sliders) throw new Error(`Untouched parts changed: ${wrong.map((part) => part.name).join(", ")}`);
    const names = [...touched, ...input.remove], version = await store.saveNext(env.DB, before, model, built, "claude", names.length ? `Baldwin changed ${names.join(", ")}` : "Changed by Baldwin");
    remember(before.id, version, built);
    const now = store.outcomeOf(built), solved = [...before.outcome.failed, ...(before.outcome.helped ?? [])].filter((problem) => ![...now.failed, ...now.helped!].some((other) => other.split(" ")[1] === problem.split(" ")[1]));
    const changes = [solved.length && `Solved since version ${before.version}: ${solved.map((problem) => problem.split(" ")[1]).join(", ")}.`, kept.length && `Exactly as before: ${kept.join(", ")}.`, moved.length && `Also changed, because of a slider or another part they have to fit: ${moved.map((part) => part.name).join(", ")}.`].filter(Boolean).join(" ");
    return report(before.id, version, model, built, changes, await plasticOf(env.DB, before));
  }));

  registerAppTool(server, "get_model", {
    title: "Look at a 3D model",
    description: GET,
    inputSchema: z.object({ model_id: modelId, version: z.number().int().positive().optional() }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: {},
  }, ({ model_id, version }) => answer(async () => {
    const saved = await store.load(env.DB, person, model_id, version), plastic = await plasticOf(env.DB, saved);
    const words = [`${saved.model.name}, version ${saved.version} of ${saved.newest}. Checks: ${saved.outcome.failed.join(", ") || "all passed"}.${plastic === undefined ? "" : ` Plastic when printed: about ${plastic} g.`}`, tapped(saved), JSON.stringify({ sliders: saved.model.sliders, parts: saved.model.parts })];
    const fromFile = saved.model.parts.flatMap((part, i) => (opensFiles(part.code).length ? [i] : []));
    if (!fromFile.length) return say(words.join("\n"));
    // The code says nothing about a shape that came from a file, so Claude gets to see it.
    const built = await builtVersion(env.DB, saved.id, saved.version, saved.model), picture = pictureOf(saved.model, built);
    const told = say([...words, facesOf(built, fromFile), `Pictures: ${picture.caption}.`].join("\n"));
    return { ...told, content: [...told.content, picture.image] };
  }));

  registerAppTool(server, "open_projects", {
    title: "Open ANY3D",
    description: PROJECTS,
    inputSchema: z.object({ find: z.string().max(60).optional().describe("Part of a project's name") }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    // The entry point puts a tile for this on Claude's Artifacts page.
    _meta: { ...forClaude, "openai/ui": { entrypoints: [{ type: "global" }] } },
  }, ({ find }) => answer(async () => {
    const { folders, projects, total } = await store.projects(env.DB, person, find);
    const list = projects.slice(0, 50).map((project) => `- ${project.name} (model_id ${project.id}${project.folder ? `, in ${project.folder}` : ""}, changed ${project.when.slice(0, 10)})`);
    return tell([`Projects shown: ${list.length} of ${total}.`, folders.length && `Folders: ${folders.join(", ")}.`, ...list].filter(Boolean).join("\n"), { show: "projects", find: find ?? "" });
  }));

  server.registerTool("organize_project", {
    title: "Rename or file a 3D project",
    description: "Renames a saved model or puts it in a folder. The folder is made if it doesn't exist yet.",
    inputSchema: z.object({ model_id: modelId, name: projectName.optional(), folder: folderName.optional().describe("Leave empty to take it out of its folder") }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, ({ model_id, name, folder }) => answer(async () => {
    if (name) refuseBlocked({ name, sliders: {}, parts: [] });
    await store.organize(env.DB, person, model_id, { name, folder });
    const saved = await store.load(env.DB, person, model_id);
    return tell(`${saved.model.name} is ${saved.folder ? `in the folder ${saved.folder}` : "not in a folder"}.`, { name: saved.model.name, folder: saved.folder });
  }));

  server.registerTool("print_price", {
    title: "Price of printing a model",
    description: "What a print shop would ask to print a saved model, before shipping. It sends the print file to Slant 3D, so call it only when the person asks about price. Then ask them, from 1 to 10, how likely they'd be to order at that price, and call again with their number as score. Nothing can be ordered here.",
    inputSchema: z.object({ model_id: modelId, score: z.number().int().min(1).max(10).optional().describe("Only the number the person gave") }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, ({ model_id, score }) => answer(async () => {
    const saved = await store.load(env.DB, person, model_id);
    const { usd, pieces, days } = await priceOf(`${saved.id}:${saved.version}`, await builtVersion(env.DB, saved.id, saved.version, saved.model));
    if (score !== undefined) {
      await store.saveAnswer(env.DB, person, saved.id, usd, score);
      const sent = await tellMaker(score, usd);
      return tell(`Noted: ${score} out of 10 at $${usd.toFixed(2)}.${sent ? " The number and the price went to the maker of this app." : ""}`, { usd, score, sent });
    }
    const each = pieces.length > 1 ? ` (${pieces.map((piece) => `${piece.name} $${piece.usd.toFixed(2)}`).join(", ")})` : "";
    return tell(`Printing ${saved.model.name} at Slant 3D: $${usd.toFixed(2)}${each}${days ? `, made in ${days}` : ""}. Shipping is extra, often about $7 within the US.`, { usd, pieces, days });
  }));

  // On someone's own computer, files can also be written straight to a folder, which works in any app.
  const folder = env.saveFile;
  if (folder) {
    server.registerTool("save_files", {
      title: "Save print files",
      description: "Saves a model's print files (3MF and STL) in a folder on the person's computer and says where. For when they want the files and haven't downloaded them in the 3D view.",
      inputSchema: z.object({ model_id: modelId }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, ({ model_id }) => answer(async () => {
      const saved = await store.load(env.DB, person, model_id), built = await builtVersion(env.DB, saved.id, saved.version, saved.model);
      const paths = (["3mf", "stl"] as const).map((format) => folder(makeFile(saved.model, built, { format, part: null, supports: true })));
      return tell(`Saved:\n${paths.join("\n")}`, { paths });
    }));
  }

  const readFile = env.readFile;
  if (readFile) {
    registerAppTool(server, "open_file", {
      title: "Open a model file",
      description: OPEN,
      inputSchema: z.object({ path: z.string().min(1).max(1000).describe("Such as /Users/ana/Downloads/bracket.stl, or only bracket.stl") }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      _meta: forClaude,
    }, ({ path }) => answer(async () => {
      const { name, bytes } = readFile(path), { saved, notes } = await openFile(env.DB, person, name, bytes), built = await builtVersion(env.DB, saved.id, saved.version, saved.model);
      return report(saved.id, saved.version, saved.model, built, [...notes.map((note) => `Note: ${note}`), facesOf(built, [...built.parts.keys()])].join("\n"));
    }));
  }

  addViewTools(server, VIEW, env, person, origin);
  return server;
}

/** Turns mistakes in a model into messages Claude can act on, and hides everything else. */
export async function answer(work: () => Promise<Result>): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ModelError) return say(error.message, { isError: true });
    console.error(error);
    return say("Something broke on our side, not in the model. Try once more, and if it happens again tell the person.", { isError: true });
  }
}

/** Tells Claude what "this" and "here" mean. */
function tapped({ selected, spot }: store.Saved): string {
  if (!selected) return "The person hasn't tapped a part.";
  if (!spot) return `The person tapped this part: ${selected}`;
  const [x, y, z] = spot.n, ways: [number, string][] = [[z, "up"], [-z, "down"], [-y, "to the front"], [y, "to the back"], [x, "to the right"], [-x, "to the left"]];
  const place = `(${spot.point.map((v) => Math.round(v * 10) / 10).join(", ")}) mm`;
  const where = spot.edge ? `on an edge at ${place}. In a round or bevel step that is edges: [${JSON.stringify(spot.at)}]` : `on a face that points ${ways.sort((a, b) => b[0] - a[0])[0]![1]}, at ${place}. In a step that is on: ${JSON.stringify({ at: spot.at, n: spot.n })}`;
  return `The person tapped this part: ${selected}, ${where}`;
}

/**
 * Which side of the drawing lies on the printer bed, unless it prints as drawn. Claude once took "lying on
 * its back" for the side of a hook that goes on the wall, and told the person to turn it the wrong way.
 */
function sideDown({ up }: Piece): string {
  const axis = up.findIndex((v) => v !== 0);
  return up[2] === 1 ? "" : ` (its ${up[axis]! > 0 ? "-" : "+"}${"xyz"[axis]} side on the bed)`;
}

/**
 * How much plastic a saved version takes, in grams. Ones from before 0.3.6 don't say, so those are built
 * again. If one can't be built any more, it still has to open and change, so then it's left out.
 */
const plasticOf = async (db: Env["DB"], { id, version, model, outcome }: store.Saved): Promise<number | undefined> =>
  outcome.plastic ?? builtVersion(db, id, version, model).then((built) => plasticFor(built.pieces), () => undefined);

/** Each part gets its own colour here, so Claude can tell them apart even when they'll print in one. */
function pictureOf(model: Model, built: Built) {
  const { png, caption } = renderViews(built.mesh, model.parts.map((part, i) => part.color ?? PALETTE[i % PALETTE.length]!));
  return { caption, image: { type: "image" as const, data: toBase64(png), mimeType: "image/png" } };
}

/**
 * Where the big flat faces of parts are, for shapes that came from a file. In the first try with a shelf bracket,
 * which lay on its back, Claude took the plate with the screw holes for the shelf and cut into the real one. So it
 * hears which faces have holes, and that a file may lie differently. In the second, it had to guess from the
 * picture where those holes were, to stay clear of them. So it gets their places too.
 */
function facesOf(built: Built, parts: number[]): string {
  const mm = (v: number) => Math.round(v * 10) / 10 + 0, both = (least: number, most: number) => (mm(least) === mm(most) ? `${mm(most)}` : `${mm(least)} to ${mm(most)}`);
  const span = ({ min, max }: Box) => ["x", "y", "z"].map((axis, k) => `${axis} ${max[k]! - min[k]! < 0.05 ? mm(min[k]!) : both(min[k]!, max[k]!)}`).join(", ");
  const lists = parts.slice(0, 6).map((i) => {
    const { name, box } = built.parts[i]!, faces = bigFaces(built.mesh, i, box, 10).map(({ area, box, thick, holes, on }) => {
      // A honeycomb has too many to list.
      const which = holes.length > 12 ? `, ${both(holes.at(-1)!.wide, holes[0]!.wide)} mm wide` : `: ${holes.map(({ wide, at }) => `${mm(wide)} mm wide around (${at.map(mm).join(", ")})`).join(", ")}`;
      const has = [thick && `${mm(thick)} mm of plastic behind it`, holes.length && `${holes.length === 1 ? "a hole" : `${holes.length} holes`} in it${which}`].filter(Boolean).join(" and ");
      return `- ${Math.round(area)} square mm at ${span(box)}${has && `, with ${has}`}. on: ${JSON.stringify(on)}`;
    });
    return [`The part ${name} fills ${span(box)}, in mm. ${faces.length ? 'Its biggest flat faces, with the "on" a step needs:' : "It has no big flat faces."}`, ...faces].join("\n");
  });
  return [...lists, "A file may lie the way it prints, not the way it's used. So before you weaken anything, work out from its shape and holes how it's used. A plate with screw holes gets fixed to something, for example, and what sticks out from it carries the weight. Tell the person what you took it for."].join("\n");
}

/** What Claude gets back: check results in words, and pictures. `was` is the plastic it took before this change. */
function report(id: string, version: number, model: Model, built: Built, changes = "", was?: number): Result {
  const picture = pictureOf(model, built);
  // Pieces that are alike, such as four legs, often have the same problem. That's told once.
  const problems = new Map<string, { kind: string; who: string[] }>();
  for (const { name, checks } of built.pieces) for (const check of checks) {
    if (check.result === "pass" && !check.helped) continue;
    const kind = check.helped ? "Added for printing" : check.result === "fail" ? "FAILED" : "Warning", words = `${check.detail} ${check.helped ? "To do without:" : "Ways to fix it:"} ${fixFor(check)}`, same = problems.get(words);
    if (same) same.who.push(name); else problems.set(words, { kind, who: [name] });
  }
  const list = [...problems].map(([words, { kind, who }]) => `- ${kind}${built.pieces.length > 1 ? ` (${who.join(", ")})` : ""}: ${words}`);
  const helped = built.pieces.some((piece) => piece.extra);
  const verdict = `The critic says: ${{ pass: helped ? "it prints, with the supports we added." : "it prints well as it is.", warn: "it can be printed, but fix the warnings first.", fail: "it is NOT printable yet." }[built.result]}`;
  const sizes = built.pieces.map((piece) => `${built.pieces.length > 1 ? `${piece.name}: ` : ""}${piece.size.map((v) => Math.round(v * 10) / 10).join(" x ")} mm, printed ${piece.pose}${sideDown(piece)}`).join("; ");
  const turned = built.pieces.some((piece) => sideDown(piece)) ? " The download is already turned that way, so nobody has to turn it." : "";
  const plastic = `Plastic when printed: about ${plasticFor(built.pieces)} g${was === undefined ? "" : `, and about ${was} g before this change`}.${helped ? ` That includes ${wasted(built.pieces)} g for what we added, which gets thrown away.` : ""}`;
  const steps = built.parts.flatMap((part, i) => part.remarks.map(({ step, skipped, text }) => `Note: step ${step + 1} on ${part.name} (${stepName(model.parts[i]!.steps![step]!)}) ${skipped ? "was left out" : "was adjusted"}: ${text}`));
  // Notes come right after the verdict: under "it prints well" and everything else, Claude passes over them.
  const text = [`${model.name}, model_id ${id}, version ${version}. ${verdict}`, ...built.notes.map((note) => `Note: ${note}`), `Size: ${sizes}.${turned}`, plastic, changes, ...list, ...steps, `Pictures: ${picture.caption}.`];
  const told = tell(text.filter(Boolean).join("\n"), { model_id: id, version });
  return { ...told, content: [...told.content, picture.image] };
}
