import variant from "@jitl/quickjs-wasmfile-release-sync";
import loadManifold from "manifold-3d";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import { Engine } from "./engine.ts";

/** The engine for tests and scripts. The live server loads the same WASM in src/server/wasm.ts. */
export async function nodeEngine(): Promise<Engine> {
  const [wasm, quickjs] = await Promise.all([loadManifold(), newQuickJSWASMModuleFromVariant(variant)]);
  wasm.setup();
  return new Engine(wasm, quickjs);
}
