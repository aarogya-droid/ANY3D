import quickjsVariant from "@jitl/quickjs-wasmfile-release-sync";
import loadManifold from "manifold-3d";
import manifoldWasm from "manifold-3d/manifold.wasm";
import { newQuickJSWASMModuleFromVariant, newVariant } from "quickjs-emscripten-core";
// Wrangler only treats an import as WASM when the path itself ends in .wasm, hence the long way round.
import quickjsWasm from "../../node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm";
import { Engine, type Built, type Model } from "../engine/engine.ts";
import type { Look, Watched } from "../engine/live.ts";
import type { Files, Opened } from "../engine/opened.ts";
import { ModelError } from "../engine/sandbox.ts";
import { filesOf } from "./store.ts";

let engine: Promise<Engine> | undefined;

/**
 * Workers can't compile WASM at run time, so both libraries are given the ready-made modules.
 * Manifold adds its own functions to this object, so every start needs a new one.
 */
const manifoldOptions = () => ({
  locateFile: () => "",
  instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
    const instance = new WebAssembly.Instance(manifoldWasm, imports);
    done(instance, manifoldWasm);
    return instance.exports;
  },
});

async function startEngine(): Promise<Engine> {
  const [wasm, quickjs] = await Promise.all([
    loadManifold(manifoldOptions()),
    newQuickJSWASMModuleFromVariant(newVariant(quickjsVariant, { wasmModule: quickjsWasm })),
  ]);
  wasm.setup();
  return new Engine(wasm, quickjs);
}

/** After a crash the engine's memory can't be trusted, so it's replaced and the work gets one more try. */
async function withEngine<T>(work: (engine: Engine) => T): Promise<T> {
  for (let retry = false; ; retry = true) {
    const current = (engine ??= startEngine());
    try {
      return work(await current);
    } catch (error) {
      if (error instanceof ModelError) throw error;
      if (engine === current) engine = undefined;
      if (retry) throw error;
    }
  }
}

/** `files` are the opened files the model uses. filesOf in store.ts gets them. */
export const buildModel = (model: Model, files?: Files): Promise<Built> => withEngine((engine) => engine.build(model, files));
export const readFile = (file: string, bytes: Uint8Array): Promise<Opened> => withEngine((engine) => engine.open(file, bytes));
export const watchPart = (look: Look): Promise<Watched> => withEngine((engine) => engine.watch(look));

/** Recent builds, so the 3D view and downloads don't rebuild what Claude just made. */
const recent = new Map<string, Built>();
const KEEP = 8;

export async function builtVersion(db: D1Database, id: string, version: number, model: Model): Promise<Built> {
  const key = `${id}:${version}`;
  // A long chat asks for many models at once, and building one holds everything else up. This pause lets
  // finished answers go out first, and whoever asks for a model that was just built finds it below.
  await withEngine(() => {});
  await new Promise((resolve) => setTimeout(resolve, 0));
  const built = recent.get(key) ?? (await buildModel(model, await filesOf(db, id, model)));
  remember(id, version, built);
  return built;
}

export function remember(id: string, version: number, built: Built): void {
  const key = `${id}:${version}`;
  recent.delete(key);
  recent.set(key, built);
  if (recent.size > KEEP) recent.delete(recent.keys().next().value!);
}
