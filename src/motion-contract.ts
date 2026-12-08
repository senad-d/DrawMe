import type { DOMParser } from "@xmldom/xmldom";
import type { DomEl } from "./dom";

export const MOTION_ATTRIBUTE = "drawmeMotion";
export const MOTION_TAG = "drawmeMotion/2";
export type MotionVersion = 1 | 2;
export const LEGACY_MOTION_EFFECTS = ["fadeIn", "fadeOut", "dim", "popIn", "slideIn", "drawIn", "highlight", "travel", "wait"] as const;
export const MOTION_EFFECTS = [...LEGACY_MOTION_EFFECTS, "popOut", "slideOut", "erase", "release"] as const;
export const SLIDE_DIRECTIONS = ["up", "down", "left", "right"] as const;
export const MOTION_EASES = ["linear", "easeIn", "easeOut", "easeInOut"] as const;
export const TRAVEL_ROUTES = ["independent", "chain"] as const;
export type MotionEffect = (typeof MOTION_EFFECTS)[number];
export type Effect = MotionEffect;
export type Direction = (typeof SLIDE_DIRECTIONS)[number];
export type SlideDirection = Direction;
export type Ease = (typeof MOTION_EASES)[number];
export type Route = (typeof TRAVEL_ROUTES)[number];

export const ENTRANCES: ReadonlySet<MotionEffect> = new Set(["fadeIn", "popIn", "slideIn", "drawIn"]);
export const EXITS: ReadonlySet<MotionEffect> = new Set(["fadeOut", "popOut", "slideOut", "erase"]);
export const EDGE_ONLY: ReadonlySet<MotionEffect> = new Set(["drawIn", "erase", "travel"]);
export const SLIDES: ReadonlySet<MotionEffect> = new Set(["slideIn", "slideOut"]);
export const POPS: ReadonlySet<MotionEffect> = new Set(["popIn", "popOut"]);
export const DEFAULT_DURATION: Readonly<Record<Exclude<MotionEffect, "wait">, number>> = {
  fadeIn: 600, fadeOut: 500, dim: 500, popIn: 550, slideIn: 650, drawIn: 900, highlight: 1000, travel: 1400,
  popOut: 550, slideOut: 650, erase: 900, release: 300,
};
export const DEFAULT_HOLD_MS = 1600;
export const DEFAULT_ACCENT = "#2563eb";
export const DEFAULT_DARK_ACCENT = "#60a5fa";
export const DEFAULT_DIRECTION: Direction = "up";
export const DEFAULT_ROUTE: Route = "independent";
export const DEFAULT_TRAVEL_EASE: Ease = "easeInOut";
export const MAX_STEPS = 200;
export const MAX_DURATION_MS = 60_000;
export const MAX_TOTAL_MS = 300_000;
export const MOTION_COLOR = /^#(?:[\da-fA-F]{3,4}|[\da-fA-F]{6}|[\da-fA-F]{8})$/;

export const MOTION_RANGES = {
  duration: { min: 0, max: MAX_DURATION_MS }, // Exclusive minimum except on wait.
  stagger: { min: 0, max: MAX_DURATION_MS, default: 0 },
  hold: { min: 0, max: MAX_DURATION_MS, default: DEFAULT_HOLD_MS },
  loopFade: { min: 0, max: MAX_DURATION_MS, default: 320 },
  delay: { min: -MAX_DURATION_MS, max: MAX_DURATION_MS, default: 0 },
  value: { min: 0, max: 1, default: 0.25 },
  distance: { min: 0, max: 2048, default: 32 },
  scale: { min: 0, max: 1, default: 0.6 }, // Exclusive minimum.
  glowRadius: { min: 0, max: 64, default: 12 },
  repeat: { min: 1, max: 16, default: 1 },
  dots: { min: 1, max: 8, default: 1 },
} as const;

export const MOTION_CURVES = {
  easeIn: [0.55, 0, 1, 0.45],
  easeOut: [0.22, 1, 0.36, 1],
  easeInOut: [0.65, 0, 0.35, 1],
  back: [0.34, 1.56, 0.64, 1],
} as const;
export const LEGACY_NUMERIC_OPTIONS = ["duration", "stagger", "value"] as const;
export const ENHANCED_NUMERIC_OPTIONS = ["delay", "distance", "scale", "glowRadius", "repeat", "dots"] as const;
export const MOTION_STEP_KEYS = [
  "effect", "cells", ...LEGACY_NUMERIC_OPTIONS, "parallel", "direction", "color", ...ENHANCED_NUMERIC_OPTIONS, "ease", "sustain", "route",
] as const;
export const MOTION_SPEC_KEYS = ["loop", "hold", "loopFade", "steps"] as const;

export interface MotionStep {
  effect: MotionEffect;
  cells?: string[];
  duration?: number;
  stagger?: number;
  parallel?: boolean;
  direction?: Direction;
  color?: string;
  value?: number;
  delay?: number;
  distance?: number;
  scale?: number;
  ease?: Ease;
  glowRadius?: number;
  repeat?: number;
  sustain?: boolean;
  route?: Route;
  dots?: number;
}

export interface MotionSpec {
  loop?: boolean;
  hold?: number;
  loopFade?: number;
  steps: MotionStep[];
}

export type StoredEnhanced = [typeof MOTION_TAG, MotionSpec];
export type MotionOverrides = Pick<MotionSpec, "loop" | "hold" | "loopFade">;

export interface AnimateRequest extends MotionOverrides {
  input: string;
  steps?: MotionStep[];
  auto?: boolean;
  pageIndex?: number;
  output?: string;
  storyboard?: boolean;
}

/** Facts about the page's cells that motion validation needs. */
export interface MotionCell {
  kind: "vertex" | "edge";
  style: string;
  parent: string | null;
  /** Includes authored visibility inherited from non-animatable layers. */
  visible?: boolean;
  /** Immutable effective hiding by a non-animatable opacity-zero layer (enhanced only). */
  transparentLayerAncestor?: boolean;
  source?: string | null;
  target?: string | null;
}

export interface ScheduledStep {
  index: number;
  step: MotionStep;
  start: number;
  end: number;
  duration: number;
  stagger: number;
  batch: number;
  color: string;
}

export interface Timeline {
  version: MotionVersion;
  steps: ScheduledStep[];
  sequenceMs: number;
  durationMs: number;
  fadeMs: number;
  loop: boolean;
  cells: Map<string, MotionCell>;
}

export interface MotionDot {
  cellId: string;
  start: number;
  duration: number;
  color: string;
}

export interface TravelDot { color: string; legs: TravelLeg[] }
export interface TravelLeg {
  edgeId: string;
  nextEdgeId: string | null;
  reversed: boolean;
  start: number;
  arrival: number;
  bridgeEnd: number;
  pulseEnd: number;
  ease: Ease;
}

export interface VisualEnd { time: number; label: string }
export const MOTION_FRAME_KINDS = ["end", "overlap", "draw", "travel", "mid"] as const;
export type MotionFrameKind = (typeof MOTION_FRAME_KINDS)[number];
export interface MotionFrame extends VisualEnd {
  opacity: Map<string, number>;
  accent: Map<string, string>;
  kinds?: MotionFrameKind[];
  drawProgress?: Map<string, number>;
  markers?: { edgeId: string; nextEdgeId: string | null; fraction: number; bridge: boolean; color: string }[];
}

export interface CompiledMotion {
  loop: boolean;
  sequenceMs: number;
  durationMs: number;
  css: string;
  /** Legacy SMIL events. Enhanced dots are produced by the travel layer. */
  dots: MotionDot[];
  targetCellIds: string[];
  drawInEdgeIds: string[];
  timeline: Timeline;
  visualEnds: readonly VisualEnd[];
  /** Lazy array compatibility view over visualEnds, not the actual-time review sampler. */
  frames: MotionFrame[];
}

export interface MotionAnalysis {
  spec: MotionSpec | null;
  compiled: CompiledMotion | null;
  errors: string[];
}

export type XmlDocument = ReturnType<DOMParser["parseFromString"]>;
export interface EdgeParts {
  shafts: DomEl[];
  sourceDecor: DomEl[];
  targetDecor: DomEl[];
  labels: DomEl[];
}
export interface LayerContext {
  doc: XmlDocument;
  root: DomEl;
  defs: DomEl;
  groups: Map<string, DomEl>;
  model: DomEl;
  motion: CompiledMotion;
  parts: (id: string) => EdgeParts;
  addCss: (css: string) => void;
  freshId: () => string;
}
export type MotionLayer = (context: LayerContext) => void;

export const PAGE_ROLE_KINDS = ["title", "container", "lane", "node", "edge", "edgeLabel", "annotation"] as const;
export interface PageRole { kind: (typeof PAGE_ROLE_KINDS)[number]; containerId: string | null }
export const PACING_WARNING_CODES = ["loop-long", "entrance-duration", "draw-duration", "group-pause", "peer-stagger", "loop-hold"] as const;
export const MOTION_PACING = {
  loopMs: 15_000,
  entrance: { min: 400, max: 700 },
  draw: { min: 600, max: 1000 },
  pause: { min: 300, max: 600 },
  stagger: { min: 80, max: 150 },
  hold: { min: 1500, max: 2500 },
} as const;
export interface PacingWarning {
  code: (typeof PACING_WARNING_CODES)[number];
  step: number | null;
  actualMs: number;
  message: string;
}

export interface AnimateResult {
  source: string;
  saved: boolean;
  page: string;
  output: string;
  steps: number;
  loop: boolean;
  sequenceMs: number;
  durationMs: number;
  animatedCells: number;
  drawnConnectors: number;
  travellingDots: number;
  connectorFlows: number;
  binary: string;
  /** Renderer version, not the stored motion generation. */
  version?: string;
  storyboard?: string;
  storyboardSha256?: string;
  storyboardFrames?: number;
  storyboardFramesTotal?: number;
  pacingWarnings: PacingWarning[];
  generatedSteps?: MotionStep[];
}

export type JsonObject = Record<string, unknown>;
export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The one generation discriminator; metadata inside any object is always legacy. */
export function decodeStoredMotion(raw: unknown): { version: MotionVersion; body: JsonObject } | null {
  if (Array.isArray(raw)) {
    return raw.length === 2 && raw[0] === MOTION_TAG && isJsonObject(raw[1]) ? { version: 2, body: raw[1] } : null;
  }
  if (!isJsonObject(raw)) return null;
  return { version: 1, body: isJsonObject(raw.motion) ? raw.motion : raw };
}

export function encodeMotionSpec(spec: MotionSpec, version: MotionVersion): string {
  const enhanced: StoredEnhanced = [MOTION_TAG, spec];
  return JSON.stringify(version === 2 ? enhanced : spec);
}
