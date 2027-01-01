// What the person's app starts. The server was written for Cloudflare, where importing a .wasm file gives
// a compiled module and importing a .html file gives its words. This does the same in Node.
import { registerHooks } from "node:module";

registerHooks({
  load(url, context, next) {
    const give = (value: string) => ({ format: "module", shortCircuit: true, source: `import { readFileSync } from "node:fs";\nexport default ${value};` });
    const file = `new URL(${JSON.stringify(url)})`;
    if (url.endsWith(".wasm")) return give(`new WebAssembly.Module(readFileSync(${file}))`);
    if (url.endsWith(".html")) return give(`readFileSync(${file}, "utf8")`);
    return next(url, context);
  },
});

await import("./server.ts");
