import { strToU8, unzlibSync, zipSync, zlibSync } from "fflate";
import type { Mesh } from "./engine.ts";

/** STL has no units. Every slicer assumes mm, which is what we use. */
export function toStl(meshes: Mesh[]): Uint8Array {
  const laid = layOut(meshes);
  const count = laid.reduce((sum, mesh) => sum + mesh.triangles.length / 3, 0);
  const out = new Uint8Array(84 + count * 50), view = new DataView(out.buffer);
  view.setUint32(80, count, true);
  let at = 84;
  for (const { positions, triangles } of laid) {
    for (let t = 0; t < triangles.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((i) => positions.subarray(triangles[t + i]! * 3, triangles[t + i]! * 3 + 3)) as [Float32Array, Float32Array, Float32Array];
      const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!], v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
      const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!], l = Math.hypot(...n) || 1;
      for (const value of [n[0]! / l, n[1]! / l, n[2]! / l, ...a, ...b, ...c]) { view.setFloat32(at, value, true); at += 4; }
      at += 2;
    }
  }
  return out;
}

/**
 * True if the surface has no holes, which a slicer can't work around. Corners in the same place count
 * as one, because an STL keeps no record of which triangles share them.
 */
export function isClosed({ positions, triangles }: Mesh): boolean {
  const places = new Map<string, number>(), at = new Uint32Array(positions.length / 3);
  for (let i = 0; i < at.length; i++) {
    const key = `${positions[i * 3]},${positions[i * 3 + 1]},${positions[i * 3 + 2]}`;
    let found = places.get(key);
    if (found === undefined) places.set(key, (found = places.size));
    at[i] = found;
  }
  // Each edge must be walked as often one way as the other.
  const walked = new Map<number, number>();
  for (let t = 0; t < triangles.length; t += 3) {
    for (let side = 0; side < 3; side++) {
      const a = at[triangles[t + side]!]!, b = at[triangles[t + ((side + 1) % 3)]!]!;
      if (a === b) continue;
      const key = Math.min(a, b) * places.size + Math.max(a, b);
      walked.set(key, (walked.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  return triangles.length > 0 && [...walked.values()].every((net) => net === 0);
}

/** 3MF keeps millimetres and names, so slicers open it at the right size with labelled pieces. */
export function to3mf(title: string, objects: { name: string; mesh: Mesh }[]): Uint8Array {
  const laid = layOut(objects.map((object) => object.mesh));
  const num = (v: number) => String(Math.round(v * 1e5) / 1e5);
  const body = laid.map((mesh, i) => {
    const vertices: string[] = [], triangles: string[] = [];
    for (let v = 0; v < mesh.positions.length; v += 3) vertices.push(`<vertex x="${num(mesh.positions[v]!)}" y="${num(mesh.positions[v + 1]!)}" z="${num(mesh.positions[v + 2]!)}"/>`);
    for (let t = 0; t < mesh.triangles.length; t += 3) triangles.push(`<triangle v1="${mesh.triangles[t]}" v2="${mesh.triangles[t + 1]}" v3="${mesh.triangles[t + 2]}"/>`);
    return `<object id="${i + 1}" type="model" name="${xml(objects[i]!.name)}"><mesh><vertices>${vertices.join("")}</vertices><triangles>${triangles.join("")}</triangles></mesh></object>`;
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Title">${xml(title)}</metadata><resources>${body.join("")}</resources><build>${laid.map((_, i) => `<item objectid="${i + 1}"/>`).join("")}</build></model>`;
  return zipSync({
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`),
    "3D/3dmodel.model": strToU8(model),
    // Files are made again for every chunk we send, so the date inside must not change in between.
  }, { level: 6, mtime: new Date(2026, 0, 1) });
}

/** Puts pieces side by side on the bed with a gap, and moves everything into positive space. */
function layOut(meshes: Mesh[]): Mesh[] {
  let x = 0;
  return meshes.map((mesh) => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity;
    for (let v = 0; v < mesh.positions.length; v += 3) {
      minX = Math.min(minX, mesh.positions[v]!); maxX = Math.max(maxX, mesh.positions[v]!); minY = Math.min(minY, mesh.positions[v + 1]!);
    }
    const shift = x - minX;
    x += maxX - minX + 6;
    return { ...mesh, positions: mesh.positions.map((v, i) => (i % 3 === 0 ? v + shift : i % 3 === 1 ? v - minY : v)) };
  });
}

/** The official 3MF reader, used by several slicers, rejects numeric escapes such as &#38;. */
const ESCAPES: Record<string, string> = { "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" };
const xml = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[<>&"']/g, (c) => ESCAPES[c]!);

/**
 * Packs a mesh for the 3D view: a small header, 16-bit positions, 32-bit triangle corners and one
 * byte per triangle for its part, then deflated. Tool results in Claude are capped at about
 * 150,000 characters, so size matters more than elegance here.
 */
export function packMesh(mesh: Mesh): Uint8Array {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  mesh.positions.forEach((v, i) => { min[i % 3] = Math.min(min[i % 3]!, v); max[i % 3] = Math.max(max[i % 3]!, v); });
  const step = Math.max(...max.map((v, i) => v - min[i]!), 1e-6) / 65535;
  const verts = mesh.positions.length, tris = mesh.triangles.length;
  // Storing each number's change from the one before it roughly halves the packed size.
  const header = new DataView(new ArrayBuffer(24)), points = new Uint16Array(verts), corners = new Int32Array(tris);
  header.setUint32(0, verts / 3, true); header.setUint32(4, tris / 3, true);
  min.forEach((v, i) => header.setFloat32(8 + i * 4, v, true)); header.setFloat32(20, step, true);
  const whole = Uint16Array.from(mesh.positions, (v, i) => Math.round((v - min[i % 3]!) / step));
  whole.forEach((v, i) => { points[i] = v - (i > 2 ? whole[i - 3]! : 0); });
  mesh.triangles.forEach((v, i) => { corners[i] = v - (i ? mesh.triangles[i - 1]! : 0); });
  const planes = [split(new Uint8Array(points.buffer), 2), split(new Uint8Array(corners.buffer), 4), Uint8Array.from(mesh.owner)];
  const out = new Uint8Array(24 + planes.reduce((sum, plane) => sum + plane.length, 0));
  out.set(new Uint8Array(header.buffer));
  let at = 24;
  for (const plane of planes) { out.set(plane, at); at += plane.length; }
  return zlibSync(out, { level: 9 });
}

export function unpackMesh(packed: Uint8Array): Mesh {
  const raw = unzlibSync(packed), header = new DataView(raw.buffer, raw.byteOffset, 24);
  const verts = header.getUint32(0, true) * 3, tris = header.getUint32(4, true) * 3;
  const min = [8, 12, 16].map((at) => header.getFloat32(at, true)), step = header.getFloat32(20, true);
  const points = new Uint16Array(merge(raw.subarray(24, 24 + verts * 2), 2).buffer);
  const corners = new Int32Array(merge(raw.subarray(24 + verts * 2, 24 + verts * 2 + tris * 4), 4).buffer);
  const positions = new Float32Array(verts), triangles = new Uint32Array(tris);
  for (let i = 3; i < verts; i++) points[i] = points[i]! + points[i - 3]!;
  for (let i = 0; i < verts; i++) positions[i] = min[i % 3]! + points[i]! * step;
  for (let i = 0, last = 0; i < tris; i++) triangles[i] = last += corners[i]!;
  return { positions, triangles, owner: Uint16Array.from(raw.subarray(24 + verts * 2 + tris * 4)) };
}

/** Groups low bytes together and high bytes together, which compresses far better than mixing them. */
function split(bytes: Uint8Array, width: number): Uint8Array {
  const out = new Uint8Array(bytes.length), count = bytes.length / width;
  for (let i = 0; i < bytes.length; i++) out[(i % width) * count + Math.floor(i / width)] = bytes[i]!;
  return out;
}

function merge(planes: Uint8Array, width: number): Uint8Array {
  const out = new Uint8Array(planes.length), count = planes.length / width;
  for (let i = 0; i < planes.length; i++) out[i] = planes[(i % width) * count + Math.floor(i / width)]!;
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}