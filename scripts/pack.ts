// Builds out/idea-to-door.mcpb, the one file people add to their Claude app.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { zipSync } from "fflate";

if (spawnSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--logLevel", "warn"], { stdio: "inherit" }).status !== 0) process.exit(1);

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const files: Record<string, Uint8Array> = {};
const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value, null, 2));

/** Adds a file or a folder. Our TypeScript becomes JavaScript, so it runs in whichever Node the app has. */
function add(path: string): void {
  if (statSync(path).isDirectory()) return readdirSync(path).forEach((name) => add(`${path}/${name}`));
  // Node never reads these: they only help programmers.
  if (/\.(map|tsbuildinfo|d\.[mc]?ts)$/.test(path) || (path.startsWith("node_modules/") && /\.[mc]?ts$/.test(path))) return;
  if (path.startsWith("src/") && path.endsWith(".ts")) {
    const code = stripTypeScriptTypes(readFileSync(path, "utf8")).replace(/(\bfrom\s+|\bimport\s*\(?\s*)(["'])(\.{1,2}\/[^"']+)\.ts\2/g, "$1$2$3.js$2");
    files[path.replace(/\.ts$/, ".js")] = new TextEncoder().encode(code);
  } else files[path] = readFileSync(path);
}

/** A library the server needs while running, and the libraries that one needs. */
const added = new Set<string>();
function library(name: string): void {
  const folder = `node_modules/${name}`;
  // One that isn't here sits inside another library's folder, and came along with it.
  if (added.has(name) || !existsSync(folder)) return;
  added.add(name);
  add(folder);
  const info = JSON.parse(readFileSync(`${folder}/package.json`, "utf8"));
  const peers = Object.keys(info.peerDependencies ?? {}).filter((peer) => !info.peerDependenciesMeta?.[peer]?.optional);
  [...Object.keys(info.dependencies ?? {}), ...peers].forEach(library);
}

["src/engine", "src/server", "src/local", "migrations", "dist/view/index.html", "node_modules/three/LICENSE", "LICENSE"].filter((path) => existsSync(path)).forEach(add);
["@jitl/quickjs-wasmfile-release-sync", "@modelcontextprotocol/client", "@modelcontextprotocol/ext-apps", "@modelcontextprotocol/server", "fflate", "manifold-3d", "quickjs-emscripten-core", "zod"].forEach(library);

files["package.json"] = json({ name: pkg.name, version: pkg.version, type: "module" });
files["manifest.json"] = json({
  manifest_version: "0.3",
  name: "idea-to-door",
  display_name: "Idea to Door",
  version: pkg.version,
  description: "Describe an object and get a 3D-printable model you can change, check, price and download.",
  author: { name: "Idea to Door" },
  server: { type: "node", entry_point: "src/local/start.js", mcp_config: { command: "node", args: ["${__dirname}/src/local/start.js"] } },
  compatibility: { runtimes: { node: ">=22.15.0" } },
});

mkdirSync("out", { recursive: true });
const packed = zipSync(files, { level: 9 });
writeFileSync("out/idea-to-door.mcpb", packed);
console.log(`out/idea-to-door.mcpb: ${(packed.length / 1e6).toFixed(1)} MB, ${Object.keys(files).length} files`);
