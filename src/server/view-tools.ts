import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { inPlainWords } from "../engine/checks.ts";
import { join, type Built } from "../engine/engine.ts";
import { packMesh, toBase64 } from "../engine/files.ts";
import { MOST_BYTES } from "../engine/opened.ts";
import { ModelError } from "../engine/sandbox.ts";
import type { Step } from "../engine/steps.ts";
import type { Followed, Shown, WatchedPart } from "../view/shown.ts";
import { refuseBlocked } from "./blocked.ts";
import { builtVersion, buildModel, remember, watchPart } from "./builds.ts";
import { makeFile } from "./download.ts";
import { applyByHand, blank } from "./edits.ts";
import type { Env } from "./env.ts";
import { heard, passOn, wasUnderWay } from "./following.ts";
import { priceOf, tellMaker } from "./price.ts";
import { folderName, HandChange, modelId, Part, partName, projectName, sliderName, Spot, Steps } from "./schema.ts";
import * as store from "./store.ts";
import { joined, openFile } from "./open.ts";
import { answer, say, type Result } from "./tools.ts";

/** Claude cuts tool results off at about 150,000 characters, so big things travel in smaller pieces. */
const CHUNK = 100_000;
/** Enough for the biggest file, which is a third longer as text. */
const MOST_CHUNKS = Math.ceil((MOST_BYTES * 4) / 3 / CHUNK) + 1;
const version = z.number().int().positive();
/** A view makes this up for the request it belongs to. */
const callId = z.string().regex(/^[a-z0-9]{8,20}$/);

/** Packing a detailed shape takes over a second, and each card and each chunk asks for it again. */
const packed = new WeakMap<Built["mesh"], string>();
function packedOnce(mesh: Built["mesh"]): string {
  let text = packed.get(mesh);
  if (text === undefined) packed.set(mesh, (text = toBase64(packMesh(mesh))));
  return text;
}

/** Tools only the editor uses. Claude never sees them. */
export function addViewTools(server: McpServer, view: string, env: Env, person: string, origin: string): void {
  const _meta = { ui: { resourceUri: view, visibility: ["app" as const] } };
  const reads = { readOnlyHint: true, openWorldHint: false }, changes = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  const show = async (saved: store.Saved, built: Built): Promise<Result> => {
    const mesh = packedOnce(built.mesh), { model } = saved, history = await store.history(env.DB, saved.id), made = history.find((past) => past.version === saved.version)?.when;
    const shown: Shown = {
      model_id: saved.id, version: saved.version, age: made ? Math.max(0, (Date.now() - Date.parse(`${made.replace(" ", "T")}Z`)) / 1000) : 1e9, current: saved.version === saved.head, undo: saved.undo, redo: saved.redo,
      name: model.name, folder: saved.folder, selected: model.parts.some((part) => part.name === saved.selected) ? saved.selected : null, sliders: model.sliders,
      parts: built.parts.map(({ name, color, box, remarks }, i) => ({ name, color, box, remarks, piece: model.parts[i]!.piece ?? "main", steps: model.parts[i]!.steps ?? [] })),
      result: built.result,
      pieces: built.pieces.map((piece) => ({ name: piece.name, parts: piece.parts, size: piece.size, volume: piece.volume, plastic: piece.plastic, pose: piece.pose, up: piece.up, extra: piece.extra?.volume ?? 0, checks: piece.checks.map((check) => ({ id: check.id, result: check.result, helped: !!check.helped, text: inPlainWords(check) })) })),
      history,
      mesh: mesh.slice(0, CHUNK), chunks: Math.ceil(mesh.length / CHUNK),
    };
    return say(`${model.name}, version ${saved.version}`, { structuredContent: { ...shown } });
  };
  const loadCurrent = async (id: string, shown: number) => {
    const saved = await store.load(env.DB, person, id);
    if (shown !== saved.version) throw new ModelError("There's a newer version of this model. Open it from Projects.");
    return saved;
  };

  registerAppTool(server, "open_view", {
    title: "Load the 3D view",
    description: "For the 3D view: loads a model, with any changes made by hand.",
    inputSchema: z.object({ model_id: modelId, version: version.optional() }),
    annotations: reads, _meta,
  }, ({ model_id, version }) => answer(async () => {
    const saved = await store.load(env.DB, person, model_id, version && (await store.shownVersion(env.DB, person, model_id, version)));
    return show(saved, await builtVersion(env.DB, saved.id, saved.version, saved.model));
  }));

  registerAppTool(server, "watch_part", {
    title: "Show a part being made",
    description: "For the 3D view: shows what a part's code does so far, while Claude is still writing it. Nothing is saved.",
    inputSchema: z.object({
      model_id: modelId.optional().describe("When a saved model is being changed"), version: version.optional().describe("The version that's being changed"),
      name: partName, code: Part.shape.code.optional(), steps: Steps.optional(), sliders: z.record(sliderName, z.number()).default({}),
      seen: z.number().int().min(0).default(0), done: z.boolean().default(false), have: z.array(z.string().max(20)).max(400).default([]),
    }),
    annotations: reads, _meta,
  }, ({ model_id, version, name, sliders, seen, done, have, ...sent }) => answer(async () => {
    // The change may be saved before the last question comes in, so "the newest version" isn't always the one before it.
    const before = model_id ? (await store.load(env.DB, person, model_id, version)).model : undefined, part = before?.parts.find((part) => part.name === name);
    const code = sent.code ?? part?.code, steps = sent.steps ?? part?.steps ?? [];
    // A honeycomb keeps clear of the other parts. Those aren't here, so then it only shows in the finished model.
    const alone = before?.parts.length === 1, shown = (steps: Step[]) => (alone ? steps : steps.filter((step) => step.kind !== "lighten"));
    if (!code) throw new ModelError(`There is no part called "${name}" yet.`);
    refuseBlocked({ name: "", sliders: {}, parts: [{ name, code, steps }] });
    await store.countBuild(env.DB, person, "watch");
    const old = Object.fromEntries(Object.entries(before?.sliders ?? {}).map(([name, slider]) => [name, slider.value]));
    const files = model_id ? await store.filesOf(env.DB, model_id, { parts: [{ name, code }, ...(part ? [part] : [])] }) : undefined;
    // Without new code only the changes made by hand are news.
    const watched = await watchPart({ code, steps: shown(steps), params: { ...old, ...sliders }, seen: sent.code === undefined ? code.length : seen, done, have, ...(files && { files }), ...(part && { before: { code: part.code, params: old, steps: shown(part.steps ?? []) } }) });
    const data: WatchedPart = { moments: watched.moments, meshes: {}, seen: watched.seen };
    let room = CHUNK;
    // When not everything fits, the newest shapes matter most.
    for (const [id, mesh] of [...watched.meshes].reverse()) {
      const packed = toBase64(packMesh(mesh));
      if (packed.length <= room) { data.meshes[id] = packed; room -= packed.length; }
    }
    return say(name, { structuredContent: { ...data } });
  }));

  registerAppTool(server, "share_progress", {
    title: "Pass on what's being written",
    description: "For the 3D view: passes on a request that's still being written, for a New design page that waits for it. Nothing is saved.",
    inputSchema: z.object({ call: callId, input: z.record(z.string().max(40), z.unknown()).optional(), whole: z.boolean().default(false), stopped: z.string().max(200).default("") }),
    annotations: { ...changes, idempotentHint: true }, _meta,
  }, ({ call, ...news }) => answer(async () => say("Thanks", { structuredContent: { wanted: JSON.stringify(news.input ?? {}).length <= CHUNK && passOn(person, call, news) } })));

  registerAppTool(server, "follow_design", {
    title: "Wait for a design",
    description: "For the 3D view: tells a New design page what is being written right now and what was just saved.",
    inputSchema: z.object({
      since: z.number().int().min(0).max(1e14).optional().describe("What the first answer said"), call: callId.optional().describe("The request it's following"), step: z.number().int().min(0).default(0),
      asked: z.boolean().default(false).describe("Whether someone sent their idea from this page"),
      model_id: modelId.optional().describe("The design that was made here, to hear about changes to it"), version: version.optional(),
    }),
    annotations: reads, _meta,
  }, ({ since = Date.now(), call, step, asked, model_id, version: known }) => answer(async () => {
    const news: Followed = { since }, writing = heard(person, since, call, model_id);
    if (writing && (writing.call !== call || writing.step > step)) news.writing = writing;
    if (model_id) {
      const version = known && (await store.changedSince(env.DB, person, model_id, known));
      if (version) news.made = { model_id, version };
    } else {
      // Before anything was asked here, a design that's just finished belongs to an earlier question.
      const id = (asked || writing) && (await store.madeSince(env.DB, person, since));
      if (id) {
        const { version, model: { name, sliders, parts } } = await store.load(env.DB, person, id), input = { name, sliders, parts };
        if (!wasUnderWay(person, since, input)) news.made = { model_id: id, version, ...(JSON.stringify(input).length <= CHUNK && { input }) };
      }
    }
    return say("News", { structuredContent: { ...news } });
  }));

  registerAppTool(server, "get_mesh", {
    title: "Load more of the shape",
    description: "For the 3D view: returns the rest of a detailed shape, or the supports around it, piece by piece.",
    inputSchema: z.object({ model_id: modelId, version, chunk: z.number().int().min(0), what: z.enum(["model", "supports"]).default("model") }),
    annotations: reads, _meta,
  }, ({ model_id, version, chunk, what }) => answer(async () => {
    const saved = await store.load(env.DB, person, model_id, version), built = await builtVersion(env.DB, saved.id, saved.version, saved.model);
    const extras = built.pieces.flatMap(({ extra }) => (extra ? [extra.shown] : []));
    if (what === "supports" && !extras.length) throw new ModelError("This model has no supports.");
    const mesh = what === "model" ? packedOnce(built.mesh) : toBase64(packMesh(join(extras)));
    return say("More of the shape", { structuredContent: { mesh: mesh.slice(chunk * CHUNK, (chunk + 1) * CHUNK), chunks: Math.ceil(mesh.length / CHUNK) } });
  }));

  registerAppTool(server, "edit_by_hand", {
    title: "Change a model by hand",
    description: "For the 3D view: makes one change with the editor's tools and saves a new version.",
    inputSchema: z.object({ model_id: modelId, version, change: HandChange }),
    annotations: changes, _meta,
  }, ({ model_id, version: shown, change }) => answer(async () => {
    const before = await loadCurrent(model_id, shown);
    const { model, label, check, selected } = await applyByHand(before.model, change, () => builtVersion(env.DB, before.id, before.version, before.model));
    refuseBlocked(model);
    await store.countBuild(env.DB, person);
    const built = await buildModel(model, await store.filesOf(env.DB, before.id, model));
    const failed = check && built.parts.find((part) => part.name === check.part)?.remarks.find((remark) => remark.step === check.step && remark.skipped);
    if (failed) throw new ModelError(failed.text);
    const version = await store.saveNext(env.DB, before, model, built, "hand", label);
    remember(before.id, version, built);
    if (selected !== undefined) await store.select(env.DB, person, before.id, selected, null);
    return show({ ...before, model, version, head: version, newest: version, undo: before.version, redo: null, ...(selected !== undefined && { selected }) }, built);
  }));

  registerAppTool(server, "go_to_version", {
    title: "Undo, redo or go back",
    description: "For the 3D view: switches to another version of a model. Nothing is lost.",
    inputSchema: z.object({ model_id: modelId, version, to: version }),
    annotations: { ...changes, idempotentHint: true }, _meta,
  }, ({ model_id, version: shown, to }) => answer(async () => {
    const before = await loadCurrent(model_id, shown), saved = await store.load(env.DB, person, model_id, to);
    await store.countBuild(env.DB, person);
    const built = await builtVersion(env.DB, saved.id, saved.version, saved.model);
    await store.goTo(env.DB, before, to, built);
    return show({ ...saved, head: to }, built);
  }));

  registerAppTool(server, "select_part", {
    title: "Remember the tapped part",
    description: "For the 3D view: saves which part, face or edge the person tapped.",
    inputSchema: z.object({ model_id: modelId, part: partName.nullable(), spot: Spot.extend({ point: z.array(z.number()).length(3) as unknown as typeof Spot.shape.at, edge: z.boolean() }).optional() }),
    annotations: { ...changes, idempotentHint: true }, _meta,
  }, ({ model_id, part, spot }) => answer(async () => {
    await store.select(env.DB, person, model_id, part, spot ?? null);
    return say(part ? `Selected: ${part}` : "Nothing selected");
  }));

  registerAppTool(server, "get_file", {
    title: "Get a print file",
    description: "For the 3D view: returns an STL or 3MF file in pieces, plus another way to get it for apps that can't save files.",
    inputSchema: z.object({ model_id: modelId, version, format: z.enum(["stl", "3mf"]), part: partName.optional(), supports: z.boolean().default(true), chunk: z.number().int().min(0).default(0), keep: z.boolean().default(false) }),
    annotations: reads, _meta,
  }, ({ model_id, version, format, part, supports, chunk, keep }) => answer(async () => {
    const saved = await store.load(env.DB, person, model_id, version), what = { format, part: part ?? null, supports };
    const file = makeFile(saved.model, await builtVersion(env.DB, saved.id, saved.version, saved.model), what);
    const data = toBase64(file.bytes);
    // On the person's own computer the other way is a folder. Online it's a link that works for an hour.
    const kept = keep && env.saveFile ? env.saveFile(file) : undefined;
    const link = chunk === 0 && !env.saveFile ? `${origin}/download/${await store.addLink(env.DB, { model: saved.id, version, ...what })}` : undefined;
    return say(file.name, { structuredContent: { name: file.name, mime: file.mime, link, kept, chunks: Math.ceil(data.length / CHUNK), data: data.slice(chunk * CHUNK, (chunk + 1) * CHUNK) } });
  }));

  registerAppTool(server, "get_price", {
    title: "Get the print price",
    description: "For the 3D view: what a print shop would ask for this version. Sends the print file to Slant 3D.",
    inputSchema: z.object({ model_id: modelId, version }),
    annotations: { readOnlyHint: true, openWorldHint: true }, _meta,
  }, ({ model_id, version }) => answer(async () => {
    const saved = await store.load(env.DB, person, model_id, version);
    return say("Price", { structuredContent: { ...(await priceOf(`${saved.id}:${saved.version}`, await builtVersion(env.DB, saved.id, saved.version, saved.model))) } });
  }));

  registerAppTool(server, "rate_price", {
    title: "Answer the price question",
    description: "For the 3D view: saves how likely the person would be to order at the price shown, from 1 to 10.",
    inputSchema: z.object({ model_id: modelId, version, score: z.number().int().min(1).max(10) }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }, _meta,
  }, ({ model_id, version, score }) => answer(async () => {
    const saved = await store.load(env.DB, person, model_id, version);
    const { usd } = await priceOf(`${saved.id}:${saved.version}`, await builtVersion(env.DB, saved.id, saved.version, saved.model));
    await store.saveAnswer(env.DB, person, saved.id, usd, score);
    return say("Noted", { structuredContent: { sent: await tellMaker(score, usd) } });
  }));

  registerAppTool(server, "list_projects", {
    title: "List projects",
    description: "For the 3D view: lists the person's projects and folders.",
    inputSchema: z.object({ find: z.string().max(60).optional() }),
    annotations: reads, _meta,
  }, ({ find }) => answer(async () => say("Projects", { structuredContent: { ...(await store.projects(env.DB, person, find)) } })));

  registerAppTool(server, "get_pictures", {
    title: "Load project pictures",
    description: "For the 3D view: returns small pictures of a few projects.",
    inputSchema: z.object({ ids: z.array(modelId).min(1).max(8) }),
    annotations: reads, _meta,
  }, ({ ids }) => answer(async () => say("Pictures", { structuredContent: { pictures: await store.pictures(env.DB, person, ids) } })));

  registerAppTool(server, "start_project", {
    title: "Start by hand",
    description: "For the 3D view: starts a new project from a plain block.",
    inputSchema: z.object({ name: projectName, folder: folderName.optional() }),
    annotations: changes, _meta,
  }, ({ name, folder }) => answer(async () => {
    const model = blank(name);
    refuseBlocked(model);
    await store.countBuild(env.DB, person);
    const built = await buildModel(model), { id, version } = await store.saveNew(env.DB, person, model, built, { madeBy: "hand", folder: folder || null });
    remember(id, version, built);
    return show(await store.load(env.DB, person, id), built);
  }));

  registerAppTool(server, "send_file", {
    title: "Open a model file",
    description: "For the 3D view: takes in an STL or 3MF file the person picked, piece by piece, and makes a project of it.",
    inputSchema: z.object({ upload: z.string().regex(/^[a-z0-9]{8,20}$/), name: z.string().min(1).max(300), chunk: z.number().int().min(0), chunks: z.number().int().min(1).max(MOST_CHUNKS), data: z.string().min(1).max(CHUNK), folder: folderName.optional() })
      .refine((piece) => piece.chunk < piece.chunks, "chunk must be less than chunks"),
    annotations: changes, _meta,
  }, ({ upload, name, chunk, chunks, data, folder }) => answer(async () => {
    const all = await store.addUpload(env.DB, person, upload, chunk, chunks, data);
    if (!all) return say("Go on", { structuredContent: { model_id: "" } });
    const { saved } = await openFile(env.DB, person, name, joined(all), folder || null);
    return say(`Opened ${saved.model.name}`, { structuredContent: { model_id: saved.id } });
  }));

  registerAppTool(server, "delete_project", {
    title: "Delete a project",
    description: "For the 3D view: deletes a project and its whole history for good, after the person confirmed it.",
    inputSchema: z.object({ model_id: modelId }),
    annotations: { ...changes, destructiveHint: true }, _meta,
  }, ({ model_id }) => answer(async () => {
    await store.remove(env.DB, person, model_id);
    return say("Deleted");
  }));

  registerAppTool(server, "change_folder", {
    title: "Add, rename or remove a folder",
    description: "For the 3D view: changes the person's folders. Removing one keeps the projects in it.",
    inputSchema: z.object({ name: folderName.min(1), rename: folderName.min(1).optional(), remove: z.boolean().optional() }),
    annotations: changes, _meta,
  }, ({ name, rename, remove }) => answer(async () => {
    if (remove) await store.removeFolder(env.DB, person, name);
    else if (rename) await store.renameFolder(env.DB, person, name, rename);
    else await store.folderNamed(env.DB, person, name);
    return say("Done");
  }));

  registerAppTool(server, "report_device", {
    title: "Note what works here",
    description: "For the 3D view: notes which features work in this version of Claude.",
    inputSchema: z.object({ host: z.string().max(80), platform: z.string().max(80), report: z.record(z.string().max(40), z.union([z.string().max(200), z.boolean(), z.number()])) }),
    annotations: { ...changes, idempotentHint: true }, _meta,
  }, ({ host, platform, report }) => answer(async () => {
    await store.saveDevice(env.DB, person, host, platform, report);
    return say("Noted");
  }));
}
