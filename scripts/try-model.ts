// Builds a model from tests/models.ts and writes its picture and files to out/.
// Run with: npm run try -- headphoneHook
import { mkdirSync, writeFileSync } from "node:fs";
import { join, type Model } from "../src/engine/engine.ts";
import { packMesh, to3mf, toBase64, toStl } from "../src/engine/files.ts";
import { nodeEngine } from "../src/engine/node.ts";
import { renderViews } from "../src/engine/render.ts";
import * as models from "../tests/models.ts";

const name = process.argv[2] ?? "headphoneHook";
const model = (models as Record<string, Model>)[name];
if (!model) throw new Error(`No model called ${name}. Try: ${Object.keys(models).join(", ")}`);

// Manifold is one very long line of code, which Node would print in full with any crash.
process.on("uncaughtException", (error) => { console.error((error.stack ?? String(error)).split("\n").filter((line) => line.length < 300).slice(0, 8).join("\n")); process.exit(1); });

const engine = await nodeEngine();
const time = <T>(label: string, work: () => T): T => { const start = performance.now(); const result = work(); console.log(`${label}: ${Math.round(performance.now() - start)} ms`); return result; };
const built = time("build and check", () => engine.build(model));
const picture = time("picture", () => renderViews(built.mesh, built.parts.map((part) => part.color)));
mkdirSync("out", { recursive: true });
writeFileSync(`out/${name}.png`, picture.png);
const ready = built.pieces.map(({ name, print, extra }) => ({ name, mesh: extra ? join([print, extra.print]) : print }));
writeFileSync(`out/${name}.stl`, toStl(ready.map(({ mesh }) => mesh)));
writeFileSync(`out/${name}.3mf`, to3mf(model.name, ready));
console.log(`${built.mesh.triangles.length / 3} triangles, picture ${Math.round(picture.png.length / 1024)} KB, view data ${toBase64(packMesh(built.mesh)).length} characters`);
for (const piece of built.pieces) for (const check of piece.checks) console.log(`${piece.name} ${check.result.padEnd(4)} ${check.id}: ${check.detail}`);
for (const note of built.notes) console.log(`note: ${note}`);
