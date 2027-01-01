import { BackSide, Box3, Color, DoubleSide, Group, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Plane, Quaternion, ShaderMaterial, Vector3, type BufferGeometry } from "three";
import type { Mesh as ModelMesh } from "../engine/engine.ts";
import { fromBase64, unpackMesh } from "../engine/files.ts";
import type { Moment } from "../engine/live.ts";
import { ACCENT, shapesOf, type ModelScene } from "./scene.ts";
import type { Shown, WatchedPart } from "./shown.ts";

/** One mesh and where it goes. A thing can have several, such as a plate with a post added to it. */
type Look = { mesh: string; at: Matrix4 }[];
interface Shape { solid: BufferGeometry; lines: BufferGeometry; box: Box3 }
/** Something that takes a while. `show` goes from 0 to 1, and always gets the 1. */
export interface Act { ms: number; show: (t: number) => void }

const WHITE = new Color("#ffffff"), RED = new Color("#ff453a"), UP = new Vector3(0, 0, 1), RIGHT = new Vector3(1, 0, 0);
/** How thick the server draws flat outlines, in mm. */
const PAPER = 0.8;
/** How long each kind of moment takes when there's no hurry. */
export const TAKES: Record<Moment["how"], number> = { new: 750, add: 800, cut: 950, move: 650, pull: 750, stand: 800, shape: 550, size: 900, done: 400 };
const soft = (t: number) => t * t * (3 - 2 * t);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** The newest layers glow, like plastic that just left the nozzle, and cool down further below. */
const GLOW = {
  vertexShader: `uniform vec3 up;
    varying float high;
    void main() {
      vec4 spot = modelMatrix * vec4(position, 1.0);
      high = dot(spot.xyz, up);
      gl_Position = projectionMatrix * viewMatrix * spot;
    }`,
  fragmentShader: `uniform float front;
    uniform float thick;
    varying float high;
    void main() {
      float heat = 1.0 - (front - high) / thick;
      if (high > front || heat < 0.0) discard;
      gl_FragColor = vec4(mix(vec3(1.0, 0.31, 0.0), vec3(1.0, 0.72, 0.4), heat * heat), heat);
      #include <colorspace_fragment>
    }`,
};

/** A shape on the bench. It can grow layer by layer, light up, turn see-through and move. */
class Body {
  readonly group = new Group();
  readonly box = new Box3();
  /** Everywhere it will be during this step, so the camera is there in time. */
  readonly reach = new Box3();
  /** 1 lights up because something just changed, and it fades by itself. */
  heat = 0;
  /** 1 is see-through. It glides there. */
  faint = 0;
  wanted = 0;
  private readonly shapes: Map<string, Shape>;
  private readonly color: Color;
  private readonly solid = new MeshStandardMaterial({ roughness: 0.62, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, clipShadows: true });
  /** Looking into a half-grown shape shows its far side in one colour, so it looks filled. */
  private readonly inside = new MeshBasicMaterial({ color: "#b8741a", side: BackSide, toneMapped: false });
  private readonly glow = new ShaderMaterial({ transparent: true, depthWrite: false, side: DoubleSide, uniforms: { up: { value: new Vector3() }, front: { value: 0 }, thick: { value: 1 } }, ...GLOW });
  private readonly lines = new LineBasicMaterial({ color: "#1c1b19", transparent: true });
  private readonly below = new Plane();
  private cut = "";

  constructor(shapes: Map<string, Shape>, color: Color) {
    this.shapes = shapes;
    this.color = color;
    this.group.matrixAutoUpdate = false;
    this.paint();
  }

  set(look: Look): this {
    this.group.clear();
    this.box.makeEmpty();
    for (const { mesh, at } of look) {
      const shape = this.shapes.get(mesh);
      if (!shape) continue;
      const solid = new Mesh(shape.solid, this.solid);
      solid.castShadow = solid.receiveShadow = true;
      for (const thing of [solid, new Mesh(shape.solid, this.inside), new Mesh(shape.solid, this.glow), new LineSegments(shape.lines, this.lines)]) {
        thing.matrixAutoUpdate = false;
        thing.matrix.copy(at);
        this.group.add(thing);
      }
      this.box.union(shape.box.clone().applyMatrix4(at));
    }
    this.reach.copy(this.box);
    this.layer(null);
    return this.place(null);
  }

  /** Moves all of it. Null puts it where it belongs. */
  place(matrix: Matrix4 | null): this {
    if (matrix) this.group.matrix.copy(matrix); else this.group.matrix.identity();
    this.group.matrixWorldNeedsUpdate = true;
    return this;
  }

  /** Shows only the layers up to a height, with the newest ones glowing. `rest` shows what's still to come instead. */
  layer(up: Vector3 | null, height = 0, thick = 1, rest = false): void {
    if (up) {
      this.below.normal.copy(up).multiplyScalar(rest ? 1 : -1);
      this.below.constant = rest ? -height : height;
      this.glow.uniforms.up!.value.copy(up);
      this.glow.uniforms.front!.value = height;
      this.glow.uniforms.thick!.value = thick;
    }
    this.inside.visible = this.glow.visible = !!up && !rest;
    const cut = up ? (rest ? "rest" : "grown") : "";
    if (cut === this.cut) return;
    this.cut = cut;
    for (const material of [this.solid, this.inside, this.lines]) {
      material.clippingPlanes = up ? [this.below] : null;
      material.needsUpdate = true;
    }
  }

  /** Grows from the bottom up, like a print. Flat outlines are drawn from left to right. The glow leaves at the top. */
  grow(t: number): void {
    const { min, max } = this.box, flat = max.z - min.z < PAPER * 1.5, axis = flat ? "x" : "z", size = max[axis] - min[axis], thick = Math.max(2, size * 0.3);
    this.layer(t < 1 ? (flat ? RIGHT : UP) : null, min[axis] + (size + thick) * t, thick);
  }

  tick(ms: number): void {
    this.heat *= Math.exp(-ms / 320);
    if (this.heat < 0.004) this.heat = 0;
    this.faint += (this.wanted - this.faint) * (1 - Math.exp(-ms / 160));
    if (Math.abs(this.wanted - this.faint) < 0.004) this.faint = this.wanted;
    this.paint();
  }

  private paint(): void {
    const { solid, lines, heat, faint } = this, clear = faint > 0;
    solid.color.copy(this.color).lerp(WHITE, heat * 0.4);
    solid.emissive.copy(this.color).multiplyScalar(heat * 0.35);
    solid.opacity = 1 - faint * 0.82;
    solid.depthWrite = faint < 0.5;
    if (solid.transparent !== clear) { solid.transparent = clear; solid.needsUpdate = true; }
    lines.opacity = 0.45 - faint * 0.27;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const material of [this.solid, this.inside, this.glow, this.lines]) material.dispose();
  }
}

/**
 * The workbench: shapes appear, change and come together here while Claude is still writing them.
 * It only knows shapes. live.ts decides what is shown when, and has the words.
 */
export class Bench {
  private readonly scene: ModelScene;
  private readonly calm: boolean;
  private readonly group = new Group();
  private readonly shapes = new Map<string, Shape>();
  private readonly looks = new Map<string, Look>();
  /** What's being worked on, by part and by the name it has in the code. */
  private readonly things = new Map<string, { id: string; body: Body }>();
  /** Finished parts. For a change, also how parts looked before. */
  private readonly parts = new Map<string, Body>();
  private readonly bodies: Body[] = [];
  private readonly view = new Box3(new Vector3(-45, -45, 0), new Vector3(45, 45, 45));
  private swayed = 0;
  private time = 0;

  /** `calm` is for people who don't want things to move. */
  constructor(scene: ModelScene, calm: boolean) {
    this.scene = scene;
    this.calm = calm;
    scene.stage(this.group);
    scene.aim(this.view.min, this.view.max, "home");
  }

  /** Shapes the server doesn't have to send again. */
  get have(): string[] { return [...this.looks.keys()].slice(-400); }

  /** Puts a finished model on the bench, for when Claude is going to change it. */
  before(mesh: ModelMesh, parts: { name: string; color: string }[]): void {
    shapesOf(mesh, parts.length).forEach((shape, i) => {
      const { name, color } = parts[i]!;
      this.parts.set(name, this.body(color).set(this.keep(`before ${name}`, shape)));
    });
    this.view.copy(this.around());
    this.scene.aim(this.view.min, this.view.max, "home");
  }

  /** Takes in what the server sent, so later moments can build on it. */
  learn({ moments, meshes }: WatchedPart): void {
    for (const [id, packed] of Object.entries(meshes)) this.looks.set(id, this.keep(id, shapesOf(unpackMesh(fromBase64(packed)), 1)[0]!));
    for (const { now, from, with: other, how, matrix } of moments) {
      const old = from && this.looks.get(from), more = other && this.looks.get(other);
      if (!old || this.looks.has(now)) continue;
      if (how === "move" && matrix) { const way = new Matrix4().fromArray(matrix); this.looks.set(now, old.map(({ mesh, at }) => ({ mesh, at: way.clone().multiply(at) }))); }
      if (how === "add" && more) this.looks.set(now, [...old, ...more]);
    }
  }

  /** Starts showing one moment. */
  begin(part: string, color: string, moment: Moment): Act {
    const { key, how, same } = moment, look = (id: string | undefined) => (id ? this.looks.get(id) : undefined);
    const now = look(moment.now), from = look(moment.from) ?? now, other = look(moment.with), name = nameOf(part, key);
    // A shape that couldn't be sent is only told in words.
    if (!now || !from) return { ms: same ? 0 : 250, show: () => {} };
    // Claude sends a part's whole code again for a small change. Nothing moves until something is really different.
    if (same && how !== "done") return { ms: 0, show: () => {} };
    const lying = moment.uses.some((used) => this.things.get(nameOf(part, used))?.id === moment.with);
    for (const used of moment.uses) this.drop(nameOf(part, used));

    if (how === "done") {
      for (const thing of [...this.things.keys()]) if (thing.startsWith(nameOf(part, ""))) this.drop(thing);
      this.parts.get(part)?.dispose();
      const body = this.body(color).set(now);
      this.parts.set(part, body);
      body.heat = same ? 0 : 0.7;
      return { ms: same ? 0 : TAKES.done, show: () => {} };
    }

    // A part that only gets a new size stretches or slides from how it was to how it is now.
    if (how === "size") {
      const old = this.parts.get(part), body = this.body(color).set(now), is = body.box.clone(), was = old?.box.clone() ?? is;
      old?.dispose();
      this.parts.set(part, body);
      body.reach.union(was);
      return { ms: this.calm ? 350 : TAKES.size, show: (t) => {
        body.heat = Math.max(body.heat, 0.55);
        body.place(t < 1 && !this.calm ? fitted(is, was, 1 - soft(t)) : null);
      } };
    }

    const body = this.things.get(name)?.body ?? this.body(color);
    this.things.set(name, { id: moment.now, body });
    if (this.calm) {
      body.set(now).heat = 1;
      return { ms: 350, show: () => {} };
    }
    const ms = TAKES[how];
    switch (how) {
      case "new": case "pull": {
        body.set(now);
        const start = how === "pull" ? PAPER / Math.max(PAPER, body.box.max.z - body.box.min.z) : 0;
        return { ms, show: (t) => body.grow(mix(start, 1, soft(t))) };
      }
      case "stand": {
        body.set(now);
        const { min, max } = body.box, thin = Math.min(1, PAPER / (max.y - min.y));
        return { ms, show: (t) => {
          const up = soft(t);
          body.heat = 0.6;
          body.place(t < 1 ? new Matrix4().makeRotationX(((up - 1) * Math.PI) / 2).multiply(new Matrix4().makeScale(1, mix(thin, 1, up), 1)) : null);
        } };
      }
      case "move": {
        body.set(now);
        const there = body.box.clone();
        body.set(from).reach.union(there);
        const to = new Vector3(), way = new Quaternion(), none = new Quaternion(), full = new Vector3(1, 1, 1);
        new Matrix4().fromArray(moment.matrix ?? new Matrix4().toArray()).decompose(to, way, new Vector3());
        return { ms, show: (t) => {
          if (t >= 1) { body.set(now); return; }
          body.heat = Math.max(body.heat, 0.55);
          body.place(new Matrix4().compose(to.clone().multiplyScalar(soft(t)), none.clone().slerp(way, soft(t)), full));
        } };
      }
      case "add": {
        body.set(from);
        const more = other && this.body(color).set(other);
        return { ms: lying ? ms * 0.6 : ms, show: (t) => {
          if (more) { if (lying) more.heat = 1 - t; else more.grow(soft(Math.min(1, t * 1.15))); more.tick(0); }
          if (t < 1) return;
          more?.dispose();
          body.set(now).heat = 0.5;
        } };
      }
      case "cut": {
        body.set(from);
        const red = new MeshBasicMaterial({ color: RED, transparent: true, opacity: 0, depthTest: false, depthWrite: false, toneMapped: false }), ghost = new Group();
        for (const { mesh, at } of other ?? []) {
          const shape = this.shapes.get(mesh);
          if (!shape) continue;
          const made = new Mesh(shape.solid, red);
          made.matrixAutoUpdate = false;
          made.matrix.copy(at);
          made.renderOrder = 2;
          ghost.add(made);
        }
        this.group.add(ghost);
        let gone = false;
        return { ms, show: (t) => {
          red.opacity = 0.5 * (t < 0.35 ? t / 0.35 : t < 0.55 ? 1 : (1 - t) / 0.45);
          if (t >= 0.55 && !gone) { gone = true; body.set(now); }
          if (t >= 1) { ghost.removeFromParent(); red.dispose(); }
        } };
      }
      case "shape": {
        body.set(now);
        return { ms, show: (t) => { body.heat = 1 - t * 0.5; } };
      }
    }
  }

  /** Takes a finished part away. */
  remove(part: string): Act {
    const body = this.parts.get(part);
    if (!body) return { ms: 0, show: () => {} };
    return { ms: 500, show: (t) => { body.wanted = 1; if (t >= 1) { body.dispose(); this.parts.delete(part); } } };
  }

  /** The critic prints the finished model in its head: layer by layer, each piece the way up it's printed. */
  inspect(mesh: ModelMesh, { parts, pieces }: Shown, supports?: ModelMesh): Act {
    for (const name of [...this.things.keys()]) this.drop(name);
    for (const body of this.parts.values()) body.dispose();
    this.parts.clear();
    const shapes = shapesOf(mesh, parts.length), runs: { up: Vector3; low: number; high: number; printed: Body[]; rest: Body[] }[] = [];
    for (const piece of pieces) {
      const run = { up: new Vector3(...piece.up), low: Infinity, high: -Infinity, printed: [] as Body[], rest: [] as Body[] };
      parts.forEach(({ name, color }, i) => {
        if (!piece.parts.includes(name)) return;
        const spots = shapes[i]!.solid.getAttribute("position"), look = this.keep(`final ${name}`, shapes[i]!), spot = new Vector3();
        for (let k = 0; k < spots.count; k++) { const at = spot.fromBufferAttribute(spots, k).dot(run.up); run.low = Math.min(run.low, at); run.high = Math.max(run.high, at); }
        const printed = this.body(color).set(look), rest = this.body(color).set(look);
        rest.faint = rest.wanted = 0.9;
        this.parts.set(name, printed);
        run.printed.push(printed);
        run.rest.push(rest);
      });
      if (run.printed.length) runs.push(run);
    }
    const held = supports && runs[Math.max(0, pieces.findIndex((piece) => piece.extra > 0))], extra = held && this.body(ACCENT).set(this.keep("supports", shapesOf(supports, 1)[0]!));
    if (extra) this.parts.set("\nsupports", extra);
    return { ms: this.calm ? 1200 : 2800, show: (t) => {
      for (const { up, low, high, printed, rest } of runs) {
        const height = mix(low, high, t), whole = t >= 1 || this.calm;
        for (const body of printed) body.layer(whole ? null : up, height, Math.max(1, (high - low) * 0.05));
        for (const body of rest) { if (whole) body.dispose(); else body.layer(up, height, 0, true); body.tick(0); }
      }
      if (extra) { extra.layer(t >= 1 || this.calm ? null : held.up, mix(held.low, held.high, t), 1); extra.faint = extra.wanted = 0.35; }
    } };
  }

  /** Lets everything cool down, fade and follow. `ms` is how long ago this last ran, and `lively` keeps the picture swaying a little. */
  tick(ms: number, lively: boolean): void {
    const busy = new Set([...this.things.keys()].map((name) => name.split("\n")[0]!));
    for (const [name, body] of this.parts) {
      // Finished parts turn see-through while something is being made inside them.
      if (busy.size) body.wanted = busy.has(name) || [...this.things.values()].some((thing) => thing.body.box.intersectsBox(body.box)) ? 1 : 0;
      else if (name !== "\nsupports" && body.wanted === 1) body.wanted = 0;
      body.tick(ms);
    }
    for (const { body } of this.things.values()) body.tick(ms);

    const goal = this.around(), share = this.calm ? 1 : 1 - Math.exp(-ms / 320);
    if (!goal.isEmpty()) {
      this.view.min.lerp(goal.min, share);
      this.view.max.lerp(goal.max, share);
      this.scene.aim(this.view.min, this.view.max, "follow");
    }
    // A slow sway shows the depth of things. It stops for good once someone turns the picture themselves.
    if (!this.calm && !this.scene.touched) {
      this.time += ms;
      const sway = lively ? Math.sin(this.time / 2600) * 0.17 : this.swayed * Math.exp(-ms / 500);
      this.scene.turn(sway - this.swayed);
      this.swayed = sway;
    }
    this.scene.redraw();
  }

  dispose(): void {
    this.scene.stage(null);
    for (const body of this.bodies) body.dispose();
    for (const { solid, lines } of this.shapes.values()) { solid.dispose(); lines.dispose(); }
  }

  private keep(id: string, { solid, lines }: { solid: BufferGeometry; lines: BufferGeometry }): Look {
    solid.computeBoundingBox();
    this.shapes.set(id, { solid, lines, box: solid.boundingBox!.clone() });
    return [{ mesh: id, at: new Matrix4() }];
  }
  private body(color: string): Body {
    const made = new Body(this.shapes, new Color(color));
    this.group.add(made.group);
    this.bodies.push(made);
    return made;
  }
  private drop(name: string): void {
    this.things.get(name)?.body.dispose();
    this.things.delete(name);
  }
  private around(): Box3 {
    const all = new Box3();
    for (const body of this.parts.values()) all.union(body.reach);
    for (const { body } of this.things.values()) all.union(body.reach);
    return all;
  }
}

/** Squeezes something from its own box towards another one. 0 leaves it as it is, and 1 fills the other box. */
function fitted(own: Box3, other: Box3, t: number): Matrix4 {
  const min = own.min.clone().lerp(other.min, t), size = own.getSize(new Vector3()), scale = other.getSize(new Vector3()).divide(size.clone().max(new Vector3(0.01, 0.01, 0.01)));
  return new Matrix4().makeTranslation(min).multiply(new Matrix4().makeScale(mix(1, scale.x, t), mix(1, scale.y, t), mix(1, scale.z, t))).multiply(new Matrix4().makeTranslation(own.min.clone().negate()));
}

const nameOf = (part: string, key: string) => `${part}\n${key}`;
