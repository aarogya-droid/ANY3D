import type { Manifold, SimplePolygon } from "manifold-3d";

/** Faces pointing down more steeply than this (about 45 degrees) need something under them. */
export const STEEP = 0.73;
/** How wide one column is, in mm. */
export const CELL = 0.5;
/** How far plastic can stick out over nothing before its edge droops. */
const LEDGE = 2.5;
/** Plastic only holds up what's next to it when it starts at least this much lower. So slopes flatter than about 23 degrees don't hold themselves up. */
const LOWER = 1.05;
/** Smaller spots than this only droop a hair, in square mm. */
const SPECK = 8;
/** Pliers fit through openings about twice this wide, and reach this far past them. In mm. */
const TOOL = 4, ARM = 15;

/** Why a stretch needs a support: it's far from anything that holds it up, it's part of a wide underside, or it only makes a thin support wider. */
export const FAR = 1, WIDE = 2, BESIDE = 3;

/** One place that hangs in the air. */
export interface Hang {
  area: number;
  middle: number[];
  /** How far its worst spot is from anything that holds it up. Infinity when it starts in mid-air. */
  reach: number;
}
/** The columns of one such place: from the first to the last on x and y, and how high its undersides are. */
export interface Spot extends Hang { id: number; x: [number, number]; y: [number, number]; low: number; high: number }


/**
 * A piece the way it will be printed, seen as thousands of thin columns. Each column is a list of
 * free stretches from the print bed upwards. The last stretch in a column has no end.
 */
export class Columns {
  readonly x0: number;
  readonly y0: number;
  readonly nx: number;
  readonly ny: number;
  /** Stretches of column c are first[c] up to first[c + 1]. */
  readonly first: Int32Array;
  readonly low: Float32Array;
  readonly high: Float32Array;
  /** 1 when the stretch ends at an underside that's too flat to print without help. */
  private readonly flat: Uint8Array;
  /** 1 when something close by holds that underside up. */
  private readonly held: Uint8Array;
  /** Why a stretch needs a support, or 0. */
  readonly needs: Uint8Array;
  /** The number of the spot a stretch belongs to, or 0. */
  readonly spot: Int32Array;
  /** 1 when supports in a stretch can be taken out. */
  readonly open: Uint8Array;
  private readonly tall: number;

  constructor(solid: Manifold) {
    const { min, max } = solid.boundingBox();
    this.tall = max[2] + 5;
    // The odd offset keeps grid lines from running exactly along the edges of a shape.
    this.x0 = min[0] - 2.5 * CELL + 0.0137; this.y0 = min[1] - 2.5 * CELL + 0.0071;
    this.nx = Math.ceil((max[0] - min[0]) / CELL) + 7; this.ny = Math.ceil((max[1] - min[1]) / CELL) + 7;
    const mesh = solid.getMesh(), columns = this.nx * this.ny, starts = new Int32Array(columns + 1);
    this.scan(mesh, (column) => { starts[column + 1]!++; });
    for (let c = 0; c < columns; c++) starts[c + 1]! += starts[c]!;
    const total = starts[columns]!, height = new Float32Array(total), kind = new Int8Array(total), filled = starts.slice();
    // Sorted while filling: each column only crosses the surface a few times.
    this.scan(mesh, (column, z, k) => {
      let i = filled[column]!++;
      for (; i > starts[column]! && height[i - 1]! > z; i--) { height[i] = height[i - 1]!; kind[i] = kind[i - 1]!; }
      height[i] = z; kind[i] = k;
    });

    const most = total + columns;
    this.first = new Int32Array(columns + 1);
    this.low = new Float32Array(most); this.high = new Float32Array(most); this.flat = new Uint8Array(most);
    let count = 0;
    for (let c = 0; c < columns; c++) {
      this.first[c] = count;
      let depth = 0, low = 0;
      for (let i = starts[c]!; i < starts[c + 1]!; i++) {
        if (kind[i]! > 0) { depth = Math.max(0, depth - 1); if (!depth) low = height[i]!; continue; }
        if (!depth++ && height[i]! - low > 0.05) { this.low[count] = low; this.high[count] = height[i]!; this.flat[count++] = kind[i] === -2 ? 1 : 0; }
      }
      this.low[count] = low; this.high[count++] = Infinity;
    }
    this.first[columns] = count;
    this.held = new Uint8Array(count); this.needs = new Uint8Array(count); this.spot = new Int32Array(count); this.open = new Uint8Array(count);
  }

  /** Visits every place where a grid column goes through the surface: 1 is a top, -1 a slope below and -2 an underside. */
  private scan(mesh: { vertProperties: Float32Array; triVerts: Uint32Array; numProp: number }, visit: (column: number, z: number, kind: number) => void): void {
    const { vertProperties: v, triVerts, numProp } = mesh, { nx, x0, y0 } = this;
    for (let t = 0; t < triVerts.length; t += 3) {
      const a = triVerts[t]! * numProp, b = triVerts[t + 1]! * numProp, c = triVerts[t + 2]! * numProp;
      const ax = v[a]!, ay = v[a + 1]!, az = v[a + 2]!, ux = v[b]! - ax, uy = v[b + 1]! - ay, uz = v[b + 2]! - az, wx = v[c]! - ax, wy = v[c + 1]! - ay, wz = v[c + 2]! - az;
      const px = uy * wz - uz * wy, py = uz * wx - ux * wz, pz = ux * wy - uy * wx;
      if (Math.abs(pz) < 1e-9) continue;
      const kind = pz > 0 ? 1 : pz < -Math.sqrt(px * px + py * py + pz * pz) * STEEP ? -2 : -1;
      const lowest = Math.min(ay, v[b + 1]!, v[c + 1]!), highest = Math.max(ay, v[b + 1]!, v[c + 1]!);
      for (let row = Math.max(0, Math.ceil((lowest - y0) / CELL)); y0 + row * CELL < highest; row++) {
        const y = y0 + row * CELL;
        let from = Infinity, to = -Infinity;
        for (let e = 0; e < 3; e++) {
          const p = e === 0 ? a : e === 1 ? b : c, q = e === 0 ? b : e === 1 ? c : a;
          // Always from the lower end up, so two triangles that share an edge agree on where it is.
          const l = v[p + 1]! <= v[q + 1]! ? p : q, h = l === p ? q : p;
          if (v[l + 1]! > y || v[h + 1]! <= y) continue;
          const x = v[l]! + ((y - v[l + 1]!) / (v[h + 1]! - v[l + 1]!)) * (v[h]! - v[l]!);
          if (x < from) from = x;
          if (x > to) to = x;
        }
        for (let i = Math.max(0, Math.ceil((from - x0) / CELL)); x0 + i * CELL < to; i++) visit(row * nx + i, az - (px * (x0 + i * CELL - ax) + py * (y - ay)) / pz, kind);
      }
    }
  }

  /** Says if there's plastic at a height in a column. */
  private solidAt(column: number, z: number): boolean {
    const { first, low, high } = this;
    for (let i = first[column]!; i < first[column + 1]!; i++) if (z < high[i]!) return z <= low[i]!;
    return false;
  }

  /** True for the very tip of something that points down. */
  private isTip(column: number, z: number): boolean {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (this.solidAt(column + dy * this.nx + dx, z - 0.1)) return false;
    return true;
  }

  /**
   * Marks what would droop: it sticks out too far, crosses more than `bridge` mm of air, or starts in
   * mid-air. A thread of plastic can cross a gap when there's something to hold on to at both ends, so
   * every spot looks around for that.
   */
  markFar(bridge: number): void {
    const { first, low, high, flat, held, needs, nx, ny } = this, most = Math.round(bridge / CELL), near = Math.round(LEDGE / CELL);
    let undersides = 0;
    for (const one of flat) undersides += one;
    // Undersides as big as a plate are looked at in every second column, both ways, to stay quick.
    const every = undersides > 20_000 ? 2 : 1, distance = new Uint8Array(16);
    // The columns to pass in 16 directions. The opposite of a direction is 8 further on. Around the
    // piece are three empty columns, so a walk always ends before it leaves the grid.
    const ways = Array.from({ length: 16 }, (_, i) => Int32Array.from({ length: most + 1 }, (_, k) => Math.round(Math.sin((i * Math.PI) / 8) * k) * nx + Math.round(Math.cos((i * Math.PI) / 8) * k)));
    for (let y = 3; y < ny - 3; y += every) for (let x = 3; x < nx - 3; x += every) {
      const c = y * nx + x;
      for (let s = first[c]!; s < first[c + 1]! - 1; s++) {
        const z = high[s]!;
        if (z - low[s]! < LOWER || !(flat[s] || this.isTip(c, z))) continue;
        distance.fill(0);
        let safe = false;
        for (let way = 0; way < 16 && !safe; way++) {
          const steps = ways[way]!;
          for (let k = 1; k <= most; k++) {
            const next = c + steps[k]!;
            if (!this.solidAt(next, z + 0.05) && !this.solidAt(next, z + 0.6)) break;
            if (!this.solidAt(next, z - LOWER)) continue;
            distance[way] = k;
            const across = distance[(way + 8) % 16]!;
            safe = k <= near || (across > 0 && across + k <= most);
            break;
          }
        }
        if (safe) held[s] = 1; else needs[s] = FAR;
        if (every > 1) for (const next of [c + 1, c + nx, c + nx + 1]) for (let t = first[next]!; t < first[next + 1]! - 1; t++) {
          if (flat[t] && Math.abs(high[t]! - z) < 1) { if (safe) held[t] = 1; else needs[t] = FAR; }
        }
      }
    }
  }

  /** Marks the undersides inside an outline as part of a wide one. */
  markWide(area: SimplePolygon[], low: number, high: number): void {
    const { first, high: tops, flat, needs, nx, ny } = this;
    for (let row = 0; row < ny; row++) {
      const y = this.y0 + row * CELL, borders: number[] = [];
      for (const ring of area) for (let i = 0; i < ring.length; i++) {
        const p = ring[i]!, q = ring[(i + 1) % ring.length]!;
        if ((p[1] <= y) !== (q[1] <= y)) borders.push(p[0] + ((y - p[1]) / (q[1] - p[1])) * (q[0] - p[0]));
      }
      borders.sort((a, b) => a - b);
      for (let k = 0; k + 1 < borders.length; k += 2) {
        for (let i = Math.max(0, Math.ceil((borders[k]! - this.x0) / CELL)); i < nx && this.x0 + i * CELL < borders[k + 1]!; i++) {
          const c = row * nx + i;
          for (let s = first[c]!; s < first[c + 1]! - 1; s++) if (flat[s] && !needs[s] && tops[s]! > low && tops[s]! < high) needs[s] = WIDE;
        }
      }
    }
  }

  /** Visits the undersides right beside one, at about the same height. */
  private beside(column: number, stretch: number, visit: (column: number, stretch: number) => void): void {
    const { first, high, nx } = this, z = high[stretch]!;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const next = column + dy * nx + dx;
      for (let t = first[next]!; t < first[next + 1]! - 1; t++) if (Math.abs(high[t]! - z) <= 2) visit(next, t);
    }
  }

  /** Puts marked undersides that are next to each other together, and forgets the ones too small to matter. */
  spots(): Spot[] {
    const { first, high, flat, held, needs, spot, nx, ny } = this, found: Spot[] = [], walked = new Int32Array(spot.length);
    for (let start = 0; start < nx * ny; start++) for (let s = first[start]!; s < first[start + 1]! - 1; s++) {
      if (!needs[s] || spot[s]) continue;
      // Columns and stretches take turns in this list.
      const id = found.length + 1, members = [start, s];
      let edge: number[] = [], wide = false;
      spot[s] = id;
      for (let k = 0; k < members.length; k += 2) {
        const c = members[k]!, i = members[k + 1]!;
        let firm = held[i] === 1;
        wide ||= needs[i] === WIDE;
        this.beside(c, i, (next, t) => {
          if (!needs[t]) firm ||= held[t] === 1;
          else if (!spot[t]) { spot[t] = id; members.push(next, t); }
        });
        if (firm) { edge.push(c, i); walked[i] = id; }
      }
      // Walk inwards from the sides that are held up, to see how far away the last bit is.
      let reach = edge.length ? LEDGE : Infinity;
      while (edge.length) {
        const further: number[] = [];
        for (let k = 0; k < edge.length; k += 2) this.beside(edge[k]!, edge[k + 1]!, (next, t) => { if (spot[t] === id && walked[t] !== id) { walked[t] = id; further.push(next, t); } });
        if (further.length) reach += CELL;
        edge = further;
      }
      if (!wide && reach < 2 * LEDGE && (members.length / 2) * CELL * CELL < SPECK) {
        for (let k = 1; k < members.length; k += 2) { spot[members[k]!] = needs[members[k]!] = 0; held[members[k]!] = 1; }
        continue;
      }
      // Supports may come a little closer to the sides than strictly needed.
      for (let round = 0, from = 0; round < 2; round++) {
        const to = members.length;
        for (let k = from; k < to; k += 2) this.beside(members[k]!, members[k + 1]!, (next, t) => { if (flat[t] && !needs[t]) { needs[t] = FAR; spot[t] = id; members.push(next, t); } });
        from = to;
      }
      const one: Spot = { id, reach, area: (members.length / 2) * CELL * CELL, middle: [0, 0, 0], x: [Infinity, -Infinity], y: [Infinity, -Infinity], low: Infinity, high: -Infinity };
      for (let k = 0; k < members.length; k += 2) {
        const x = members[k]! % nx, y = (members[k]! - x) / nx, z = high[members[k + 1]!]!, share = 2 / members.length;
        one.middle[0]! += (this.x0 + x * CELL) * share; one.middle[1]! += (this.y0 + y * CELL) * share; one.middle[2]! += z * share;
        one.x = [Math.min(one.x[0], x), Math.max(one.x[1], x)]; one.y = [Math.min(one.y[0], y), Math.max(one.y[1], y)];
        one.low = Math.min(one.low, z); one.high = Math.max(one.high, z);
      }
      found.push(one);
    }
    return found;
  }

  /** The support for a tiny spot would be a thin pole that falls over, so it also gets the free columns around it. */
  widen(one: Spot, wide: number): void {
    const { first, low, high, needs, spot, nx, ny } = this, cells = Math.round(wide / CELL);
    const more = ([from, to]: [number, number], last: number): [number, number] => {
      const extra = Math.max(0, Math.ceil((cells - (to - from)) / 2));
      return [Math.max(2, from - extra), Math.min(last - 3, to + extra)];
    };
    one.x = more(one.x, nx); one.y = more(one.y, ny);
    for (let y = one.y[0]; y <= one.y[1]; y++) for (let x = one.x[0]; x <= one.x[1]; x++) {
      const c = y * nx + x;
      for (let s = first[c]!; s < first[c + 1]!; s++) if (!needs[s] && low[s]! < one.low - 2 && high[s]! >= one.low) { needs[s] = BESIDE; spot[s] = one.id; }
    }
  }

  /**
   * Marks every stretch where supports could be taken out again. Moves a pair of pliers around the
   * piece and into it, wherever there's room for them, and then reaches a little further. What's at
   * the print bed is open too, once the piece is taken off it.
   */
  explore(): void {
    const { nx, ny, first, low, high, open, tall } = this, wide = Math.round(TOOL / CELL), half = wide / 2;
    const ends = (s: number): [number, number] => [low[s]!, Math.min(high[s]!, tall)];
    /** The stretch in a column that shares the most with a range of heights. */
    const match = (column: number, from: number, to: number) => {
      let best = -1, most = 1;
      for (let s = first[column]!; s < first[column + 1]!; s++) {
        const shared = Math.min(high[s]!, to) - Math.max(low[s]!, from);
        if (shared > most) { most = shared; best = s; }
      }
      return best;
    };
    const border: [number, number][] = [];
    for (let i = -wide; i < wide; i += half) border.push([i, -wide], [wide, i], [-i, wide], [-wide, -i]);
    // How much of a stretch the pliers have been to. They move a mm at a time.
    const from = new Float32Array(open.length).fill(Infinity), to = new Float32Array(open.length).fill(-Infinity), queue: number[] = [];
    const visit = (x: number, y: number, near: number, far: number) => {
      const s = match(y * nx + x, near, far);
      if (s < 0) return;
      let [bottom, top] = ends(s);
      for (const [dx, dy] of border) {
        const px = x + dx, py = y + dy;
        if (px < 0 || py < 0 || px >= nx || py >= ny) continue;
        const beside = match(py * nx + px, near, far);
        if (beside < 0) return;
        bottom = Math.max(bottom, low[beside]!); top = Math.min(top, high[beside]!);
      }
      if (top - bottom <= 1 || (bottom > from[s]! - 1 && top < to[s]! + 1)) return;
      from[s] = Math.min(from[s]!, bottom); to[s] = Math.max(to[s]!, top);
      queue.push(x, y, bottom, top);
    };
    for (let x = 0; x < nx; x += 2) { visit(x, 0, 0, tall); visit(x, ny - 1 - ((ny - 1) % 2), 0, tall); }
    for (let y = 0; y < ny; y += 2) { visit(0, y, 0, tall); visit(nx - 1 - ((nx - 1) % 2), y, 0, tall); }
    // Openings in the bottom are free to enter as well.
    for (let y = 0; y < ny; y += 2) for (let x = 0; x < nx; x += 2) { const s = first[y * nx + x]!; if (low[s]! < 0.05) visit(x, y, 0, Math.min(high[s]!, tall)); }
    while (queue.length) {
      const top = queue.pop()!, bottom = queue.pop()!, y = queue.pop()!, x = queue.pop()!;
      if (x > 1) visit(x - 2, y, bottom, top);
      if (x < nx - 2) visit(x + 2, y, bottom, top);
      if (y > 1) visit(x, y - 2, bottom, top);
      if (y < ny - 2) visit(x, y + 2, bottom, top);
    }
    // From there, reach into narrower places, but not far up or down.
    let edge: number[] = [];
    const reach = (column: number, by: number, near: number, far: number, next: number[]) => {
      const [under, over] = ends(by);
      for (let s = first[column]!; s < first[column + 1]!; s++) {
        const [bottom, top] = ends(s);
        if (open[s] || Math.min(top, over) - Math.max(bottom, under) <= 1 || near - bottom > ARM || top - far > ARM) continue;
        open[s] = 1;
        next.push(column, s, near, far);
      }
    };
    for (let c = 0; c < nx * ny; c++) for (let s = first[c]!; s < first[c + 1]!; s++) if (to[s]! > from[s]!) reach(c, s, from[s]!, to[s]!, edge);
    for (let step = 0; step < wide + ARM / CELL && edge.length; step++) {
      const next: number[] = [];
      for (let k = 0; k < edge.length; k += 4) {
        const c = edge[k]!, s = edge[k + 1]!, near = edge[k + 2]!, far = edge[k + 3]!, x = c % nx;
        if (x > 0) reach(c - 1, s, near, far, next);
        if (x < nx - 1) reach(c + 1, s, near, far, next);
        if (c >= nx) reach(c - nx, s, near, far, next);
        if (c < nx * (ny - 1)) reach(c + nx, s, near, far, next);
      }
      edge = next;
    }
  }

  /** The part of a stretch that also stays clear of whatever is beside it. */
  clear(column: number, stretch: number): [number, number] | null {
    const { nx, first, low, high } = this, from = low[stretch]!, to = high[stretch]!;
    let bottom = from, top = to;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const c = column + dy * nx + dx, near = Math.abs(dx) < 2 && Math.abs(dy) < 2;
      let best = -1, most = 0;
      for (let i = first[c]!; i < first[c + 1]!; i++) {
        const shared = Math.min(high[i]!, to) - Math.max(low[i]!, from);
        if (shared > most) { most = shared; best = i; }
      }
      if (best < 0) return null;
      bottom = Math.max(bottom, low[best]!);
      // A slope comes down gently, so only its closest places matter. A step down needs more room.
      if (near || to - high[best]! > 1.2) top = Math.min(top, high[best]!);
    }
    return [bottom, top];
  }
}
