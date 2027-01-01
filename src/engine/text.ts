import type { Vec2 } from "manifold-3d";
import fontData from "./font.json" with { type: "json" };

/** Each glyph is [advance width, ...contours], and each contour is a flat x,y list in font units. */
const font = fontData as unknown as { capHeight: number; glyphs: Record<string, [number, ...number[][]]> };

/** Outlines for a line of text. `height` is the height of a capital letter in mm. */
export function glyphs(text: string, height: number): { contours: Vec2[][]; width: number; missing: string[] } {
  const scale = height / font.capHeight;
  const contours: Vec2[][] = [], missing: string[] = [];
  let x = 0;
  for (const char of text.normalize("NFC")) {
    const glyph = font.glyphs[char];
    if (!glyph) { missing.push(char); continue; }
    const [advance, ...rings] = glyph;
    for (const ring of rings) {
      const out: Vec2[] = [];
      for (let i = 0; i < ring.length; i += 2) out.push([x + ring[i]! * scale, ring[i + 1]! * scale]);
      contours.push(out);
    }
    x += advance * scale;
  }
  return { contours, width: x, missing };
}
