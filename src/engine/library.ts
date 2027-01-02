/**
 * The shape library Claude writes against.
 *
 * PRELUDE runs inside the locked box (QuickJS). It never touches geometry: every call only
 * records what was asked for as a plain tree of nodes. build.ts turns that tree into solids.
 */

export interface ShapeNode {
  k: string;
  of?: ShapeNode[];
  [arg: string]: unknown;
}

export const PRELUDE = String.raw`
"use strict";
(() => {
  const fail = (m) => { throw new Error(m); };
  const num = (v, what) => (typeof v === "number" && Number.isFinite(v)) ? v : fail(what + " must be a number, got " + JSON.stringify(v));
  const size = (v, what) => num(v, what) > 0 ? v : fail(what + " must be more than 0, got " + v);
  const opts = (o, allowed, what) => {
    if (o === undefined) return {};
    if (o === null || typeof o !== "object" || Array.isArray(o)) fail(what + " options must be an object like { edge: 2 }");
    for (const key of Object.keys(o)) {
      if (!allowed.includes(key)) fail(what + " has no option '" + key + "'. It takes: " + allowed.join(", "));
      if (!["flat", "closed", "align"].includes(key) && o[key] !== undefined) num(o[key], what + " " + key);
    }
    return o;
  };
  const points = (list, dims, what) => {
    if (!Array.isArray(list) || list.length < 2) fail(what + " needs a list of at least 2 points");
    return list.map((q, i) => {
      if (!Array.isArray(q) || q.length !== dims) fail(what + " point " + (i + 1) + " must have " + dims + " numbers");
      return q.map((v) => num(v, what + " point " + (i + 1)));
    });
  };

  const depths = new WeakMap();
  const deepest = (nodes) => nodes.reduce((most, n) => Math.max(most, depths.get(n)), 0);
  const measured = (n, depth = 1 + deepest(n.of ?? [])) => {
    if (depth > 300) fail("shapes are nested more than 300 deep. Pass many shapes to one .add(...) or .cut(...) instead");
    depths.set(n, depth);
    return n;
  };
  // Adds and cuts in a row become one step, so a loop of hundreds stays flat and quick.
  const chain = (k, first, rest) => first.k === k
    ? measured({ k, of: first.of.concat(rest) }, Math.max(depths.get(first), 1 + deepest(rest)))
    : measured({ k, of: [first, ...rest] });
  class Flat {
    constructor(n) { this.n = depths.has(n) ? n : measured(n); Object.freeze(this); }
    add(...o) { return new Flat(chain("add2", this.n, o.map(flat))); }
    cut(...o) { return new Flat(chain("cut2", this.n, o.map(flat))); }
    overlap(...o) { return new Flat(chain("and2", this.n, o.map(flat))); }
    move(x, y = 0) { return new Flat({ k: "move2", x: num(x, "move x"), y: num(y, "move y"), of: [this.n] }); }
    turn(deg) { return new Flat({ k: "turn2", deg: num(deg, "turn"), of: [this.n] }); }
    flip(axis) { return new Flat({ k: "flip2", axis: axisOf(axis, "xy"), of: [this.n] }); }
    grow(d) { return new Flat({ k: "grow", d: num(d, "grow"), of: [this.n] }); }
    round(r) { return new Flat({ k: "round", r: size(r, "round"), of: [this.n] }); }
    fillet(r) { return new Flat({ k: "fillet", r: size(r, "fillet"), of: [this.n] }); }
    extrude(h, o) {
      o = opts(o, ["edge", "top", "bottom", "twist", "taper"], "extrude");
      return new Solid({ k: "extrude", h: size(h, "extrude height"), top: o.top ?? o.edge ?? 0, bottom: o.bottom ?? (o.edge ? Math.min(o.edge, 1) : 0),
        twist: o.twist ?? 0, taper: o.taper ?? 1, of: [this.n] });
    }
    stand(t, o) {
      o = opts(o, ["edge"], "stand");
      return new Solid({ k: "stand", t: size(t, "stand thickness"), edge: o.edge ?? 0, of: [this.n] });
    }
    spin(deg = 360) { return new Solid({ k: "spin", deg: size(deg, "spin"), of: [this.n] }); }
  }

  class Solid {
    constructor(n) { this.n = depths.has(n) ? n : measured(n); Object.freeze(this); }
    add(...o) { return new Solid(chain("add", this.n, o.map(solid))); }
    cut(...o) { return new Solid(chain("cut", this.n, o.map(solid))); }
    overlap(...o) { return new Solid(chain("and", this.n, o.map(solid))); }
    move(x, y = 0, z = 0) { return new Solid({ k: "move", x: num(x, "move x"), y: num(y, "move y"), z: num(z, "move z"), of: [this.n] }); }
    turn(o) {
      if (typeof o === "number") fail("turn needs an axis, like turn({ x: 90 })");
      o = opts(o, ["x", "y", "z"], "turn");
      return new Solid({ k: "turn", x: o.x ?? 0, y: o.y ?? 0, z: o.z ?? 0, of: [this.n] });
    }
    flip(axis) { return new Solid({ k: "flip", axis: axisOf(axis, "xyz"), of: [this.n] }); }
    scale(x, y, z) { return new Solid({ k: "scale", x: size(x, "scale"), y: size(y ?? x, "scale"), z: size(z ?? x, "scale"), of: [this.n] }); }
  }

  const axisOf = (a, allowed) => typeof a === "string" && a.length === 1 && allowed.includes(a) ? a : fail("flip needs one of: " + allowed.split("").join(", "));
  const flat = (s) => s instanceof Flat ? s.n : fail(s instanceof Solid ? "expected a 2D shape here, got a 3D one" : "expected a 2D shape here");
  const solid = (s) => s instanceof Solid ? s.n : fail(s instanceof Flat ? "expected a 3D shape here, got a 2D one: call .extrude(), .stand() or .spin() first" : "expected a 3D shape here");

  const lib = {
    rect(w, h, o) { o = opts(o, ["round"], "rect"); return new Flat({ k: "rect", w: size(w, "rect width"), h: size(h, "rect height"), r: o.round ?? 0 }); },
    circle(d) { return new Flat({ k: "circle", d: size(d, "circle diameter") }); },
    poly(pts) { const l = points(pts, 2, "poly"); if (l.length < 3) fail("poly needs at least 3 points"); return new Flat({ k: "poly", pts: l }); },
    stroke(pts, t, o) {
      o = opts(o, ["round", "flat", "closed"], "stroke");
      return new Flat({ k: "stroke", pts: points(pts, 2, "stroke"), t: size(t, "stroke thickness"), r: o.round ?? 0, flat: !!o.flat, closed: !!o.closed });
    },
    text(s, h, o) {
      o = opts(o, ["align"], "text");
      if (typeof s !== "string" || !s.trim()) fail("text needs some letters");
      return new Flat({ k: "text", s, h: size(h, "text height"), align: o.align ?? "center" });
    },
    arc(cx, cy, r, from, to) {
      const n = Math.max(2, Math.ceil(Math.abs(num(to, "arc end") - num(from, "arc start")) / 6)), out = [];
      for (let i = 0; i <= n; i++) { const a = (from + (to - from) * i / n) * Math.PI / 180; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
      return out;
    },
    box(x, y, z, o) {
      o = opts(o, ["round", "edge", "top", "bottom"], "box");
      return lib.rect(x, y, { round: o.round ?? o.edge ?? 0 }).extrude(z, { edge: o.edge ?? 0, ...(o.top !== undefined && { top: o.top }), ...(o.bottom !== undefined && { bottom: o.bottom }) });
    },
    cylinder(d, h, o) {
      o = opts(o, ["d2", "edge", "top", "bottom"], "cylinder");
      return lib.circle(d).extrude(h, { edge: o.edge ?? 0, taper: o.d2 === undefined ? 1 : num(o.d2, "cylinder d2") / d, ...(o.top !== undefined && { top: o.top }), ...(o.bottom !== undefined && { bottom: o.bottom }) });
    },
    ball(d) { return new Solid({ k: "ball", d: size(d, "ball diameter") }); },
    rod(pts, d, o) { o = opts(o, ["round"], "rod"); return new Solid({ k: "rod", pts: points(pts, 3, "rod"), d: size(d, "rod diameter"), r: o.round ?? 0 }); },
    opened(id) { return typeof id === "string" && /^[a-z0-9]{1,20}$/.test(id) ? new Solid({ k: "opened", id }) : fail("opened needs the ID of a file the person opened"); },
    hull(...s) { if (!s.length) fail("hull needs shapes"); return new Solid({ k: "hull", of: s.map(solid) }); },
    screwHole(d, depth, o) {
      o = opts(o, ["head"], "screwHole");
      const head = o.head ?? d * 2;
      return lib.cylinder(d, depth + 0.5).move(0, 0, -depth)
        .add(lib.cylinder(d, (head - d) / 2, { d2: head }).move(0, 0, -(head - d) / 2), lib.cylinder(head, 0.5));
    },
  };
  for (const [name, fn] of Object.entries(lib)) Object.defineProperty(globalThis, name, { value: fn, writable: false, configurable: false });
  Object.defineProperty(globalThis, "__node", { value: solid });
  // For watching a part while it's being written: the shapes that have a name so far, or what the code returned.
  class Named { constructor(all) { this.all = all; } }
  const nodes = (s) => (Array.isArray(s) ? s : [s]).filter((one) => one instanceof Flat || one instanceof Solid).map((one) => one.n);
  Object.defineProperty(globalThis, "__Named", { value: Named });
  Object.defineProperty(globalThis, "__soFar", { value: (r) => r instanceof Named ? { named: Object.fromEntries(Object.entries(r.all).map(([name, s]) => [name, nodes(s)])) } : { value: nodes(r) } });
  Math.random = () => fail("Math.random isn't available: the same code must always give the same shape");
  for (const gone of ["Date", "eval", "Function", "Promise", "SharedArrayBuffer", "Atomics"]) delete globalThis[gone];
})();
`;

/** What Claude is told about the library. Part of the make_model tool description. */
export const LIBRARY_GUIDE = `Each part's code is the body of a JavaScript function that returns one 3D shape. Sizes are in mm, angles in degrees, z is up. Shapes start centred on x and y, sitting on z = 0. Sliders are read as p.name.

2D shapes: rect(w, h, {round}), circle(d), poly([[x,y],...]), stroke([[x,y],...], thickness, {round, flat, closed}) draws a thick line with round ends (round is how wide its bends are in mm, flat: true makes the ends square, closed: true joins them), text("Abc", letterHeight, {align}), arc(cx, cy, r, fromDeg, toDeg) gives points for poly or stroke.
2D edits: .round(r) rounds outer corners, .fillet(r) fills inner corners, .grow(mm), .move(x,y), .turn(deg), .flip("x"), .add(...), .cut(...), .overlap(...)
2D to 3D: .extrude(height, {edge, taper, twist}) goes up. .stand(thickness, {edge}) stands a side view upright: its x stays x, its y becomes z, centred on y. .spin(deg) turns a half outline (x = radius, y = height) around z.
3D shapes: box(x, y, z, {round, edge}), cylinder(d, h, {d2, edge}), ball(d) centred on 0, rod([[x,y,z],...], d, {round}), hull(...), screwHole(d, depth, {head}) is a cutter going down from z = 0.
3D edits: .move(x,y,z), .turn({x,y,z}), .flip("x"), .scale(s), .add(...), .cut(...), .overlap(...)
Limits: 4000 shapes in the whole model, counting every shape, move, add and cut, and 150,000 triangles in each finished piece. In a detailed model, budget for this before writing: give cut() and add() many shapes at once, use box() for tiny details, and keep balls, rods and rounded edges for the places people will see.
"round" is the corner radius seen from above. "edge" softens the top and bottom edges.

For parts that look good and print well:
- Draw hooks, stands and brackets as one side view with stroke or poly, add .fillet() to inner corners, then .stand(). That is stronger than joining boxes.
- Give every visible part an edge of 1 to 3.
- Walls 2.4 or more, 4 or more where it carries weight. Pins and posts 4 thick for the first 25 of height, and 2 more for every 25 after that. Holes 2 or more. Text 6 high or more.
- Draw something made of several pieces put together, with every piece where it belongs, such as a lid on its box. We turn each piece to its best side and lay them out for printing ourselves, and the critic can only check the fit when it sees them together. Where one goes into another, leave a gap of 0.4 on every side.
- Parts of one piece must overlap by at least 1, not just touch.
- Rest a broad flat face on z = 0 with nothing below it. Rods, balls and strokes stick out by half their thickness, so raise them.
- Nothing may stick out behind a face that goes against a wall or desk. The round end of a stroke does, unless it starts half its thickness inside that face.
- It's printed in layers from the bottom up, and nothing can start in mid-air. Under anything that sticks out, put a 45 degree slope, a cone or a brace. Fine without: ledges up to 2.5, flat ceilings up to 10 between two walls, pointed arches.
- Prints snap most easily between layers, so tall thin things are weak and things that print lying down are strong.
- The front faces -y. A side view points to the right after .stand(), so add .turn({ z: -90 }) to point it to the front.
- Keep hooks and brackets one even width. Then they can print lying on their side, which makes them strongest.`;
