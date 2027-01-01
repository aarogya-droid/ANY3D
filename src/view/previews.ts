import { BufferAttribute, BufferGeometry, CanvasTexture, ConeGeometry, CylinderGeometry, DoubleSide, LatheGeometry, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, BoxGeometry, ShapeUtils, SphereGeometry, Vector2, type Object3D } from "three";
import { crossesItself, onFace, outlinePoints, spunOutline, type Axis, type Outline } from "../engine/steps.ts";
import type { Mesh as ModelMesh } from "../engine/engine.ts";
import type { Box, Vec2, Vec3 } from "../engine/vec.ts";
import { ACCENT } from "./scene.ts";

const ghost = (more = {}) => new MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.45, depthTest: false, depthWrite: false, side: DoubleSide, toneMapped: false, ...more });

function placed(geometry: BufferGeometry, matrix: number[], material = ghost()): Object3D {
  const mesh = new Mesh(geometry, material);
  mesh.matrixAutoUpdate = false;
  mesh.matrix.fromArray(matrix);
  mesh.renderOrder = 2;
  return mesh;
}

/** A flat outline pulled along z. `end` is its size at `to`, in percent. */
function prism(points: Vec2[], from: number, to: number, end: number): BufferGeometry {
  const n = points.length, s = end / 100, corners = new Float32Array(n * 6), faces: number[] = [];
  points.forEach(([x, y], i) => { corners.set([x, y, from], i * 3); corners.set([x * s, y * s, to], (n + i) * 3); });
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; faces.push(i, j, n + j, i, n + j, n + i); }
  if (!crossesItself(points)) for (const [a, b, c] of ShapeUtils.triangulateShape(points.map(([x, y]) => new Vector2(x, y)), []) as [number, number, number][]) faces.push(c, b, a, n + a, n + b, n + c);
  return new BufferGeometry().setAttribute("position", new BufferAttribute(corners, 3)).setIndex(faces);
}

/** What a sketch is about to add (`by` above 0) or cut away. */
export function sketchPreview(shape: Outline, by: number, turn: number, end: number, point: Vec3, n: Vec3): Object3D {
  const matrix = new Matrix4().fromArray(onFace(n, point)).multiply(new Matrix4().makeRotationZ((turn * Math.PI) / 180));
  if (shape.type !== "text") return placed(prism(outlinePoints(shape), 0, by, end), matrix.toArray());
  // The real lettering is made on the server, so the preview only shows where it goes.
  const canvas = document.createElement("canvas"), pen = canvas.getContext("2d")!, font = "600 96px ui-rounded, 'Arial Rounded MT Bold', system-ui, sans-serif";
  pen.font = font;
  canvas.width = Math.ceil(pen.measureText(shape.text).width) + 12;
  canvas.height = 128;
  pen.font = font;
  pen.fillStyle = "#ffffff";
  pen.textBaseline = "middle";
  pen.fillText(shape.text, 6, 66);
  const scale = shape.h / 70;
  return placed(new PlaneGeometry(canvas.width * scale, canvas.height * scale).translate(0, 0, Math.max(0, by) + 0.05), matrix.toArray(), ghost({ map: new CanvasTexture(canvas), opacity: 0.95 }));
}

export function holePreview(across: number, deep: number, head: number, point: Vec3, n: Vec3): Object3D[] {
  const matrix = onFace(n, point), made = [placed(prism(outlinePoints({ type: "circle", d: across }), 0, -deep, 100), matrix)];
  if (head > across) made.push(placed(prism(outlinePoints({ type: "circle", d: head }), 0, -(head - across) / 2, (across / head) * 100), matrix));
  return made;
}

/** A half outline spun around a line straight out of the face, or into it. */
export function spinPreview(points: Vec2[], smooth: boolean, cut: boolean, point: Vec3, n: Vec3): Object3D {
  const half = spunOutline(points, smooth, 0).map(([r, up]) => new Vector2(r, cut ? -up : up));
  return placed(new LatheGeometry(half, 56).rotateX(Math.PI / 2), onFace(n, point));
}

/** The bar along a path, from the outlines at its bends. */
export function pathPreview(rings: Vec3[][]): Object3D {
  const m = rings[0]!.length, faces: number[] = [], last = (rings.length - 1) * m;
  for (let i = 0; i < last; i += m) for (let k = 0; k < m; k++) { const j = (k + 1) % m; faces.push(i + k, i + j, i + m + j, i + k, i + m + j, i + m + k); }
  for (let k = 1; k + 1 < m; k++) faces.push(0, k + 1, k, last, last + k, last + k + 1);
  return placed(new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(rings.flat(2)), 3)).setIndex(faces), new Matrix4().toArray());
}

/** The supports around a model. Seen through a little, so the model behind them stays visible. */
export function supportsPreview({ positions, triangles }: ModelMesh): Object3D {
  const corners = new Float32Array(triangles.length * 3);
  triangles.forEach((v, i) => corners.set(positions.subarray(v * 3, v * 3 + 3), i * 3));
  const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(corners, 3));
  geometry.computeVertexNormals();
  return new Mesh(geometry, new MeshStandardMaterial({ color: ACCENT, roughness: 0.7, transparent: true, opacity: 0.72 }));
}

/** A flat sheet that shows where something is mirrored or split. */
export function sheet(axis: Axis, at: number, box: Box): Object3D {
  const size = [0, 1, 2].map((i) => (box.max[i]! - box.min[i]!) * 1.25 + 6) as Vec3, mid = [0, 1, 2].map((i) => (box.max[i]! + box.min[i]!) / 2) as Vec3;
  const i = "xyz".indexOf(axis);
  size[i] = 0.2;
  mid[i] = at;
  const mesh = new Mesh(new BoxGeometry(...size), ghost({ opacity: 0.3, depthTest: true }));
  mesh.position.set(...mid);
  return mesh;
}

/** A plain shape standing on `to`, the middle of its underside. */
export function shapePreview(shape: string, x: number, y: number, z: number, to: Vec3): Object3D {
  const upright = (geometry: BufferGeometry) => geometry.rotateX(Math.PI / 2);
  const geometry = shape === "block" ? new BoxGeometry(x, y, z) : shape === "ball" ? new SphereGeometry(x / 2, 40, 24) : shape === "cone" ? upright(new ConeGeometry(x / 2, z, 48)) : upright(new CylinderGeometry(x / 2, x / 2, z, 48));
  const mesh = new Mesh(geometry, ghost({ depthTest: true, opacity: 0.55 }));
  mesh.position.set(to[0], to[1], to[2] + (shape === "ball" ? x : z) / 2);
  return mesh;
}
