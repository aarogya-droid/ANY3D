// Turns the Fredoka font (SIL Open Font License) into plain outlines the engine can extrude.
// Run with: npm run font. The result is checked in, so this only runs when the font changes.
import { readFileSync, writeFileSync } from "node:fs";
import opentype from "opentype.js";
import wawoff2 from "wawoff2";

const CURVE_STEPS = 5;
const source = "node_modules/@fontsource/fredoka/files/fredoka-latin-600-normal.woff2";
const ttf = await wawoff2.decompress(readFileSync(source));
const font = opentype.parse(ttf.buffer.slice(ttf.byteOffset, ttf.byteOffset + ttf.byteLength));
const capHeight = font.tables.os2.sCapHeight;

const glyphs = {};
for (let code = 32; code < 256; code++) {
  if (code > 126 && code < 161) continue;
  const char = String.fromCharCode(code);
  const glyph = font.charToGlyph(char);
  if (!glyph || glyph.index === 0) continue;
  const contours = [];
  let points = [], x = 0, y = 0;
  const add = (px, py) => {
    const q = [Math.round(px), Math.round(-py)];
    const last = points.at(-1);
    if (!last || last[0] !== q[0] || last[1] !== q[1]) points.push(q);
  };
  // This font reader doesn't always say when an outline ends, so the next one's start closes it.
  const close = () => {
    const [first, last] = [points[0], points.at(-1)];
    if (points.length > 1 && first[0] === last[0] && first[1] === last[1]) points.pop();
    if (points.length > 2) contours.push(points.flat());
    points = [];
  };
  for (const c of glyph.getPath(0, 0, font.unitsPerEm).commands) {
    if (c.type === "M") { close(); add(c.x, c.y); }
    else if (c.type === "L") add(c.x, c.y);
    else if (c.type === "Q" || c.type === "C") {
      for (let i = 1; i <= CURVE_STEPS; i++) {
        const t = i / CURVE_STEPS, u = 1 - t;
        if (c.type === "Q") add(u * u * x + 2 * u * t * c.x1 + t * t * c.x, u * u * y + 2 * u * t * c.y1 + t * t * c.y);
        else add(u ** 3 * x + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t ** 3 * c.x, u ** 3 * y + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t ** 3 * c.y);
      }
    } else continue;
    x = c.x; y = c.y;
  }
  close();
  if (!contours.length && char.trim()) throw new Error(`No outline for "${char}"`);
  glyphs[char] = [Math.round(glyph.advanceWidth), ...contours];
}
writeFileSync("src/engine/font.json", JSON.stringify({ capHeight, glyphs }));
console.log(`${Object.keys(glyphs).length} glyphs, cap height ${capHeight}`);
