import { inPlainWords } from "../engine/checks.ts";
import { join, type Built, type Extra, type Mesh, type Model } from "../engine/engine.ts";
import { isClosed, to3mf, toStl } from "../engine/files.ts";
import { ModelError } from "../engine/sandbox.ts";
import { builtVersion } from "./builds.ts";
import type { Env } from "./env.ts";
import { openLink } from "./store.ts";

const MIME = { stl: "model/stl", "3mf": "model/3mf" };

/**
 * The whole model (each piece turned to its best printing side) or just one part. Supports go in
 * the same object as the piece they hold, because slicers move separate objects around.
 */
export function makeFile(model: Model, built: Built, { format, part, supports }: { format: "stl" | "3mf"; part: string | null; supports: boolean }): { name: string; mime: string; bytes: Uint8Array<ArrayBuffer> } {
  // A file that fails our checks is never handed out. It would waste someone's time and plastic.
  if (built.result === "fail") {
    const why = built.pieces.flatMap((piece) => piece.checks).filter((check) => check.result === "fail").map(inPlainWords);
    throw new ModelError(`This can't be printed yet, so there's no file. ${[...new Set(why)].join(" ")}`);
  }
  if (!built.pieces.every((piece) => isClosed(piece.print))) throw new ModelError("The file didn't come out closed, so it wasn't made. Change a size a little and try again.");
  const only = part === null ? undefined : built.parts.find((p) => p.name === part);
  if (part !== null && !only) throw new ModelError(`There is no part called "${part}".`);
  const meshOf = ({ print, extra }: { print: Mesh; extra: Extra | null }) => (supports && extra ? join([print, extra.print]) : print);
  const objects = only ? [{ name: only.name, mesh: meshOf(only) }] : built.pieces.map((piece) => ({ name: piece.name === "main" ? model.name : piece.name, mesh: meshOf(piece) }));
  const held = supports && (only ? [only] : built.pieces).some(({ extra }) => extra);
  const bytes = format === "stl" ? toStl(objects.map((object) => object.mesh)) : to3mf(model.name, objects);
  const name = [model.name, part, held && "with supports"].filter(Boolean).join(" ").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "model";
  return { name: `${name}.${format}`, mime: MIME[format], bytes: new Uint8Array(bytes) };
}

/** The backup for apps that can't save files themselves: a private link that works for one hour. */
export async function download(env: Env, token: string): Promise<Response> {
  const found = await openLink(env.DB, token);
  if (!found) return new Response("This download link has expired. Go back to Baldwin and tap Download again.", { status: 404 });
  const { link, model } = found;
  const file = makeFile(model, await builtVersion(env.DB, link.model, link.version, model), link);
  return new Response(file.bytes, {
    headers: { "Content-Type": file.mime, "Content-Disposition": `attachment; filename="${file.name}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}
