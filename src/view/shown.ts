import type { Check, Result } from "../engine/checks.ts";
import type { Remark, Slider } from "../engine/engine.ts";
import type { Moment } from "../engine/live.ts";
import type { Step } from "../engine/steps.ts";
import type { Box, Vec3 } from "../engine/vec.ts";

/** What the server sends the editor. Both sides use these types, so they can't drift apart. */
export interface ShownPart { name: string; color: string; piece: string; box: Box; steps: Step[]; remarks: Remark[] }
export interface ShownPiece {
  name: string; parts: string[]; size: number[]; volume: number;
  /** About how many grams it takes to print, without supports. */
  plastic: number;
  /** Which way up it's printed, in words and as a direction, and how much plastic the supports and rim take in cubic mm. */
  pose: string; up: Vec3; extra: number;
  checks: { id: Check["id"]; result: Result; helped: boolean; text: string }[];
}
export interface Shown {
  model_id: string; version: number;
  /** Seconds since this version was made. */
  age: number;
  /** False when a newer version exists elsewhere, so this one can be looked at but not changed. */
  current: boolean;
  undo: number | null; redo: number | null;
  name: string; folder: string | null; selected: string | null;
  sliders: Record<string, Slider>;
  parts: ShownPart[]; pieces: ShownPiece[]; result: Result;
  history: { version: number; label: string; by: string; when: string }[];
  /** The first part of the packed shape. When chunks is more than 1, get_mesh has the rest. */
  mesh: string; chunks: number;
}
/** What changed in a part while Claude was writing it. Meshes are packed, by ID. One that didn't fit is missing. */
export interface WatchedPart { moments: Moment[]; meshes: Record<string, string>; seen: number }
/**
 * What a New design page hears while it waits: Claude's request so far, and the design once it's saved.
 * `since` is when it started waiting, by the server's clock. `input` is there for a new design, so the page can
 * still show how it's built if it heard nothing before.
 */
export interface Followed {
  since: number;
  writing?: { call: string; step: number; input: Record<string, unknown>; whole: boolean; stopped: string };
  made?: { model_id: string; version: number; input?: Record<string, unknown> };
}
/** `link` downloads it from our server. `kept` is where it was written on the person's own computer. */
export interface FilePiece { name: string; mime: string; link?: string; kept?: string; chunks: number; data: string }
/** What printing costs, for one of each piece, in US dollars before shipping. */
export interface Price { usd: number; pieces: { name: string; usd: number }[]; days: string }
export interface Project { id: string; name: string; folder: string | null; when: string; result: Result }
export interface ProjectList { folders: string[]; projects: Project[]; total: number }
