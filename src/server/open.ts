// Turns a model file made elsewhere into a project, so it can be changed like any other.
import type { Model } from "../engine/engine.ts";
import { ModelError } from "../engine/sandbox.ts";
import { plainName } from "../engine/opened.ts";
import { refuseBlocked } from "./blocked.ts";
import { buildModel, readFile, remember } from "./builds.ts";
import * as store from "./store.ts";

export async function openFile(db: D1Database, person: string, file: string, bytes: Uint8Array, folder: string | null = null): Promise<{ saved: store.Saved; notes: string[] }> {
  const name = plainName(file);
  refuseBlocked({ name, sliders: {}, parts: [] });
  await store.countBuild(db, person);
  const { objects, notes } = await readFile(file, bytes);
  const files = new Map(objects.map(({ shape }) => [store.shortId(10), shape])), ids = [...files.keys()];
  const model: Model = { name, sliders: {}, parts: objects.map((object, i) => ({ name: object.name, code: `return opened("${ids[i]}");`, ...(objects.length > 1 && { piece: object.name }) })) };
  refuseBlocked(model);
  const built = await buildModel(model, files), { id, version } = await store.saveNew(db, person, model, built, { madeBy: "hand", label: "Opened from a file", folder, files });
  remember(id, version, built);
  return { saved: await store.load(db, person, id), notes };
}

/** Puts the pieces the 3D view sent back together. */
export function joined(chunks: string[]): Uint8Array {
  try {
    const text = atob(chunks.join("")), bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return bytes;
  } catch {
    throw new ModelError("The file didn't arrive in one piece. Try again.");
  }
}
