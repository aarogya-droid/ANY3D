import { SHARP } from "../engine/edges.ts";
import type { Mesh } from "../engine/engine.ts";

/** Everything the screen needs to draw a mesh with smooth curves and crisp edges. */
export interface Drawable { positions: Float32Array; normals: Float32Array; /** One list of lines for every part. */ lines: number[][] }

export function drawable(mesh: Mesh, parts: number): Drawable {
  const { positions: points, triangles, owner } = mesh, corners = triangles.length;
  const positions = new Float32Array(corners * 3), normals = new Float32Array(corners * 3);
  const weighted = new Float32Array(corners), facing = new Float32Array(corners);
  for (let i = 0; i < corners; i++) positions.set(points.subarray(triangles[i]! * 3, triangles[i]! * 3 + 3), i * 3);
  for (let t = 0; t < corners; t += 3) {
    const p = t * 3;
    const ux = positions[p + 3]! - positions[p]!, uy = positions[p + 4]! - positions[p + 1]!, uz = positions[p + 5]! - positions[p + 2]!;
    const vx = positions[p + 6]! - positions[p]!, vy = positions[p + 7]! - positions[p + 1]!, vz = positions[p + 8]! - positions[p + 2]!;
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx], length = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
    for (let i = 0; i < 3; i++) { weighted[t + i] = n[i]!; facing[t + i] = n[i]! / length; }
  }
  const alike = (a: number, b: number) => facing[a]! * facing[b]! + facing[a + 1]! * facing[b + 1]! + facing[a + 2]! * facing[b + 2]! > SHARP;

  // List the triangles around every point, then blend the ones that face nearly the same way.
  const starts = new Uint32Array(points.length / 3 + 1), around = new Uint32Array(corners);
  for (const v of triangles) starts[v + 1]!++;
  for (let v = 1; v < starts.length; v++) starts[v]! += starts[v - 1]!;
  const next = starts.slice();
  for (let i = 0; i < corners; i++) around[next[triangles[i]!]!++] = i - (i % 3);
  for (let i = 0; i < corners; i++) {
    const self = i - (i % 3), v = triangles[i]!;
    let x = 0, y = 0, z = 0;
    for (let k = starts[v]!; k < starts[v + 1]!; k++) {
      const other = around[k]!;
      if (alike(self, other)) { x += weighted[other]!; y += weighted[other + 1]!; z += weighted[other + 2]!; }
    }
    const length = Math.hypot(x, y, z) || 1;
    normals[i * 3] = x / length; normals[i * 3 + 1] = y / length; normals[i * 3 + 2] = z / length;
  }

  // Draw a line wherever two triangles meet at a real edge or belong to different parts.
  const lines = Array.from({ length: parts }, (): number[] => []), sides = new Map<number, number>(), count = points.length / 3;
  for (let i = 0; i < corners; i++) {
    const self = i - (i % 3), a = triangles[i]!, b = triangles[self + ((i + 1) % 3)]!;
    const side = Math.min(a, b) * count + Math.max(a, b), other = sides.get(side);
    if (other === undefined) sides.set(side, self);
    else if (owner[self / 3] !== owner[other / 3] || !alike(self, other)) lines[owner[self / 3]!]!.push(...points.subarray(a * 3, a * 3 + 3), ...points.subarray(b * 3, b * 3 + 3));
  }
  return { positions, normals, lines };
}
