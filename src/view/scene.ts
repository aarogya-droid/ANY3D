import {
  BackSide, Box3, BufferAttribute, BufferGeometry, CanvasTexture, Color, DirectionalLight, DoubleSide, GridHelper, Group, Line, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, NeutralToneMapping, Object3D, PCFShadowMap, PerspectiveCamera, Plane, PlaneGeometry, PMREMGenerator, Points, PointsMaterial, Quaternion, Raycaster, Scene, ShaderMaterial, ShadowMaterial, Sprite, SpriteMaterial,
  Vector2, Vector3, WebGLRenderer, type Material,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { Edges } from "../engine/edges.ts";
import type { Mesh as ModelMesh } from "../engine/engine.ts";
import type { Vec3 } from "../engine/vec.ts";
import { drawable } from "./shading.ts";

const DIRECTIONS = { home: new Vector3(1, -1.35, 0.95), front: new Vector3(0, -1, 0), right: new Vector3(1, 0, 0), top: new Vector3(0, -0.001, 1) };
export type Direction = keyof typeof DIRECTIONS;
export const ACCENT = "#ff9f0a";
const AXES = { x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z: new Vector3(0, 0, 1) };
/** What the camera looks at before there's anything to see. */
export const EMPTY = new Box3(new Vector3(-45, -45, 0), new Vector3(45, 45, 45));

/** What someone tapped. `edge` is the edge right next to the tap, or -1. */
export interface Hit { part: number; triangle: number; point: Vec3; edge: number }

/** Where the camera looks, and where it is counted from there. */
interface View { target: Vector3; away: Vector3 }

/** The 3D picture: turn it, zoom it, tap it. It only draws when something changes, to save battery. */
export class ModelScene {
  private readonly renderer: WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(30, 1, 1, 5000);
  private readonly model = new Group();
  /** Things that aren't part of the model: previews, highlighted edges and dots. */
  private readonly extras = new Group();
  private readonly sun = new DirectionalLight("#ffffff", 1.1);
  private readonly ground = new Mesh(new PlaneGeometry(1, 1), new ShadowMaterial({ opacity: 0.16 }));
  private grid: GridHelper | undefined;
  private gizmo: TransformControls | undefined;
  private readonly pivot = new Object3D();
  private readonly home = new Vector3();
  private onDrag: ((value: Vec3) => void) | undefined;
  private parts: { solid: Mesh<BufferGeometry, MeshStandardMaterial>; inside: Mesh; outline: Mesh; lines: LineSegments<BufferGeometry, LineBasicMaterial>; triangles: number[] }[] = [];
  private picked: number | null = null;
  /** What's shown in place of the model while Claude is still building it. */
  private bench: Group | undefined;
  /** Whether someone turned or zoomed the picture themselves. */
  touched = false;
  /** The size of the picture in pixels, so outlines stay equally thick however far you zoom. */
  private readonly size = { value: new Vector2(1, 1) };
  private mesh: ModelMesh | undefined;
  private found: Edges | undefined;
  private cut: Plane | undefined;
  private radius = 50;
  private readonly centre = new Vector3();
  private frame = 0;
  private drawnAt = 0;
  /** A camera move in progress. */
  private flight: { from: View; to: View; start: number; ms: number } | undefined;
  private readonly sizes = new ResizeObserver(() => this.resize());

  /** Throws when the device can't do 3D. */
  constructor(canvas: HTMLCanvasElement, onTap: (hit: Hit | null, at: { x: number; y: number }) => void) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.localClippingEnabled = true;
    const blur = new PMREMGenerator(this.renderer);
    this.scene.environment = blur.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.65;
    blur.dispose();

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    this.sun.shadow.radius = 6;
    this.ground.receiveShadow = true;
    this.scene.add(this.model, this.extras, this.sun, this.sun.target, this.ground, this.pivot);

    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.addEventListener("change", () => this.redraw());
    this.controls.addEventListener("start", () => { this.touched = true; this.flight = undefined; });

    let down: PointerEvent | undefined;
    canvas.addEventListener("pointerdown", (event) => { down = event.isPrimary && event.button === 0 && !this.gizmo?.axis ? event : undefined; });
    canvas.addEventListener("pointerup", (event) => {
      if (down && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 6) onTap(this.pick(event.clientX, event.clientY), { x: event.clientX, y: event.clientY });
      down = undefined;
    });
    this.sizes.observe(canvas.parentElement!);
  }

  /** Stops everything, for when the device takes 3D away. A new scene needs a new canvas. */
  dispose(): void {
    this.sizes.disconnect();
    cancelAnimationFrame(this.frame);
    this.gizmo?.dispose();
    this.controls.dispose();
    this.renderer.dispose();
  }

  /** In the chat, up and down drags must scroll the chat. The editor gets turning, moving and zooming. */
  setFullscreen(on: boolean): void {
    this.controls.enableZoom = this.controls.enablePan = on;
    this.controls.domElement!.style.touchAction = on ? "none" : "pan-y";
    if (this.grid) this.grid.visible = on;
    this.gridWanted = on;
    this.redraw();
  }
  private gridWanted = false;
  private squares = 0;

  show(mesh: ModelMesh, colors: string[], keepView: boolean): void {
    clear(this.model);
    this.mesh = mesh;
    this.found = undefined;
    this.picked = null;
    this.parts = shapesOf(mesh, colors.length).map(({ solid: geometry, lines, triangles }, i) => {
      const hex = colors[i]!;
      const solid = new Mesh(geometry, new MeshStandardMaterial({ color: new Color(hex), roughness: 0.62, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
      solid.castShadow = solid.receiveShadow = true;
      // When the model is sliced open, the far side of its skin in one flat colour looks like a solid cut.
      const inside = new Mesh(geometry, new MeshBasicMaterial({ color: "#b8741a", side: BackSide, toneMapped: false }));
      inside.visible = false;
      const outline = new Mesh(geometry, new ShaderMaterial({ side: BackSide, uniforms: { size: this.size, color: { value: new Color(ACCENT) } }, ...OUTLINE }));
      outline.visible = false;
      const edges = new LineSegments(lines, new LineBasicMaterial({ color: "#1c1b19", transparent: true, opacity: 0.45 }));
      this.model.add(solid, inside, outline, edges);
      return { solid, inside, outline, lines: edges, triangles };
    });
    this.slice(null);
    if (keepView) this.glide(() => this.frameModel(mesh.positions, true));
    else { this.frameModel(mesh.positions, false); this.arrive(); }
    this.redraw();
  }

  /** Shows a workbench in place of the model, or the model again. */
  stage(bench: Group | null): void {
    if (this.bench) this.scene.remove(this.bench);
    this.bench = bench ?? undefined;
    if (bench) this.scene.add(bench);
    this.model.visible = this.extras.visible = !bench;
    this.touched = false;
    this.flight = undefined;
    this.redraw();
  }

  /** Only the grid, for a design that's still to come. */
  empty(): void {
    this.stage(new Group());
    this.aim(EMPTY.min, EMPTY.max, "home");
  }

  /** Walks the camera around the model a little. */
  turn(by: number): void {
    const away = this.camera.position.clone().sub(this.controls.target).applyAxisAngle(AXES.z, by);
    this.camera.position.copy(this.controls.target).add(away);
  }

  get shape(): ModelMesh { return this.mesh!; }

  /** The edges of the shape on screen, worked out the first time someone needs them. */
  get edges(): Edges { return (this.found ??= new Edges(this.mesh!)); }

  /** Draws an orange outline around the chosen part, so its own colour stays visible. */
  select(part: number | null): void {
    this.picked = part;
    this.parts.forEach(({ solid, outline, lines }, i) => {
      outline.visible = part === i && solid.visible && !this.cut;
      lines.material.color.set(part === i ? ACCENT : "#1c1b19");
      lines.material.opacity = part === i ? 1 : 0.45;
    });
    this.redraw();
  }

  /** Makes one part faint, while a tool shows where it's going. */
  fade(part: number | null): void {
    this.parts.forEach(({ solid: { material }, outline }, i) => {
      const faint = i === part;
      if (faint) outline.visible = false;
      if (material.transparent === faint) return;
      Object.assign(material, { transparent: faint, opacity: faint ? 0.18 : 1, depthWrite: !faint, needsUpdate: true });
    });
    this.redraw();
  }

  hide(hidden: Set<number>): void {
    this.parts.forEach(({ solid, lines, inside }, i) => { solid.visible = lines.visible = !hidden.has(i); inside.visible = !!this.cut && solid.visible; });
    this.select(this.picked);
  }

  look(from: Direction): void {
    this.glide(() => {
      const far = this.camera.position.distanceTo(this.controls.target);
      if (from === "home") this.frameModel(this.mesh!.positions, false);
      else this.camera.position.copy(DIRECTIONS[from]).normalize().multiplyScalar(far).add(this.controls.target);
      this.controls.update();
    });
    this.redraw();
  }

  private view(): View {
    return { target: this.controls.target.clone(), away: this.camera.position.clone().sub(this.controls.target) };
  }

  private stand({ target, away }: View): void {
    this.controls.target.copy(target);
    this.camera.position.copy(target).add(away);
  }

  /** Makes a camera move, then plays it instead of jumping there. */
  private glide(move: () => void, ms = 520): void {
    const from = this.view();
    move();
    const to = this.view();
    if (from.away.distanceTo(to.away) + from.target.distanceTo(to.target) > 0.01) this.fly(from, to, ms);
  }

  /** A new model swings gently into view. */
  private arrive(): void {
    const to = this.view();
    this.fly({ target: to.target, away: to.away.clone().applyAxisAngle(AXES.z, -0.6).multiplyScalar(1.25) }, to, 900);
  }

  private fly(from: View, to: View, ms: number): void {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    this.flight = { from, to, start: 0, ms };
    this.stand(from);
    this.redraw();
  }

  /** One frame of a camera move. It circles the model on the way, and never cuts through it. */
  private soar(now: number): void {
    const flight = this.flight!, { from, to } = flight;
    flight.start ||= now;
    const t = Math.min(1, (now - flight.start) / flight.ms), eased = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
    const turned = new Quaternion().slerp(new Quaternion().setFromUnitVectors(from.away.clone().normalize(), to.away.clone().normalize()), eased);
    const length = from.away.length() + (to.away.length() - from.away.length()) * eased;
    this.stand({ target: from.target.clone().lerp(to.target, eased), away: from.away.clone().normalize().applyQuaternion(turned).multiplyScalar(length) });
    if (t >= 1) this.flight = undefined;
  }

  /** Cuts the picture open, not the model. `at` is in mm along the axis. */
  slice(axis: "x" | "y" | "z" | null, at = 0, flip = false): void {
    this.cut = axis ? new Plane(AXES[axis].clone().multiplyScalar(flip ? 1 : -1), flip ? -at : at) : undefined;
    const planes = this.cut ? [this.cut] : [];
    for (const { solid, inside, lines } of this.parts) {
      for (const material of [solid.material, inside.material, lines.material] as Material[]) { material.clippingPlanes = planes; material.needsUpdate = true; }
      inside.visible = !!this.cut && solid.visible;
    }
    this.select(this.picked);
  }

  /** Takes away previews, highlighted edges and dots. */
  clearExtras(): void { clear(this.extras); this.redraw(); }

  /** Draws see-through shapes over the model, to show what a tool is about to do. */
  preview(...shapes: Object3D[]): void { this.extras.add(...shapes); this.redraw(); }

  /** Draws whole edges as thick orange lines. */
  highlight(stretches: Iterable<number>): void {
    const spots: number[] = [];
    for (const i of stretches) { const { a, b } = this.edges.stretches[i]!; spots.push(...this.edges.point(a), ...this.edges.point(b)); }
    if (!spots.length) return;
    const lines = new LineSegments2(new LineSegmentsGeometry().setPositions(spots), new LineMaterial({ color: ACCENT, linewidth: 4, depthTest: false, transparent: true, toneMapped: false }));
    lines.renderOrder = 3;
    this.extras.add(lines);
    this.redraw();
  }

  /** Lights up some triangles, such as the face someone tapped. */
  face(triangles: Iterable<number>): void {
    const spots = [...triangles].flatMap((t) => [0, 1, 2].flatMap((k) => this.edges.point(this.shape.triangles[t * 3 + k]!)));
    const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(spots), 3));
    this.extras.add(new Mesh(geometry, new MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.38, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, toneMapped: false })));
    this.redraw();
  }

  /** Draws dots, and a line through them when asked. */
  dots(points: Vec3[], joined: boolean): void {
    if (!points.length) return;
    const geometry = new BufferGeometry().setFromPoints(points.map((point) => new Vector3(...point)));
    const dots = new Points(geometry, new PointsMaterial({ color: ACCENT, size: 13, sizeAttenuation: false, map: dotPicture(), alphaTest: 0.5, transparent: true, depthTest: false, toneMapped: false }));
    dots.renderOrder = 4;
    this.extras.add(dots);
    if (joined && points.length > 1) {
      const line = new Line(geometry.clone(), new LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true, toneMapped: false }));
      line.renderOrder = 4;
      this.extras.add(line);
    }
    this.redraw();
  }

  /** Small signs, such as the length of a line. They stay the same size however far you zoom. */
  labels(signs: { at: Vec3; text: string }[]): void {
    const tall = (24 / Math.max(1, this.renderer.domElement.clientHeight)) * 2 * Math.tan((this.camera.fov * Math.PI) / 360);
    for (const { at, text } of signs) {
      const { picture, shape } = signPicture(text), sign = new Sprite(new SpriteMaterial({ map: picture, sizeAttenuation: false, depthTest: false, transparent: true, toneMapped: false }));
      sign.position.set(...at);
      sign.scale.set(tall * shape, tall, 1);
      sign.renderOrder = 5;
      this.extras.add(sign);
    }
    this.redraw();
  }

  /** Copies of one part, each moved by a matrix. `whole` draws them solid, for when the part itself moves. */
  copies(part: number, matrices: number[][], whole = false): Object3D[] {
    return matrices.map((matrix) => {
      const copy = new Mesh(this.parts[part]!.solid.geometry.clone(), new MeshStandardMaterial({ color: ACCENT, roughness: 0.6, ...(!whole && { transparent: true, opacity: 0.5, side: DoubleSide, depthWrite: false }) }));
      copy.matrixAutoUpdate = false;
      copy.matrix.fromArray(matrix);
      return copy;
    });
  }

  /** Arrows or rings to drag. `value` is how far it has moved in mm, or turned in degrees. */
  handles(mode: "translate" | "rotate" | null, middle?: Vec3, value?: Vec3, onDrag?: (value: Vec3) => void): void {
    this.onDrag = onDrag;
    if (!mode || !middle || !value) { this.gizmo?.detach(); this.redraw(); return; }
    if (!this.gizmo) {
      const gizmo = new TransformControls(this.camera, this.renderer.domElement);
      this.gizmo = gizmo;
      gizmo.setTranslationSnap(0.5);
      gizmo.setRotationSnap(Math.PI / 36);
      gizmo.setSize(0.85);
      gizmo.addEventListener("change", () => this.redraw());
      gizmo.addEventListener("dragging-changed", (event) => { this.controls.enabled = !event.value; });
      gizmo.addEventListener("objectChange", () => {
        const { position, rotation } = this.pivot, tidy = (v: number) => Math.round(v * 100) / 100;
        this.onDrag?.(gizmo.mode === "translate"
          ? [tidy(position.x - this.home.x), tidy(position.y - this.home.y), tidy(position.z - this.home.z)]
          : [tidy((rotation.x * 180) / Math.PI), tidy((rotation.y * 180) / Math.PI), tidy((rotation.z * 180) / Math.PI)]);
      });
      this.scene.add(gizmo.getHelper());
    }
    this.gizmo.setMode(mode);
    this.home.set(...middle);
    if (!this.gizmo.dragging) {
      this.pivot.position.copy(this.home);
      // The engine turns around x, then y, then z, which three.js calls ZYX.
      this.pivot.rotation.set(0, 0, 0, "ZYX");
      if (mode === "translate") this.pivot.position.add(new Vector3(...value));
      else this.pivot.rotation.set(...(value.map((v) => (v * Math.PI) / 180) as Vec3), "ZYX");
    }
    this.gizmo.attach(this.pivot);
    this.redraw();
  }

  /** Where a tap lands on an endless flat plane, for drawing on a face. */
  onPlane(at: { x: number; y: number }, origin: Vec3, normal: Vec3): Vec3 | null {
    const spot = this.ray(at.x, at.y).ray.intersectPlane(new Plane().setFromNormalAndCoplanarPoint(new Vector3(...normal), new Vector3(...origin)), new Vector3());
    return spot && [spot.x, spot.y, spot.z];
  }

  /** How many mm one pixel covers at a place in the model. */
  pixel(at: Vec3): number {
    return (2 * this.camera.position.distanceTo(new Vector3(...at)) * Math.tan((this.camera.fov * Math.PI) / 360)) / Math.max(1, this.renderer.domElement.clientHeight);
  }

  private pick(x: number, y: number): Hit | null {
    // Edges at the outline of the model are easy to miss by a hair, so look around the tap as well.
    for (const [dx, dy] of [[0, 0], [7, 0], [-7, 0], [0, 7], [0, -7], [5, 5], [-5, -5], [5, -5], [-5, 5]] as const) {
      const solids = this.parts.filter(({ solid }) => solid.visible);
      const hit = this.ray(x + dx, y + dy).intersectObjects(solids.map(({ solid }) => solid), false).find(({ point }) => !this.cut || this.cut.distanceToPoint(point) >= 0);
      if (!hit) continue;
      const part = this.parts.findIndex(({ solid }) => solid === hit.object), point: Vec3 = [hit.point.x, hit.point.y, hit.point.z];
      const toCamera = this.camera.position.clone().sub(hit.point), { owner } = this.mesh!;
      const facing = (t: number) => { const n = this.edges.normal(t); return n[0] * toCamera.x + n[1] * toCamera.y + n[2] * toCamera.z > 0; };
      const edge = this.edges.nearest(point, this.pixel(point) * 12, ({ faces }) => owner[faces[0]] === part && faces.some(facing));
      return { part, triangle: this.parts[part]!.triangles[hit.faceIndex!]!, point, edge };
    }
    return null;
  }

  private ray(x: number, y: number): Raycaster {
    const box = this.renderer.domElement.getBoundingClientRect(), ray = new Raycaster();
    ray.setFromCamera(new Vector2(((x - box.left) / box.width) * 2 - 1, 1 - ((y - box.top) / box.height) * 2), this.camera);
    return ray;
  }

  private frameModel(points: Float32Array, keepView: boolean): void {
    const min = new Vector3(Infinity, Infinity, Infinity), max = new Vector3(-Infinity, -Infinity, -Infinity), point = new Vector3();
    for (let i = 0; i < points.length; i += 3) { point.fromArray(points, i); min.min(point); max.max(point); }
    const { centre, radius } = middleOf(min, max);
    // Small changes keep the view still. When the model clearly grows, shrinks or shifts, the view goes with it.
    const moved = Math.abs(Math.log(radius / this.radius)) > 0.12 || centre.distanceTo(this.centre) > this.radius * 0.15;
    this.aim(min, max, !keepView ? "home" : moved ? "follow" : "still");
  }

  /** Points the camera at a box: from the usual side, or following it from where the person is looking now. */
  aim(min: Vector3, max: Vector3, how: "home" | "follow" | "still"): void {
    const { centre, radius } = middleOf(min, max);
    this.flight = undefined;
    if (how === "follow") {
      const away = this.camera.position.clone().sub(this.controls.target).multiplyScalar(radius / this.radius);
      this.controls.target.add(centre.clone().sub(this.centre));
      this.camera.position.copy(this.controls.target).add(away);
    }
    this.radius = radius;
    this.centre.copy(centre);
    this.limits();
    if (how === "home") {
      this.controls.target.copy(centre);
      this.camera.position.copy(centre).add(DIRECTIONS.home.clone().normalize().multiplyScalar(this.distance(radius)));
    }
    this.controls.update();

    this.sun.target.position.copy(centre);
    this.sun.position.copy(centre).add(new Vector3(0.7, -0.9, 1.9).normalize().multiplyScalar(radius * 4));
    Object.assign(this.sun.shadow.camera, { left: -radius * 1.6, right: radius * 1.6, top: radius * 1.6, bottom: -radius * 1.6, near: radius, far: radius * 8 });
    this.sun.shadow.camera.updateProjectionMatrix();
    this.ground.scale.setScalar(radius * 12);
    this.ground.position.set(centre.x, centre.y, min.z - radius * 0.004);
    this.drawGrid(centre, min.z - radius * 0.006, radius);
  }

  /**
   * How near and far the camera may be. A narrow window needs it further back, so the limits move along.
   * Without that, a panel that slides open would leave the camera inside the model.
   */
  private limits(): void {
    const { radius } = this, fit = Math.min(1, this.camera.aspect);
    this.controls.minDistance = radius * 0.6;
    this.controls.maxDistance = (radius * 12) / fit;
    this.camera.near = radius / 50;
    this.camera.far = (radius * 40) / fit;
    this.camera.updateProjectionMatrix();
  }

  /** Squares of 1 cm under the model, to give a feel for its size. */
  private drawGrid(centre: Vector3, z: number, radius: number): void {
    const squares = Math.min(80, Math.ceil(radius / 10) * 4);
    if (squares !== this.squares || !this.grid) {
      if (this.grid) { this.scene.remove(this.grid); this.grid.dispose(); }
      this.squares = squares;
      this.grid = new GridHelper(squares * 10, squares, "#48484a", "#333336");
      this.grid.rotation.x = Math.PI / 2;
      this.grid.visible = this.gridWanted;
      this.scene.add(this.grid);
    }
    this.grid.position.set(Math.round(centre.x / 10) * 10, Math.round(centre.y / 10) * 10, z);
  }

  /** How far back the camera must be to fit the model, also in a tall narrow window. */
  private distance(radius: number): number {
    const half = (this.camera.fov / 2) * (Math.PI / 180), narrow = Math.min(half, Math.atan(Math.tan(half) * this.camera.aspect));
    return (radius / Math.sin(narrow)) * 1.08;
  }

  private resize(): void {
    const { clientWidth: width, clientHeight: height } = this.renderer.domElement.parentElement!;
    if (!width || !height) return;
    const before = this.camera.aspect;
    if (this.flight) { this.stand(this.flight.to); this.flight = undefined; }
    this.renderer.setSize(width, height, false);
    this.size.value.set(width, height);
    this.camera.aspect = width / height;
    this.limits();
    // Step back or forward so the model keeps filling the window after it changes shape.
    const fit = (aspect: number) => Math.min(1, aspect);
    this.camera.position.sub(this.controls.target).multiplyScalar(fit(before) / fit(this.camera.aspect)).add(this.controls.target);
    this.controls.update();
    this.redraw();
  }

  redraw(): void {
    this.frame ||= requestAnimationFrame((now) => {
      this.frame = 0;
      // Coast by the clock, not by the frame, or a slow phone would keep turning for seconds.
      this.controls.dampingFactor = 1 - Math.exp((this.drawnAt - now) / 120);
      this.drawnAt = now;
      if (this.flight) this.soar(now);
      if (this.controls.update() || this.flight) this.redraw();
      this.renderer.render(this.scene, this.camera);
    });
  }
}

const middleOf = (min: Vector3, max: Vector3) => ({ centre: min.clone().add(max).multiplyScalar(0.5), radius: Math.max(1, max.distanceTo(min) / 2) });

/** Splits a mesh into its parts, each with smooth curves and crisp edges. `triangles` says which ones a part has. */
export function shapesOf(mesh: ModelMesh, parts: number): { solid: BufferGeometry; lines: BufferGeometry; triangles: number[] }[] {
  const { positions, normals, lines } = drawable(mesh, parts), triangles = lines.map((): number[] => []);
  mesh.owner.forEach((part, t) => triangles[part]!.push(t));
  return lines.map((edges, i) => {
    const mine = triangles[i]!;
    const pick = (all: Float32Array) => {
      const out = new Float32Array(mine.length * 9);
      mine.forEach((t, k) => out.set(all.subarray(t * 9, t * 9 + 9), k * 9));
      return new BufferAttribute(out, 3);
    };
    return {
      solid: new BufferGeometry().setAttribute("position", pick(positions)).setAttribute("normal", pick(normals)),
      lines: new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(edges), 3)), triangles: mine,
    };
  });
}

/** Draws the back of a part a few pixels bigger, so only a rim shows around it. */
const OUTLINE = {
  vertexShader: `uniform vec2 size;
    void main() {
      vec4 spot = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      vec2 out2 = (normalMatrix * normal).xy;
      spot.xy += out2 / max(length(out2), 0.0001) * 6.0 / size * spot.w;
      gl_Position = spot;
    }`,
  fragmentShader: `uniform vec3 color;
    void main() {
      gl_FragColor = vec4(color, 1.0);
      #include <colorspace_fragment>
    }`,
};

function clear(group: Group): void {
  group.traverse((thing) => {
    const { geometry, material } = thing as Partial<Mesh>;
    geometry?.dispose();
    const { map } = (material ?? {}) as { map?: CanvasTexture | null };
    if (map !== dot) map?.dispose();
    (material as Material | undefined)?.dispose();
  });
  group.clear();
}

function signPicture(text: string): { picture: CanvasTexture; shape: number } {
  const canvas = document.createElement("canvas"), pen = canvas.getContext("2d")!, font = "600 30px system-ui, sans-serif";
  pen.font = font;
  canvas.width = Math.ceil(pen.measureText(text).width) + 24;
  canvas.height = 48;
  pen.fillStyle = "#1c1c1e";
  pen.roundRect(0, 0, canvas.width, 48, 14);
  pen.fill();
  pen.font = font;
  pen.fillStyle = "#ffffff";
  pen.textAlign = "center";
  pen.textBaseline = "middle";
  pen.fillText(text, canvas.width / 2, 25);
  return { picture: new CanvasTexture(canvas), shape: canvas.width / 48 };
}

let dot: CanvasTexture | undefined;
function dotPicture(): CanvasTexture {
  if (dot) return dot;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  const pen = canvas.getContext("2d")!;
  pen.fillStyle = "#ffffff";
  pen.arc(16, 16, 15, 0, Math.PI * 2);
  pen.fill();
  return (dot = new CanvasTexture(canvas));
}
