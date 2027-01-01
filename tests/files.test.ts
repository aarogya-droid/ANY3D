import loadLib3mf from "@3mfconsortium/lib3mf";
import { beforeAll, expect, test, vi } from "vitest";
import type { Built, Engine } from "../src/engine/engine.ts";
import { fromBase64, packMesh, to3mf, toBase64, toStl, unpackMesh } from "../src/engine/files.ts";
import { nodeEngine } from "../src/engine/node.ts";
import { diceBox, headphoneHook } from "./models.ts";

let engine: Engine, box: Built, hook: Built;
beforeAll(async () => {
  engine = await nodeEngine();
  box = engine.build(diceBox);
  hook = engine.build(headphoneHook);
});

/** Adds up the volume inside a closed surface. Any gap or flipped triangle throws it off. */
function stlVolume(stl: Uint8Array): number {
  const view = new DataView(stl.buffer, stl.byteOffset);
  let six = 0;
  for (let at = 84; at < stl.length; at += 50) {
    const v = (corner: number, axis: number) => view.getFloat32(at + 12 + corner * 12 + axis * 4, true);
    six += v(0, 0) * (v(1, 1) * v(2, 2) - v(1, 2) * v(2, 1))
      - v(0, 1) * (v(1, 0) * v(2, 2) - v(1, 2) * v(2, 0))
      + v(0, 2) * (v(1, 0) * v(2, 1) - v(1, 1) * v(2, 0));
  }
  return six / 6;
}

test("the STL holds every piece at full size, sitting on the bed", () => {
  const stl = toStl(box.pieces.map((piece) => piece.print)), view = new DataView(stl.buffer);
  const triangles = box.pieces.reduce((sum, piece) => sum + piece.print.triangles.length / 3, 0);
  const volume = box.pieces.reduce((sum, piece) => sum + piece.volume, 0);
  expect(view.getUint32(80, true)).toBe(triangles);
  expect(stl.length).toBe(84 + 50 * triangles);
  expect(Math.abs(stlVolume(stl) / volume - 1)).toBeLessThan(0.0001);
  let lowest = Infinity;
  for (let at = 84; at < stl.length; at += 50) {
    for (let corner = 0; corner < 3; corner++) lowest = Math.min(lowest, view.getFloat32(at + 20 + corner * 12, true));
  }
  expect(lowest).toBeCloseTo(0, 3);
});

test("the official 3MF reader accepts the file: right names and solid", async () => {
  const lib = await loadLib3mf(), model = new lib.CWrapper().CreateModel();
  const file = to3mf('Dice <box> & "lid"', box.pieces.map((piece) => ({ name: `${piece.name} & <co>`, mesh: piece.print })));
  lib.FS.writeFile("test.3mf", file);
  const reader = model.QueryReader("3mf");
  reader.ReadFromFile("test.3mf");
  expect(reader.GetWarningCount()).toBe(0);
  const found = [];
  for (const objects = model.GetMeshObjects(); objects.MoveNext();) {
    const object = objects.GetCurrentMeshObject();
    found.push({ name: object.GetName(), solid: object.IsManifoldAndOriented(), triangles: object.GetTriangleCount() });
  }
  expect(found).toEqual(box.pieces.map((piece) => ({ name: `${piece.name} & <co>`, solid: true, triangles: piece.print.triangles.length / 3 })));
});

test("the same 3MF made later is exactly the same file", () => {
  vi.useFakeTimers();
  try {
    const [now, later] = ["2026-12-31T10:00:00", "2027-06-01T18:30:00"].map((time) => { vi.setSystemTime(new Date(time)); return to3mf("Box", box.pieces.map((piece) => ({ name: piece.name, mesh: piece.print }))); });
    expect(later).toEqual(now);
  } finally { vi.useRealTimers(); }
});

test("the 3D view gets the same shape, in one small message", () => {
  const text = toBase64(packMesh(hook.mesh)), mesh = unpackMesh(fromBase64(text));
  expect(text.length).toBeLessThan(100_000);
  expect(mesh.triangles).toEqual(hook.mesh.triangles);
  expect(mesh.owner).toEqual(hook.mesh.owner);
  const furthest = mesh.positions.reduce((most, v, i) => Math.max(most, Math.abs(v - hook.mesh.positions[i]!)), 0);
  expect(furthest).toBeLessThan(0.002);
});
