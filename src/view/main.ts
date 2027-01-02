import { applyDocumentTheme, applyHostFonts, applyHostStyleVariables, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import * as editor from "./editor.ts";
import { app, device, go, host, isFull } from "./host.ts";
import * as live from "./live.ts";
import { openProjects } from "./projects.ts";
import "./style.css";
import { $, appear } from "./ui.ts";

/** Ties Claude's messages to the two screens: one model, or the list of projects. */
function show(screen: "editor" | "projects"): void {
  const arriving = $(screen).hidden;
  $("editor").hidden = screen !== "editor";
  $("projects").hidden = screen !== "projects";
  if (arriving) appear([$(screen)]);
}

go.project = (id) => { live.leave(); editor.forget(); show("editor"); void editor.open({ model_id: id }); };
go.projects = (starting) => { live.leave(); show("projects"); void openProjects("", starting); };
go.full = async (on) => {
  const { mode } = await app.requestDisplayMode({ mode: on ? "fullscreen" : "inline" });
  applyContext({ displayMode: mode });
};

app.addEventListener("hostcontextchanged", applyContext);
app.addEventListener("toolinputpartial", ({ arguments: input }) => showProgress(input, false));
app.addEventListener("toolinput", ({ arguments: input }) => showProgress(input, true));
app.addEventListener("toolcancelled", () => live.stop("Stopped before it was finished."));
app.addEventListener("toolresult", (result) => {
  const data = result.structuredContent as { show?: string; find?: string } | undefined;
  if (data?.show === "projects") { show("projects"); void openProjects(data.find ?? ""); return; }
  const text = result.content?.find((item) => item.type === "text")?.text ?? "", picture = result.content?.find((item) => item.type === "image");
  // The picture Claude got too, for devices that can't show 3D.
  if (picture) $<HTMLImageElement>("still").src = `data:${picture.mimeType};base64,${picture.data}`;
  const [, model_id, version] = /model_id (\w+), version (\d+)/.exec(text) ?? [];
  if (result.isError || !model_id) return live.stop("This try had a mistake in it. Baldwin can fix it.");
  void live.finish({ model_id, version: Number(version) });
});

/** While Claude is still writing, people watch it being built. */
function showProgress(input: Record<string, unknown> = {}, whole: boolean): void {
  if (editor.isOpen() || !$("projects").hidden || host.context.toolInfo?.tool.name === "open_projects") return;
  // A file has no story to watch. It opens once it's read.
  if ("path" in input) return editor.cover("Opening your file…", "wait");
  // Goes along with the device report: whether this app passes on Claude's request while it's still being written.
  device.streamed = device.streamed === true || !whole;
  if (typeof input.name === "string" && input.name) $<HTMLInputElement>("name").value = input.name;
  live.hear(input, whole);
}

function applyContext(changes: McpUiHostContext): void {
  const before = isFull();
  host.context = { ...host.context, ...changes };
  const { context } = host, root = document.documentElement, full = isFull();
  applyDocumentTheme(context.theme ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
  root.dataset.mode = full ? "fullscreen" : "inline";
  for (const [side, size] of Object.entries(context.safeAreaInsets ?? {})) root.style.setProperty(`--${side}`, `${size}px`);
  // In the chat, leave room under the model for the buttons.
  const limits = context.containerDimensions as { height?: number; maxHeight?: number } | undefined, most = limits?.height ?? limits?.maxHeight ?? Infinity;
  root.style.setProperty("--stage-height", `${Math.round(Math.max(220, Math.min(340, most - 190)))}px`);
  if (full !== before) editor.setFullscreen(full);
  else editor.drawAll();
}

await app.connect();
applyContext(app.getHostContext() ?? {});
if (host.context.toolInfo?.tool.name === "open_projects") { show("projects"); void openProjects(); }
else editor.cover("Thinking about the shape…", "wait");
