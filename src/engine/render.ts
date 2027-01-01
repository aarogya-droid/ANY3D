import { zlibSync } from "fflate";
import type { Mesh } from "./engine.ts";

type View = { label: string; from: [number, number, number] };
const CORNER: View = { label: "from the front right and above", from: [1, -1.35, 0.95] };
const FRONT: View = { label: "from the front", from: [0, -1, 0] };
const TALL: View[] = [CORNER, FRONT, { label: "from the right side", from: [1, 0, 0] }, { label: "from the back left and above", from: [-1, 1.35, 0.95] }];
/** Flat things such as signs show almost nothing from the side, so look from above and below. */
const FLAT: View[] = [CORNER, { label: "from above", from: [0, 0, 1] }, FRONT, { label: "from the back left and below", from: [-1, 1.35, -0.95] }];
const PLACES = ["top left", "top right", "bottom left", "bottom right"];
const CELL = 420;
const SCALE = 2;
const LIGHT = unit([0.35, -0.55, 0.9]);
const PAPER = [246, 246, 244] as const;
const CARD = 220;
/** The same grey as the cards in the view, so the picture has no visible edge. */
const CARD_PAPER = [44, 44, 46] as const;

/** Draws the model from four angles into one PNG, without a GPU, so Claude can look at its work. */
export function renderViews(mesh: Mesh, colors: string[]): { png: Uint8Array; caption: string } {
  const size = [0, 1, 2].map((axis) => {
    let min = Infinity, max = -Infinity;
    for (let i = axis; i < mesh.positions.length; i += 3) { min = Math.min(min, mesh.positions[i]!); max = Math.max(max, mesh.positions[i]!); }
    return max - min;
  });
  const views = size[2]! < 0.3 * Math.min(size[0]!, size[1]!) ? FLAT : TALL;
  const rgb = colors.map(toRgb);
  const pixels = new Uint8Array(CELL * 2 * CELL * 2 * 3);
  views.forEach((view, i) => {
    const cell = drawView(mesh, rgb, unit(view.from), CELL, PAPER);
    const left = (i % 2) * CELL, top = Math.floor(i / 2) * CELL;
    for (let y = 0; y < CELL; y++) pixels.set(cell.subarray(y * CELL * 3, (y + 1) * CELL * 3), ((top + y) * CELL * 2 + left) * 3);
  });
  return { png: png(pixels, CELL * 2, CELL * 2), caption: views.map((view, i) => `${PLACES[i]}: ${view.label}`).join("; ") };
}

const toRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** One small picture for the list of projects. */
export function renderCard(mesh: Mesh, colors: string[]): Uint8Array {
  return png(drawView(mesh, colors.map(toRgb), unit(CORNER.from), CARD, CARD_PAPER), CARD, CARD);
}

function drawView(mesh: Mesh, colors: number[][], toCamera: number[], cell: number, paper: readonly number[]): Uint8Array {
  const size = cell * SCALE;
  const right = Math.abs(toCamera[2]!) > 0.99 ? [1, 0, 0] : unit(cross([0, 0, 1], toCamera)), up = cross(toCamera, right);
  const count = mesh.positions.length / 3;
  const sx = new Float32Array(count), sy = new Float32Array(count), depth = new Float32Array(count);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let v = 0; v < count; v++) {
    const p = [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!];
    sx[v] = dot(p, right); sy[v] = -dot(p, up); depth[v] = dot(p, toCamera);
    minX = Math.min(minX, sx[v]!); maxX = Math.max(maxX, sx[v]!); minY = Math.min(minY, sy[v]!); maxY = Math.max(maxY, sy[v]!);
  }
  const zoom = (size * 0.84) / Math.max(maxX - minX, maxY - minY, 1);
  const offX = size / 2 - ((minX + maxX) / 2) * zoom, offY = size / 2 - ((minY + maxY) / 2) * zoom;
  for (let v = 0; v < count; v++) { sx[v] = sx[v]! * zoom + offX; sy[v] = sy[v]! * zoom + offY; }

  const near = new Float32Array(size * size).fill(-Infinity);
  const hit = new Int32Array(size * size).fill(-1);
  const triangles = mesh.triangles.length / 3;
  const shade = new Float32Array(triangles), normals = new Float32Array(triangles * 3);
  const corner = (v: number) => [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!];
  for (let t = 0; t < triangles; t++) {
    const [a, b, c] = [mesh.triangles[t * 3]!, mesh.triangles[t * 3 + 1]!, mesh.triangles[t * 3 + 2]!];
    const [pa, pb, pc] = [corner(a), corner(b), corner(c)];
    const normal = unit(cross(minus(pb, pa), minus(pc, pa)));
    if (dot(normal, toCamera) <= 0) continue;
    normals.set(normal, t * 3);
    shade[t] = 0.46 + 0.44 * Math.max(0, dot(normal, LIGHT)) + 0.14 * dot(normal, toCamera);
    const [ax, ay, bx, by, cx, cy] = [sx[a]!, sy[a]!, sx[b]!, sy[b]!, sx[c]!, sy[c]!];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy)));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const u = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area, w = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        if (u < -1e-6 || w < -1e-6 || u + w > 1 + 1e-6) continue;
        const z = u * depth[a]! + w * depth[b]! + (1 - u - w) * depth[c]!, at = y * size + x;
        if (z > near[at]!) { near[at] = z; hit[at] = t; }
      }
    }
  }

  // Outlines, part boundaries and sharp creases get darkened, which makes shapes much easier to read.
  const jump = 14 / zoom;
  const isLine = (at: number, next: number) => {
    const t = hit[at]!, o = hit[next]!;
    if (o === t) return false;
    if (o < 0 || t < 0) return true;
    if (mesh.owner[o] !== mesh.owner[t] || Math.abs(near[next]! - near[at]!) > jump) return true;
    return normals[o * 3]! * normals[t * 3]! + normals[o * 3 + 1]! * normals[t * 3 + 1]! + normals[o * 3 + 2]! * normals[t * 3 + 2]! < 0.8;
  };
  const out = new Uint8Array(cell * cell * 3);
  for (let y = 0; y < cell; y++) {
    for (let x = 0; x < cell; x++) {
      let r = 0, g = 0, b = 0;
      // Nothing in here may create functions or arrays: it runs almost three million times per picture.
      for (let s = 0; s < SCALE * SCALE; s++) {
        const px = x * SCALE + (s % SCALE), py = y * SCALE + Math.floor(s / SCALE), at = py * size + px, t = hit[at]!;
        let color: readonly number[] = paper, light = 1;
        if (t >= 0) { color = colors[mesh.owner[t]!] ?? paper; light = Math.min(1.08, shade[t]!); }
        if ((px + 1 < size && isLine(at, at + 1)) || (py + 1 < size && isLine(at, at + size))) light *= 0.42;
        r += color[0]! * light; g += color[1]! * light; b += color[2]! * light;
      }
      const at = (y * cell + x) * 3, k = SCALE * SCALE;
      out[at] = Math.min(255, r / k); out[at + 1] = Math.min(255, g / k); out[at + 2] = Math.min(255, b / k);
    }
  }
  return out;
}

function png(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height); header.set([8, 2, 0, 0, 0], 8);
  const chunks = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk("IHDR", header), chunk("IDAT", zlibSync(raw, { level: 6 })), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length + 12), view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC[(c ^ byte) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dot(a: readonly number[], b: readonly number[]) { return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!; }
function cross(a: readonly number[], b: readonly number[]) { return [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!]; }
function minus(a: readonly number[], b: readonly number[]) { return [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!]; }
function unit(a: readonly number[]) { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); }
