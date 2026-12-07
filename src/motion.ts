/**
 * DrawMe motion: a typed animation spec stored on a page's root cell and
 * compiled into standalone SVG CSS keyframes plus SMIL connector dots. It covers
 * effects draw.io's native page sequence cannot export portably: connector
 * draw-in, pop and slide entrances, glow highlights, staggered cascades, and
 * dots travelling along connectors. The same timeline yields storyboard frames
 * so the motion can be reviewed as static images.
 */
import { DOMParser, XMLSerializer, type Element } from "@xmldom/xmldom";
import { verifyFlowGroups } from "./animation";
import { type DomEl, attr, childrenByTag, elemChildren, firstByTag, graphModel } from "./dom";
import { type ById, collectCellsWithIds, isEdgeLabel, isVisible, styleNum } from "./geometry";
import {
  DEFAULT_ACCENT, DEFAULT_DARK_ACCENT, DEFAULT_DIRECTION, DEFAULT_DURATION, DEFAULT_HOLD_MS,
  EDGE_ONLY, ENHANCED_NUMERIC_OPTIONS, ENTRANCES, EXITS, LEGACY_MOTION_EFFECTS, LEGACY_NUMERIC_OPTIONS,
  MAX_DURATION_MS, MAX_STEPS, MAX_TOTAL_MS, MOTION_ATTRIBUTE, MOTION_COLOR, MOTION_CURVES, MOTION_TAG,
  MOTION_EASES, MOTION_EFFECTS, MOTION_RANGES, MOTION_SPEC_KEYS, MOTION_STEP_KEYS, POPS, SLIDE_DIRECTIONS, SLIDES,
  TRAVEL_ROUTES, decodeStoredMotion, isJsonObject,
  type CompiledMotion, type Ease, type EdgeParts, type JsonObject, type LayerContext, type MotionAnalysis,
  type MotionCell, type MotionDot, type MotionEffect, type MotionFrame, type MotionLayer, type MotionOverrides,
  type MotionSpec, type MotionStep, type MotionVersion, type ScheduledStep, type SlideDirection, type Timeline,
  type VisualEnd, type XmlDocument,
} from "./motion-contract";
import { cssString, walkElements } from "./svg-helpers";

export {
  DEFAULT_ACCENT, DEFAULT_DARK_ACCENT, DEFAULT_HOLD_MS, MOTION_ATTRIBUTE, LEGACY_MOTION_EFFECTS as MOTION_EFFECTS, SLIDE_DIRECTIONS,
} from "./motion-contract";
export type {
  CompiledMotion, MotionAnalysis, MotionCell, MotionDot, MotionEffect, MotionFrame, MotionSpec, MotionStep, SlideDirection,
} from "./motion-contract";

const EPSILON_MS = 0.05;
const EASE = { out: easeCss("easeOut"), in: easeCss("easeIn"), inOut: easeCss("easeInOut"), back: easeCss("back") };
const IDENTITY = transformValue(0, 0, 1);
const NO_GLOW = "drop-shadow(0px 0px 0px rgba(0, 0, 0, 0))";
export const SVG_NS = "http://www.w3.org/2000/svg";

type Value = number | string;

interface KeyPoint {
  t: number;
  v: Value;
  ease?: string;
}

type Curve = Ease | "back";

export function easeCss(ease: Curve): string {
  return ease === "linear" ? "linear" : `cubic-bezier(${MOTION_CURVES[ease].join(", ")})`;
}

function bezier(u: number, p1: number, p2: number): number {
  const v = 1 - u;
  return 3 * v * v * u * p1 + 3 * v * u * u * p2 + u ** 3;
}

/** Match CSS/SMIL's input progress (the cubic's x axis), not its parameter. */
export function easedFraction(ease: Ease, u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  if (ease === "linear") return u;
  const [x1, y1, x2, y2] = MOTION_CURVES[ease];
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    if (bezier(mid, x1, x2) < u) lo = mid;
    else hi = mid;
  }
  return bezier((lo + hi) / 2, y1, y2);
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function styleValue(style: string, key: string): string | undefined {
  for (const item of style.split(";")) {
    const separator = item.indexOf("=");
    if (separator > 0 && item.slice(0, separator).trim() === key) return item.slice(separator + 1).trim();
  }
  return undefined;
}

/** Authored cell opacity before the DrawMe timeline takes control. */
export function authoredOpacity(style: string | null): number {
  const percent = styleNum(style, "opacity") ?? 100;
  return Number.isFinite(percent) ? Math.min(1, Math.max(0, percent / 100)) : 1;
}

function transformValue(dx: number, dy: number, scale: number): string {
  return `translate(${dx}px, ${dy}px) scale(${scale})`;
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function groupSelector(id: string): string {
  return `g[data-cell-id=${cssString(id)}]`;
}

function motionCellKind(cell: DomEl): MotionCell["kind"] | null {
  if (cell.getAttribute("vertex") === "1") return "vertex";
  if (cell.getAttribute("edge") === "1") return "edge";
  return null;
}

function transparentLayerAncestry(ids: ById): Map<string, boolean> {
  const hidden = new Map<string, boolean>();
  for (const [id, cell] of ids) {
    if (!motionCellKind(cell) && authoredOpacity(attr(cell, "style")) === 0) hidden.set(id, true);
  }
  if (!hidden.size) return hidden;
  for (const id of ids.keys()) {
    const path = new Set<string>();
    let next: string | null = id;
    while (next && !hidden.has(next) && !path.has(next)) {
      const cell = ids.get(next);
      if (!cell) break;
      path.add(next);
      next = attr(cell, "parent");
    }
    const blocked = next !== null && hidden.get(next) === true;
    for (const visited of path) hidden.set(visited, blocked);
  }
  return hidden;
}

/** Cells of one page model, keyed by id (wrapper ids resolved, DOM untouched). */
export function motionCells(model: DomEl): Map<string, MotionCell> {
  const { ids } = collectCellsWithIds(firstByTag(model, "root"));
  const hidden = transparentLayerAncestry(ids);
  const result = new Map<string, MotionCell>();
  for (const [id, cell] of ids) {
    const kind = motionCellKind(cell);
    if (kind) result.set(id, {
      kind, style: attr(cell, "style") ?? "", parent: attr(cell, "parent"), visible: isVisible(cell, ids),
      ...(hidden.get(id) && { transparentLayerAncestor: true }),
      ...(kind === "edge" && { source: attr(cell, "source"), target: attr(cell, "target") }),
    });
  }
  return result;
}

type AddMotionError = (render: () => string) => void;
type MotionFinding = (severity: "errors", render: () => string) => void;

function motionFindings(emit?: MotionFinding) {
  const errors: string[] = [];
  let failed = false;
  return {
    errors,
    get failed() { return failed; },
    addError(render: () => string) {
      failed = true;
      if (emit) emit("errors", render);
      else errors.push(render());
    },
  };
}

/** Shape-check stored JSON. Fresh tool input can explicitly select the enhanced body format. */
export function parseMotionSpec(
  raw: unknown, errors: string[], overrides?: MotionOverrides, generation?: MotionVersion,
): MotionSpec | null {
  const addError = (render: () => string) => { errors.push(render()); };
  const decoded = generation === 2 && isJsonObject(raw) ? { version: generation, body: raw } : decodeStoredMotion(raw);
  if (!decoded || (generation !== undefined && decoded.version !== generation)) {
    reportInvalidBody(raw, addError);
    return null;
  }
  return parseSpec(decoded.body, decoded.version, addError, overrides);
}

function reportInvalidBody(raw: unknown, addError: AddMotionError): void {
  addError(() => Array.isArray(raw)
    ? `motion spec has a malformed enhanced tuple; expected ["${MOTION_TAG}", {steps: [...]}]`
    : "motion spec must be an object with a steps array");
}

function inRange(value: number | null, { min, max }: { min: number; max: number }): value is number {
  return value !== null && Number.isFinite(value) && value >= min && value <= max;
}

const SPEC_KEYS = new Set<string>(MOTION_SPEC_KEYS);
const STEP_KEYS = new Set<string>(MOTION_STEP_KEYS);
function checkKnownKeys(raw: JsonObject, known: ReadonlySet<string>, where: string, addError: AddMotionError): void {
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) addError(() => `${where} has unknown option '${key}'`);
  }
}

function parseSpec(original: JsonObject, version: MotionVersion, addError: AddMotionError, overrides?: MotionOverrides): MotionSpec | null {
  const rawSteps = original.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    addError(() => "motion spec must contain a non-empty steps array");
    return null;
  }
  if (rawSteps.length > MAX_STEPS) {
    addError(() => `motion spec has ${rawSteps.length} steps (maximum ${MAX_STEPS})`);
    if (version === 2) return null;
  }
  if (version === 2) checkKnownKeys(original, SPEC_KEYS, "motion spec", addError);
  const loop = overrides?.loop === undefined ? original.loop : overrides.loop;
  if (loop !== undefined && typeof loop !== "boolean") addError(() => "motion loop must be a boolean");
  const timing: MotionOverrides = {};
  const keys = version === 1 ? ["hold"] as const : ["hold", "loopFade"] as const;
  for (const key of keys) {
    const raw = overrides?.[key] === undefined ? original[key] : overrides[key];
    if (raw === undefined) continue;
    const number = finite(raw);
    const range = MOTION_RANGES[key];
    if (!inRange(number, range)) addError(() => `motion ${key} must be between ${range.min} and ${range.max} ms`);
    if (number !== null) timing[key] = number;
  }
  const steps: MotionStep[] = [];
  rawSteps.forEach((raw: unknown, index: number) => {
    const step = parseStep(raw, index + 1, version, addError);
    if (step) steps.push(step);
  });
  return { ...(loop === undefined ? {} : { loop: loop === true }), ...timing, steps };
}

function readEnum<const T extends string>(raw: unknown, values: readonly T[], where: string, addError: AddMotionError): T | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === "string" && values.includes(raw as T)) return raw as T;
  addError(() => `${where} must be one of ${values.join(", ")}`);
  return undefined;
}

function parseStep(raw: unknown, n: number, version: MotionVersion, addError: AddMotionError): MotionStep | null {
  const where = `motion step ${n}`;
  if (!isJsonObject(raw)) {
    addError(() => `${where} must be an object`);
    return null;
  }
  const effects: readonly string[] = version === 1 ? LEGACY_MOTION_EFFECTS : MOTION_EFFECTS;
  if (typeof raw.effect !== "string" || !effects.includes(raw.effect)) {
    addError(() => `${where} has unknown effect '${String(raw.effect)}' (expected ${effects.join(", ")})`);
    return null;
  }
  const step: MotionStep = { effect: raw.effect as MotionEffect };
  parseStepTiming(raw, step, n, addError);
  const direction = readEnum(raw.direction, SLIDE_DIRECTIONS, `${where} direction`, addError);
  if (direction !== undefined) step.direction = direction;
  if (raw.color !== undefined) {
    if (typeof raw.color === "string" && MOTION_COLOR.test(raw.color)) step.color = raw.color;
    else addError(() => `${where} color must be a hex color such as #2563eb`);
  }
  if (version === 2) parseEnhancedOptions(raw, step, where, addError);
  return step;
}

function parseEnhancedOptions(raw: JsonObject, step: MotionStep, where: string, addError: AddMotionError): void {
  checkKnownKeys(raw, STEP_KEYS, where, addError);
  for (const key of ENHANCED_NUMERIC_OPTIONS) {
    if (raw[key] === undefined) continue;
    const number = finite(raw[key]);
    if (number === null) addError(() => `${where} ${key} must be a number`);
    else step[key] = number;
  }
  const ease = readEnum(raw.ease, MOTION_EASES, `${where} ease`, addError);
  const route = readEnum(raw.route, TRAVEL_ROUTES, `${where} route`, addError);
  if (ease !== undefined) step.ease = ease;
  if (route !== undefined) step.route = route;
  if (typeof raw.sustain === "boolean") step.sustain = raw.sustain;
  else if (raw.sustain !== undefined) addError(() => `${where} sustain must be a boolean`);
}

function parseStepTiming(raw: Record<string, unknown>, step: MotionStep, n: number, addError: AddMotionError): void {
  if (raw.cells !== undefined) {
    if (!Array.isArray(raw.cells) || raw.cells.some((id) => typeof id !== "string")) {
      addError(() => `motion step ${n} cells must be an array of cell ids`);
    } else {
      step.cells = raw.cells as string[];
    }
  }
  for (const key of LEGACY_NUMERIC_OPTIONS) {
    if (raw[key] === undefined) continue;
    const number = finite(raw[key]);
    if (number === null) addError(() => `motion step ${n} ${key} must be a number`);
    else step[key] = number;
  }
  if (raw.parallel !== undefined) {
    if (typeof raw.parallel !== "boolean") addError(() => `motion step ${n} parallel must be a boolean`);
    else step.parallel = raw.parallel;
  }
}

const LEGACY_KEY_TOLERANCE = 1e-9;
// A power of two preserves exact scaling and is wider than the legacy epsilon.
const LEGACY_KEY_BUCKET = 2 ** -29;

class Track {
  readonly points: KeyPoint[];
  private readonly buckets = new Map<number, number[]>();
  current: Value;

  constructor(initial: Value) {
    this.points = [{ t: 0, v: initial }];
    this.buckets.set(0, [0]);
    this.current = initial;
  }

  private put(t: number, v: Value, ease?: string): void {
    const bucket = Math.floor(t / LEGACY_KEY_BUCKET);
    let match = Infinity;
    // Preserve the legacy first-inserted epsilon match without re-scanning the track.
    for (const neighbor of [bucket - 1, bucket, bucket + 1]) {
      for (const i of this.buckets.get(neighbor) ?? []) {
        if (i < match && Math.abs(this.points[i].t - t) < LEGACY_KEY_TOLERANCE) match = i;
      }
    }
    if (match !== Infinity) {
      this.points[match].v = v;
      if (ease) this.points[match].ease = ease;
    } else {
      const indices = this.buckets.get(bucket) ?? [];
      indices.push(this.points.length);
      this.buckets.set(bucket, indices);
      this.points.push({ t, v, ...(ease ? { ease } : {}) });
    }
  }

  jump(t: number, v: Value): void {
    if (v === this.current) return;
    if (t > 0) this.put(Math.max(0, t - EPSILON_MS), this.current);
    this.put(t, v);
    this.current = v;
  }

  tween(t0: number, t1: number, from: Value, to: Value, ease: string): void {
    this.jump(t0, from);
    this.put(t0, from, ease);
    this.put(t1, to);
    this.current = to;
  }

  finish(t: number): void {
    this.put(t, this.current);
    this.points.sort((a, b) => a.t - b.t);
  }

  get animated(): boolean {
    return new Set(this.points.map((point) => point.v)).size > 1;
  }
}

interface CellTracks {
  opacity: Track;
  transform?: Track;
  filter?: Track;
  line?: Track;
  decor?: Track;
}

interface ResolvedStep {
  original: MotionStep;
  number: number;
  effect: MotionEffect;
  cells: string[];
  duration: number;
  stagger: number;
  parallel: boolean;
  direction: SlideDirection;
  color: string;
  value: number;
}

function resolveSteps(
  spec: MotionSpec,
  cells: Map<string, MotionCell>,
  addError: AddMotionError,
  accent: string,
  version: MotionVersion,
): ResolvedStep[] {
  const resolved: ResolvedStep[] = [];
  spec.steps.forEach((step, index) => {
    const number = index + 1;
    const where = `motion step ${number} (${step.effect})`;
    const duration = step.duration ?? (step.effect === "wait" ? null : DEFAULT_DURATION[step.effect]);
    if (duration === null) addError(() => `${where} needs a duration in ms`);
    else if (!inRange(duration, MOTION_RANGES.duration) || (step.effect !== "wait" && duration === 0)) {
      if (version === 2 && step.effect !== "wait") addError(() => `${where} duration must be greater than 0 and at most ${MAX_DURATION_MS} ms`);
      else addError(() => `${where} duration must be between ${step.effect === "wait" ? 0 : 1} and ${MAX_DURATION_MS} ms`);
    }
    const stagger = step.stagger ?? MOTION_RANGES.stagger.default;
    if (!inRange(stagger, MOTION_RANGES.stagger)) addError(() => `${where} stagger must be between 0 and ${MAX_DURATION_MS} ms`);
    if (step.parallel && index === 0) addError(() => `${where} cannot be parallel: there is no previous step`);
    const ids = step.cells ?? [];
    validateStepOptions(step, ids, where, version, addError);
    validateStepCells(step, ids, cells, where, version, addError);
    if (version === 2 && step.route === "chain" && step.effect === "travel") validateChain(ids, cells, where, addError);
    resolved.push({
      original: step,
      number,
      effect: step.effect,
      cells: ids,
      duration: duration ?? 0,
      stagger,
      parallel: step.parallel === true,
      direction: step.direction ?? DEFAULT_DIRECTION,
      color: step.color ?? accent,
      value: step.value ?? MOTION_RANGES.value.default,
    });
  });
  return resolved;
}

function validateStepOptions(step: MotionStep, ids: string[], where: string, version: MotionVersion, addError: AddMotionError): void {
  if (step.value !== undefined && (step.effect !== "dim" || !inRange(step.value, MOTION_RANGES.value))) {
    addError(() => `${where} value is only valid for dim and must be between 0 and 1`);
  }
  if (step.direction !== undefined && !(version === 1 ? step.effect === "slideIn" : SLIDES.has(step.effect))) {
    addError(() => `${where} direction is only valid for ${version === 1 ? "slideIn" : "slideIn or slideOut"}`);
  }
  if (step.color !== undefined && step.effect !== "highlight" && step.effect !== "travel") {
    addError(() => `${where} color is only valid for highlight and travel`);
  }
  if (step.effect === "wait") {
    if (ids.length > 0) addError(() => `${where} must not list cells`);
  } else if (ids.length === 0) {
    addError(() => `${where} must list at least one cell id`);
  }
  if (new Set(ids).size !== ids.length) addError(() => `${where} lists a cell more than once`);
  if (version === 2) validateEnhancedOptions(step, ids.length, where, addError);
}

function acceptsOption(effect: MotionEffect, key: (typeof ENHANCED_NUMERIC_OPTIONS)[number]): boolean {
  switch (key) {
    case "delay": return true;
    case "distance": return SLIDES.has(effect);
    case "scale": return POPS.has(effect);
    case "glowRadius":
    case "repeat": return effect === "highlight";
    case "dots": return effect === "travel";
  }
}

function validateEnhancedOptions(step: MotionStep, count: number, where: string, addError: AddMotionError): void {
  const effect = step.effect;
  for (const key of ENHANCED_NUMERIC_OPTIONS) {
    const value = step[key];
    if (value === undefined) continue;
    const range = MOTION_RANGES[key];
    const integer = key === "dots" || key === "repeat";
    if (!acceptsOption(effect, key)) addError(() => `${where} does not accept ${key}`);
    else if (!inRange(value, range) || (key === "scale" && value === 0) || (integer && !Number.isInteger(value))) {
      const lower = key === "scale" ? "greater than 0 and at most 1" : `between ${range.min} and ${range.max}`;
      addError(() => `${where} ${key} must be ${integer ? "an integer " : ""}${lower}`);
    }
  }
  if (step.ease !== undefined && effect === "wait") addError(() => `${where} ease is only valid for visual effects`);
  if (step.sustain !== undefined && effect !== "highlight") addError(() => `${where} sustain is only valid for highlight`);
  if (step.route !== undefined && effect !== "travel") addError(() => `${where} route is only valid for travel`);
  if ((step.dots ?? MOTION_RANGES.dots.default) > 1 && (count !== 1 || step.route === "chain")) {
    addError(() => `${where} multiple dots require exactly one independent connector`);
  }
  if (step.route === "chain" && (step.stagger ?? 0) !== 0) addError(() => `${where} a travel chain cannot use stagger`);
}

function validateStepCells(
  step: MotionStep, ids: string[], cells: Map<string, MotionCell>, where: string, version: MotionVersion, addError: AddMotionError,
): void {
  for (const id of ids) {
    const cell = cells.get(id);
    if (!cell) {
      addError(() => `${where} references missing cell '${id}'`);
      continue;
    }
    if (cell.visible === false) addError(() => `${where} targets '${id}', hidden in the authored page; remove visible=0 from the cell or its ancestors`);
    if (EDGE_ONLY.has(step.effect) && cell.kind !== "edge") addError(() => `${where} needs a connector, but '${id}' is a shape`);
    if (version === 2 || step.effect !== "drawIn" || cell.kind !== "edge") continue;
    if (styleValue(cell.style, "dashed") === "1") {
      addError(() => `${where} cannot draw dashed connector '${id}'; use fadeIn or make it solid`);
    }
    if (styleValue(cell.style, "flowAnimation") === "1") {
      addError(() => `${where} cannot draw connector '${id}' because it uses flowAnimation=1; use fadeIn`);
    }
  }
}

/** Arrow direction shared by routing, chain validation and arrival effects. */
export function travelTerminals(cell: MotionCell): { source: string | null; target: string | null; reversed: boolean; directed: boolean } {
  const start = styleValue(cell.style, "startArrow") ?? "none";
  const end = styleValue(cell.style, "endArrow") ?? "classic";
  const fromStart = start !== "none" && start !== "";
  const fromEnd = end !== "none" && end !== "";
  const reversed = fromStart && !fromEnd;
  return {
    source: (reversed ? cell.target : cell.source) ?? null,
    target: (reversed ? cell.source : cell.target) ?? null,
    reversed,
    directed: fromStart !== fromEnd,
  };
}

function validateChain(ids: string[], cells: Map<string, MotionCell>, where: string, addError: AddMotionError): void {
  if (ids.length < 2) addError(() => `${where} a travel chain needs at least two directed connectors`);
  let previous: string | null = null;
  for (const id of ids) {
    const edge = cells.get(id);
    if (edge?.kind !== "edge") continue;
    const { source, target, directed } = travelTerminals(edge);
    if (!directed || !source || !target || cells.get(source)?.kind !== "vertex" || cells.get(target)?.kind !== "vertex") {
      addError(() => `${where} connector '${id}' in the chain needs a clear arrow direction and two shape endpoints`);
    } else if (previous !== null && previous !== source) {
      addError(() => `${where} connector '${id}' breaks the chain; it must depart from '${previous}'`);
    }
    previous = target;
  }
}

function batches(steps: ResolvedStep[]): ResolvedStep[][] {
  const result: ResolvedStep[][] = [];
  for (const step of steps) {
    if (step.parallel && result.length > 0) result.at(-1)!.push(step);
    else result.push([step]);
  }
  return result;
}

function slideOffset(direction: SlideDirection, distance: number = MOTION_RANGES.distance.default): [number, number] {
  if (direction === "up") return [0, distance];
  if (direction === "down") return [0, -distance];
  if (direction === "left") return [distance, 0];
  return [-distance, 0];
}

function frameLabel(batch: ResolvedStep[]): string {
  return batch
    .filter((step) => step.effect !== "wait")
    .map((step) => {
      const shown = step.cells.slice(0, 3).join(", ");
      const more = step.cells.length > 3 ? ` +${step.cells.length - 3}` : "";
      return `${step.effect} ${shown}${more}`;
    })
    .join(" · ");
}

function pct(t: number, total: number): string {
  return `${((t / total) * 100).toFixed(6)}%`;
}

function formatValue(value: Value): string {
  return typeof value === "number" ? String(round(value)) : value;
}

function keyframes(name: string, property: string, track: Track, total: number): string {
  const lines = track.points.map((point) => {
    const ease = point.ease ? ` animation-timing-function: ${point.ease};` : "";
    return `  ${pct(point.t, total)} { ${property}: ${formatValue(point.v)};${ease} }`;
  });
  return `@keyframes ${name} {\n${lines.join("\n")}\n}`;
}

interface MotionEvent {
  step: ResolvedStep;
  start: number;
  opacity: number;
}

function opacityChange(event: MotionEvent): { to: number; end: number } {
  const { step, start, opacity } = event;
  switch (step.effect) {
    case "drawIn": return { to: 1, end: start };
    case "popIn": return { to: 1, end: start + step.duration * 0.6 };
    case "fadeIn":
    case "slideIn": return { to: 1, end: start + step.duration };
    case "fadeOut": return { to: 0, end: start + step.duration };
    case "dim": return { to: step.value, end: start + step.duration };
    default: return { to: opacity, end: start };
  }
}

function parentVisibility(
  id: string, cells: Map<string, MotionCell>, events: Map<string, MotionEvent>, tracks: Map<string, CellTracks>,
): { after: number; until: number; openStart: boolean } {
  let after = -Infinity;
  let until = Infinity;
  let openStart = false;
  const seen = new Set([id]);
  for (let parent = cells.get(id)?.parent; parent && !seen.has(parent); parent = cells.get(parent)?.parent) {
    seen.add(parent);
    const event = events.get(parent);
    const initial = event?.opacity ?? (tracks.get(parent)?.opacity.current as number | undefined)
      ?? authoredOpacity(cells.get(parent)?.style ?? null);
    const change = event && opacityChange(event);
    const final = change?.to ?? initial;
    if (initial === 0 && final === 0) return { after: Infinity, until: -Infinity, openStart: true };
    if (event && change && initial === 0 && event.start >= after) {
      openStart = (event.start === after && openStart) || change.end > event.start;
      after = event.start;
    }
    if (initial > 0 && final === 0 && change) until = Math.min(until, change.end);
  }
  return { after, until, openStart };
}

function stepSpan(step: ResolvedStep): number {
  return step.duration + step.stagger * Math.max(0, step.cells.length - 1);
}

function opacityEase(effect: MotionEffect): Ease {
  if (ENTRANCES.has(effect)) return "easeOut";
  if (EXITS.has(effect)) return "easeIn";
  return "easeInOut";
}

function batchEvents(batch: ResolvedStep[], time: number, tracks: Map<string, CellTracks>, addError: AddMotionError) {
  const events = new Map<string, MotionEvent>();
  let span = 0;
  for (const step of batch) {
    span = Math.max(span, stepSpan(step));
    step.cells.forEach((id, order) => {
      if (events.has(id)) addError(() => `motion step ${step.number} (${step.effect}) targets '${id}' again in the same parallel group`);
      else events.set(id, { step, start: time + step.stagger * order, opacity: tracks.get(id)!.opacity.current as number });
    });
  }
  return { events, span };
}

function visualEvent(id: string, event: MotionEvent, parents: ReturnType<typeof parentVisibility>, addError: AddMotionError): boolean | null {
  const { step, start, opacity } = event;
  const where = () => `motion step ${step.number} (${step.effect})`;
  if (ENTRANCES.has(step.effect) && (step.effect === "fadeIn" ? opacity === 1 : opacity > 0)) {
    addError(() => `${where()} targets '${id}', which is already visible; fade it out first or use highlight`);
    return null;
  }
  const emphasis = step.effect === "highlight" || step.effect === "travel";
  if (emphasis && opacity === 0) {
    addError(() => `${where()} targets '${id}', which is hidden at that point; reveal it first`);
    return null;
  }
  if (emphasis && (start < parents.after || (start === parents.after && parents.openStart) || start >= parents.until)) {
    addError(() => `${where()} targets '${id}', hidden by an ancestor at that point; reveal the container first`);
    return null;
  }
  const change = opacityChange(event);
  const otherTrack = emphasis || step.effect === "popIn" || step.effect === "slideIn" || step.effect === "drawIn";
  const end = otherTrack ? start + step.duration : change.end;
  return (otherTrack || round(opacity) !== round(change.to)) && Math.max(start, parents.after) < Math.min(end, parents.until);
}

interface OpacityChange {
  start: number;
  end: number;
  from: number;
  to: number;
  ease: Ease;
  batch: number;
}

class OpacitySeries {
  readonly changes: OpacityChange[] = [];
  private readonly hiddenStarts: number[] = [];
  constructor(readonly initial: number) {}

  get final(): number { return this.changes.at(-1)?.to ?? this.initial; }

  /** draw.io bakes its authored opacity into the paint; animate a multiplier on the cell group. */
  paintBase(authored: number): number {
    return this.changes.reduce((max, change) => Math.max(max, change.to), Math.max(authored, this.initial));
  }

  add(change: OpacityChange): void {
    this.changes.push(change);
    if (change.from > 0 && change.to === 0) this.hiddenStarts.push(change.end);
  }

  at(time: number, before = false): number {
    const index = upperBound(this.changes, (change) => before ? change.start < time : change.start <= time) - 1;
    const change = this.changes[index];
    if (!change) return this.initial;
    if (time >= change.end) return change.to;
    const u = easedFraction(change.ease, (time - change.start) / (change.end - change.start));
    return change.from + (change.to - change.from) * u;
  }

  atBatch(batch: number): number {
    const i = upperBound(this.changes, (change) => change.batch <= batch) - 1;
    return this.changes[i]?.to ?? this.initial;
  }

  visibleDuring(start: number, end: number): boolean {
    const nextHidden = this.hiddenStarts[upperBound(this.hiddenStarts, (time) => time <= start)];
    if (nextHidden < end) return false;
    const i = upperBound(this.changes, (change) => change.start < start) - 1;
    // Erase's opacity jump completes the preceding effect. Include that hide,
    // but do not use a simultaneous entrance to open an otherwise hidden parent.
    const boundary = this.changes[i + 1];
    if (boundary?.start === start && boundary.end === start && boundary.to === 0) return false;
    const change = this.changes[i];
    if (!change) return this.initial > 0;
    // All supported opacity curves are monotone between their endpoints.
    return change.to > 0 || (start < change.end && change.from > 0);
  }
}

/** First item after a prefix. The inputs are chronological, or legacy batch ordered. */
function upperBound<T>(items: readonly T[], inPrefix: (item: T) => boolean): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (inPrefix(items[mid])) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const timelineOpacity = new WeakMap<Timeline, Map<string, OpacitySeries>>();

/** Intrinsic opacity; callers rendering a cell separately also sample its ancestors. */
export function opacityAt(timeline: Timeline, id: string, time: number): number {
  const cell = timeline.cells.get(id);
  if (cell?.visible === false || (timeline.version === 2 && cell?.transparentLayerAncestor)) return 0;
  const series = timelineOpacity.get(timeline)?.get(id);
  if (!series) return authoredOpacity(cell?.style ?? null);
  const fadeStart = loopFadeStart(timeline);
  if (timeline.fadeMs > 0 && time > fadeStart) {
    const u = easedFraction("easeInOut", (time - fadeStart) / timeline.fadeMs);
    return series.final + (series.initial - series.final) * u;
  }
  return series.at(time);
}

function loopFadeStart(timeline: Timeline): number {
  return Math.max(timeline.sequenceMs, timeline.durationMs - timeline.fadeMs);
}

function makeTimeline(spec: MotionSpec, version: MotionVersion, steps: ScheduledStep[], cells: Map<string, MotionCell>, time: number): Timeline {
  const loop = spec.loop ?? true;
  const sequenceMs = version === 1 ? Math.max(1, time) : time;
  const hold = loop ? (spec.hold ?? DEFAULT_HOLD_MS) : 0;
  const fadeMs = version === 2 ? Math.min(hold, spec.loopFade ?? MOTION_RANGES.loopFade.default) : 0;
  steps.sort((a, b) => a.start - b.start || a.index - b.index);
  return { version, steps, sequenceMs, durationMs: sequenceMs + hold, fadeMs, loop, cells };
}

interface FrameAnchor extends VisualEnd {
  batch: number;
  steps: ResolvedStep[];
}

function frameView(anchors: readonly FrameAnchor[], timeline: Timeline, series: Map<string, OpacitySeries>): MotionFrame[] {
  const frames: MotionFrame[] = [];
  anchors.forEach(({ label, time, batch, steps }, index) => {
    let cached: MotionFrame | undefined;
    Object.defineProperty(frames, index, { enumerable: true, get() {
      if (cached) return cached;
      const opacity = new Map<string, number>();
      const accent = new Map<string, string>();
      for (const [id, values] of series) opacity.set(id, timeline.version === 1 ? values.atBatch(batch) : values.at(time));
      for (const step of steps) {
        if (step.effect === "highlight" || step.effect === "travel") {
          for (const id of step.cells) accent.set(id, step.color);
        }
      }
      cached = { time, label, opacity, accent };
      return cached;
    } });
  });
  return frames;
}

function scheduleEntry(step: ResolvedStep, start: number, end: number, batch: number): ScheduledStep {
  return { index: step.number, step: step.original, start, end, duration: step.duration, stagger: step.stagger, batch, color: step.color };
}

/** Validate a spec and compile the selected generation; object metadata never selects it. */
export function compileMotion(
  spec: MotionSpec,
  cells: Map<string, MotionCell>,
  accent: string = DEFAULT_ACCENT,
  generation: MotionVersion = 1,
): MotionAnalysis {
  const findings = motionFindings();
  const parsed = isJsonObject(spec) ? parseSpec(spec, generation, findings.addError) : null;
  if (!isJsonObject(spec)) reportInvalidBody(spec, findings.addError);
  if (!parsed || findings.failed) return { spec, compiled: null, errors: findings.errors };
  return compileTimeline(parsed, cells, accent, findings, generation);
}

type MotionFindings = ReturnType<typeof motionFindings>;

function compileTimeline(
  spec: MotionSpec, cells: Map<string, MotionCell>, accent: string, findings: MotionFindings, version: MotionVersion,
): MotionAnalysis {
  const steps = resolveSteps(spec, cells, findings.addError, MOTION_COLOR.test(accent) ? accent : DEFAULT_ACCENT, version);
  if (findings.failed) return { spec, compiled: null, errors: findings.errors };
  return version === 1 ? compileLegacy(spec, cells, steps, findings) : compileEnhanced(spec, cells, steps, findings);
}

function compileLegacy(spec: MotionSpec, cells: Map<string, MotionCell>, steps: ResolvedStep[], findings: MotionFindings): MotionAnalysis {
  const { errors, addError } = findings;
  // A first entrance starts hidden; other effects start from the authored opacity.
  const tracks = new Map<string, CellTracks>();
  const series = new Map<string, OpacitySeries>();
  for (const [id, firstEffect] of firstCellEffects(steps)) {
    const opacity = ENTRANCES.has(firstEffect) ? 0 : authoredOpacity(cells.get(id)!.style);
    tracks.set(id, { opacity: new Track(opacity) });
    series.set(id, new OpacitySeries(opacity));
  }

  const dots: MotionDot[] = [];
  const anchors: FrameAnchor[] = [];
  const schedule: ScheduledStep[] = [];
  const drawInEdges = new Set<string>();
  let time = 0;
  for (const [i, batch] of batches(steps).entries()) {
    const batchNumber = i + 1;
    const { events, span } = batchEvents(batch, time, tracks, addError);
    for (const step of batch) schedule.push(scheduleEntry(step, time, time + stepSpan(step), batchNumber));
    let visual = false;
    const invalid = new Set<string>();
    // Evaluate the whole batch against its starting state before mutating any track.
    for (const [id, event] of events) {
      const outcome = visualEvent(id, event, parentVisibility(id, cells, events, tracks), addError);
      if (outcome === null) invalid.add(id);
      else if (outcome) visual = true;
    }
    for (const [id, event] of events) {
      if (invalid.has(id)) continue;
      const { step, start: s, opacity: from } = event;
      const cell = tracks.get(id)!;
      const d = step.duration;
      const { to, end } = opacityChange(event);
      if (from !== to) series.get(id)!.add({ start: s, end, from, to, ease: opacityEase(step.effect), batch: batchNumber });
      switch (step.effect) {
        case "fadeIn":
          cell.opacity.tween(s, s + d, cell.opacity.current, 1, EASE.out);
          break;
        case "fadeOut":
          cell.opacity.tween(s, s + d, cell.opacity.current, 0, EASE.in);
          break;
        case "dim":
          cell.opacity.tween(s, s + d, cell.opacity.current, step.value, EASE.inOut);
          break;
        case "popIn":
          cell.transform ??= new Track(IDENTITY);
          cell.opacity.tween(s, s + d * 0.6, 0, 1, EASE.out);
          cell.transform.tween(s, s + d, transformValue(0, 0, MOTION_RANGES.scale.default), IDENTITY, EASE.back);
          break;
        case "slideIn": {
          const [dx, dy] = slideOffset(step.direction);
          cell.transform ??= new Track(IDENTITY);
          cell.opacity.tween(s, s + d, 0, 1, EASE.out);
          cell.transform.tween(s, s + d, transformValue(dx, dy, 1), IDENTITY, EASE.out);
          break;
        }
        case "drawIn":
          cell.line ??= new Track(1);
          cell.decor ??= new Track(0);
          drawInEdges.add(id);
          cell.opacity.jump(s, 1);
          cell.line.tween(s, s + d * 0.8, 1, 0, EASE.inOut);
          cell.decor.tween(s + d * 0.7, s + d, 0, 1, EASE.out);
          break;
        case "highlight": {
          const glow = `drop-shadow(0px 0px ${MOTION_RANGES.glowRadius.default}px ${step.color})`;
          cell.filter ??= new Track(NO_GLOW);
          cell.filter.tween(s, s + d * 0.4, NO_GLOW, glow, EASE.out);
          cell.filter.tween(s + d * 0.4, s + d, glow, NO_GLOW, EASE.inOut);
          if (cells.get(id)!.kind === "vertex") {
            cell.transform ??= new Track(IDENTITY);
            cell.transform.tween(s, s + d * 0.4, IDENTITY, transformValue(0, 0, 1.04), EASE.out);
            cell.transform.tween(s + d * 0.4, s + d, transformValue(0, 0, 1.04), IDENTITY, EASE.inOut);
          }
          break;
        }
        case "travel":
          dots.push({ cellId: id, start: s, duration: d, color: step.color });
          break;
      }
    }
    time += span;
    if (visual) anchors.push({ time, label: frameLabel(batch), batch: batchNumber, steps: batch });
  }
  checkLength(time, addError);
  if (anchors.length === 0) addError(() => "motion sequence has no effective visual change");
  if (findings.failed) return { spec, compiled: null, errors };

  const timeline = makeTimeline(spec, 1, schedule, cells, time);
  const css = compileTrackCss(tracks, timeline.durationMs, timeline.loop);
  return { spec, errors, compiled: completeMotion(timeline, series, anchors, css, drawInEdges, dots) };
}

function checkLength(time: number, addError: AddMotionError): void {
  if (time > MAX_TOTAL_MS) addError(() => `motion sequence lasts ${Math.round(time)} ms (maximum ${MAX_TOTAL_MS} ms)`);
}

function completeMotion(
  timeline: Timeline, series: Map<string, OpacitySeries>, anchors: FrameAnchor[], css: string, draw: Set<string>, dots: MotionDot[] = [],
): CompiledMotion {
  const { loop, durationMs, sequenceMs } = timeline;
  timelineOpacity.set(timeline, series);
  return {
    loop, durationMs, sequenceMs, css, dots, timeline,
    targetCellIds: [...series.keys()], drawInEdgeIds: [...draw],
    visualEnds: anchors.map(({ time, label }) => ({ time, label })),
    frames: frameView(anchors, timeline, series),
  };
}

function firstCellEffects(steps: ResolvedStep[]): Map<string, MotionEffect> {
  const effects = new Map<string, MotionEffect>();
  for (const step of steps) {
    for (const id of step.cells) {
      if (!effects.has(id)) effects.set(id, step.effect);
    }
  }
  return effects;
}

function compileTrackCss(tracks: Map<string, CellTracks>, durationMs: number, loop: boolean): string {
  const iteration = loop ? "infinite" : "1";
  const rules: string[] = [];
  const reduced: string[] = [];
  let counter = 0;
  const animate = (selector: string, entries: [string, Track][], extra = ""): void => {
    const live = entries.filter(([, track]) => track.animated);
    if (live.length === 0) return;
    const names: string[] = [];
    const finals: string[] = [];
    for (const [property, track] of live) {
      track.finish(durationMs);
      const name = `drawme-motion-${++counter}`;
      rules.push(keyframes(name, property, track, durationMs));
      names.push(`${name} ${durationMs}ms linear 0ms ${iteration} normal both`);
      finals.push(`${property}: ${formatValue(track.current)} !important;`);
    }
    rules.push(`${selector} { animation: ${names.join(", ")};${extra} }`);
    reduced.push(`  ${selector} { animation: none !important; ${finals.join(" ")} }`);
  };
  for (const [id, cell] of tracks) {
    const group = groupSelector(id);
    const groupTracks: [string, Track][] = [["opacity", cell.opacity]];
    if (cell.transform) groupTracks.push(["transform", cell.transform]);
    if (cell.filter) groupTracks.push(["filter", cell.filter]);
    animate(group, groupTracks, cell.transform ? " transform-box: fill-box; transform-origin: center;" : "");
    if (cell.line) animate(`${group} [data-drawme-line]`, [["stroke-dashoffset", cell.line]], " stroke-dasharray: 1 1;");
    if (cell.decor) animate(`${group} [data-drawme-decor]`, [["opacity", cell.decor]]);
  }
  reduced.push("  [data-drawme-dot] { display: none !important; }");
  rules.push(`@media (prefers-reduced-motion: reduce) {\n${reduced.join("\n")}\n}`);

  return rules.join("\n");
}

// --- Enhanced actual-time compiler ---

interface CellEvent {
  id: string;
  order: number;
  start: number;
  end: number;
  scheduled: ScheduledStep;
}

function enhancedSchedule(steps: ResolvedStep[], addError: AddMotionError) {
  const schedule: ScheduledStep[] = [];
  const ends = new Map<number, number>();
  const targets = new Set<string>();
  let time = 0;
  let batch = 0;
  let previousStart = 0;
  for (const step of steps) {
    if (!step.parallel) {
      batch++;
      targets.clear();
    }
    const start = Math.max(0, (step.parallel ? previousStart : time) + (step.original.delay ?? MOTION_RANGES.delay.default));
    const end = start + step.stagger * Math.max(0, step.cells.length - 1) + step.duration;
    schedule.push(scheduleEntry(step, start, end, batch));
    ends.set(batch, Math.max(ends.get(batch) ?? 0, end));
    previousStart = start;
    time = Math.max(time, end);
    for (const id of step.cells) {
      if (targets.has(id)) addError(() => `motion step ${step.number} (${step.effect}) targets '${id}' again in the same parallel group`);
      targets.add(id);
    }
  }
  checkLength(time, addError);
  return { schedule, ends, time };
}

function enhancedEvents(schedule: ScheduledStep[]): CellEvent[] {
  const events: CellEvent[] = [];
  for (const scheduled of schedule) {
    for (const [order, id] of (scheduled.step.cells ?? []).entries()) {
      const start = scheduled.start + order * scheduled.stagger;
      events.push({ id, order, start, end: start + scheduled.duration, scheduled });
    }
  }
  events.sort((a, b) => a.start - b.start || a.scheduled.index - b.scheduled.index || a.order - b.order);
  return events;
}

function enhancedOpacity(event: CellEvent, from: number, authored: number): OpacityChange {
  const { step, duration, batch } = event.scheduled;
  let { start, end } = event;
  let to = from;
  if (ENTRANCES.has(step.effect)) to = authored;
  if (EXITS.has(step.effect)) to = 0;
  if (step.effect === "dim") to = step.value ?? MOTION_RANGES.value.default;
  if (step.effect === "drawIn") end = start;
  if (step.effect === "erase") start = end;
  if (step.effect === "popIn") end = start + duration * 0.6;
  if (step.effect === "popOut") start += duration * 0.4;
  return { start, end, from, to, ease: step.ease ?? opacityEase(step.effect), batch };
}

function eventError(event: CellEvent, addError: AddMotionError, problem: string): void {
  const { index, step } = event.scheduled;
  addError(() => `motion step ${index} (${step.effect}) targets '${event.id}', ${problem}`);
}

function enhancedStateError(step: MotionStep, opacity: number, authored: number, held: boolean): string | undefined {
  const effect = step.effect;
  if (ENTRANCES.has(effect) && opacity > 0 && (effect !== "fadeIn" || opacity >= authored)) {
    return "which is already visible; fade it out first or use highlight";
  }
  if (held && (EXITS.has(effect) || effect === "highlight" || (effect === "dim" && step.value === 0))) {
    return "which is still emphasized; release it first";
  }
  if (effect === "release" && !held) return "which is not held by a sustained highlight";
  if (!ENTRANCES.has(effect) && opacity === 0) return "which is hidden at that point; reveal it first";
  return undefined;
}

interface EnhancedCell {
  opacity: OpacitySeries;
  authored: number;
  occupiedUntil: number;
  held: boolean;
}

function enhancedStates(events: CellEvent[], cells: Map<string, MotionCell>, addError: AddMotionError): Map<string, EnhancedCell> {
  const states = new Map<string, EnhancedCell>();
  for (const event of events) {
    const { id, start, end, scheduled: { step } } = event;
    let state = states.get(id);
    if (!state) {
      const authored = authoredOpacity(cells.get(id)!.style);
      state = { authored, opacity: new OpacitySeries(ENTRANCES.has(step.effect) ? 0 : authored), occupiedUntil: 0, held: false };
      states.set(id, state);
    }
    if (start < state.occupiedUntil) {
      eventError(event, addError, "which overlaps another effect on that cell");
      continue;
    }
    state.occupiedUntil = end;
    const from = state.opacity.final;
    const problem = enhancedStateError(step, from, state.authored, state.held);
    if (problem) {
      eventError(event, addError, problem);
      continue;
    }
    if (step.effect === "highlight" && step.sustain) state.held = true;
    if (step.effect === "release") state.held = false;
    const change = enhancedOpacity(event, from, state.authored);
    if (from !== change.to) state.opacity.add(change);
  }
  return states;
}

function visibleAncestors(event: CellEvent, cells: Map<string, MotionCell>, states: Map<string, EnhancedCell>): boolean {
  if (cells.get(event.id)?.transparentLayerAncestor) return false;
  const seen = new Set([event.id]);
  for (let id = cells.get(event.id)?.parent; id && !seen.has(id); id = cells.get(id)?.parent) {
    seen.add(id);
    const parent = cells.get(id);
    const series = states.get(id)?.opacity;
    if (parent?.visible === false) return false;
    if (series ? !series.visibleDuring(event.start, event.end) : authoredOpacity(parent?.style ?? null) === 0) return false;
  }
  return true;
}

function validateVisualWindows(events: CellEvent[], cells: Map<string, MotionCell>, states: Map<string, EnhancedCell>, addError: AddMotionError) {
  const visual = new Set<number>();
  for (const event of events) {
    const { id, start, scheduled: { batch, step } } = event;
    if (!visibleAncestors(event, cells, states)) {
      eventError(event, addError, "hidden by an ancestor during the effect; reveal the container first and keep it visible");
      continue;
    }
    const state = states.get(id)!;
    const from = state.opacity.at(start, true);
    const { to } = enhancedOpacity(event, from, state.authored);
    if (from !== to || step.effect === "highlight" || step.effect === "release" || step.effect === "travel") visual.add(batch);
  }
  return visual;
}

function compileEnhanced(spec: MotionSpec, cells: Map<string, MotionCell>, steps: ResolvedStep[], findings: MotionFindings): MotionAnalysis {
  const { errors, addError } = findings;
  const { schedule, ends, time } = enhancedSchedule(steps, addError);
  if (findings.failed) return { spec, compiled: null, errors };
  const timeline = makeTimeline(spec, 2, schedule, cells, time);
  const events = enhancedEvents(schedule);
  const states = enhancedStates(events, cells, addError);
  if (findings.failed) return { spec, compiled: null, errors };
  const visual = validateVisualWindows(events, cells, states, addError);
  if (visual.size === 0 && !findings.failed) addError(() => "motion sequence has no effective visual change");
  if (findings.failed) return { spec, compiled: null, errors };

  const anchors: FrameAnchor[] = [];
  for (const [i, batchSteps] of batches(steps).entries()) {
    const batch = i + 1;
    if (visual.has(batch)) anchors.push({ batch, steps: batchSteps, label: frameLabel(batchSteps), time: ends.get(batch)! });
  }
  const series = new Map([...states].map(([id, state]) => [id, state.opacity]));
  const drawInEdges = new Set<string>();
  for (const { id, scheduled: { step } } of events) {
    if (step.effect === "drawIn" || step.effect === "erase") drawInEdges.add(id);
  }
  const css = enhancedTrackCss(timeline, events, series);
  return { spec, errors, compiled: completeMotion(timeline, series, anchors, css, drawInEdges) };
}

/** Percent keyframe selector for enhanced layers, without rounding away short events. */
export function motionPercent(time: number, total: number): string {
  return `${(time / total) * 100}%`;
}

/** Append-only track for nonoverlapping enhanced events. Reduced motion keeps a separate final value. */
class EnhancedTrack {
  readonly points: KeyPoint[];
  constructor(initial: Value) { this.points = [{ t: 0, v: initial }]; }

  private set(t: number, v: Value): void {
    const last = this.points.at(-1)!;
    if (last.v === v) return;
    if (last.t === t) {
      if (t === 0) last.v = v;
      else {
        // Two different values at an exact handoff are not two CSS keyframes.
        // Keep the preceding segment's endpoint imperceptibly before the handoff.
        const previous = this.points.at(-2)!;
        last.t = Math.max(previous.t, t - Math.min(EPSILON_MS, (t - previous.t) * 1e-6));
        this.points.push({ t, v });
      }
    } else {
      last.ease = "steps(1, end)";
      this.points.push({ t, v });
    }
  }

  tween(start: number, end: number, from: Value, to: Value, ease: Curve): void {
    this.set(start, from);
    if (start === end) {
      this.set(start, to);
      return;
    }
    const last = this.points.at(-1)!;
    if (last.t < start) this.points.push({ t: start, v: from });
    this.points.at(-1)!.ease = easeCss(ease);
    this.points.push({ t: end, v: to });
  }

  /** Retain the real 0% value while showing immediately at the first event (draw-in at t=0). */
  startWithJump(to: Value, until: number): void {
    this.points[0].ease = "step-start";
    this.points.push({ t: until, v: to });
  }

  finish(timeline: Timeline, reset: "tween" | "start" | "end" = "tween"): void {
    const { durationMs, fadeMs } = timeline;
    const initial = this.points[0].v;
    const final = this.points.at(-1)!.v;
    const tail = loopFadeStart(timeline);
    if (fadeMs > 0 && initial !== final) {
      if (reset === "start") this.set(tail, initial);
      else if (reset === "end") this.set(durationMs, initial);
      else this.tween(tail, durationMs, final, initial, "easeInOut");
    }
    if (this.points.at(-1)!.t < durationMs) this.points.push({ t: durationMs, v: this.points.at(-1)!.v });
  }
}

function enhanceTransforms(events: CellEvent[], effects: ReadonlySet<MotionEffect>): Map<string, EnhancedTrack> {
  const tracks = new Map<string, EnhancedTrack>();
  for (const { id, start, end, scheduled: { step } } of events) {
    const entrance = ENTRANCES.has(step.effect);
    if (effects.has(step.effect)) {
      const offset = stepTransform(step, entrance);
      const track = tracks.get(id) ?? new EnhancedTrack(IDENTITY);
      const ease = step.ease ?? (step.effect === "popIn" ? "back" : opacityEase(step.effect));
      track.tween(start, end, entrance ? offset : IDENTITY, entrance ? IDENTITY : offset, ease);
      tracks.set(id, track);
    } else if (entrance) {
      tracks.get(id)?.tween(start, start, IDENTITY, IDENTITY, "linear");
    }
  }
  return tracks;
}

function stepTransform(step: MotionStep, entrance: boolean): string {
  if (POPS.has(step.effect)) return transformValue(0, 0, step.scale ?? MOTION_RANGES.scale.default);
  const distance = step.distance ?? MOTION_RANGES.distance.default;
  const [dx, dy] = slideOffset(step.direction ?? DEFAULT_DIRECTION, entrance ? distance : -distance);
  return transformValue(dx, dy, 1);
}

function popSelector(id: string, tag: "g" | "div"): string {
  return `${tag}[data-drawme-pop-for=${cssString(id)}]`;
}

function enhancedTrackCss(timeline: Timeline, events: CellEvent[], series: Map<string, OpacitySeries>): string {
  const rules: string[] = [];
  const reduced: string[] = [];
  const slides = enhanceTransforms(events, SLIDES);
  const pops = enhanceTransforms(events, POPS);
  const iteration = timeline.loop ? "infinite" : "1";
  let counter = 0;
  for (const [id, opacity] of series) {
    const names: string[] = [];
    const finals: string[] = [];
    const animate = (property: string, track: EnhancedTrack, final: Value) => {
      if (track.points.every((point) => point.v === track.points[0].v) && track.points[0].v === final) return;
      const name = `drawme-motion-${++counter}`;
      rules.push(enhancedKeyframes(name, property, track, timeline.durationMs));
      names.push(`${name} ${timeline.durationMs}ms linear 0ms ${iteration} normal both`);
      finals.push(`${property}: ${final} !important;`);
    };
    const emit = (...targets: [selector: string, extra?: string][]) => {
      if (!names.length) return;
      for (const [selector, extra = ""] of targets) {
        rules.push(`${selector} { animation: ${names.join(", ")};${extra} }`);
        reduced.push(`  ${selector} { animation: none !important; ${finals.join(" ")} }`);
      }
      names.length = 0;
      finals.length = 0;
    };
    if (opacity.changes.length) {
      const base = opacity.paintBase(authoredOpacity(timeline.cells.get(id)!.style));
      const track = new EnhancedTrack(opacity.initial / base);
      for (const [i, change] of opacity.changes.entries()) {
        if (change.end === 0) track.startWithJump(change.to / base, opacity.changes[i + 1]?.start ?? timeline.sequenceMs);
        else track.tween(change.start, change.end, change.from / base, change.to / base, change.ease);
      }
      track.finish(timeline);
      animate("opacity", track, opacity.final / base);
    }
    const animateTransform = (track: EnhancedTrack | undefined) => {
      if (!track) return;
      const hidden = opacity.final === 0 ? "start" : "tween";
      track.finish(timeline, opacity.initial === 0 ? "end" : hidden);
      animate("transform", track, IDENTITY);
    };
    animateTransform(slides.get(id));
    emit([groupSelector(id)]);
    animateTransform(pops.get(id));
    emit([popSelector(id, "g"), " transform-box: fill-box; transform-origin: center;"],
      [popSelector(id, "div"), " transform-box: border-box; transform-origin: center;"]);
  }
  if (reduced.length > 0) rules.push(`@media (prefers-reduced-motion: reduce) {\n${reduced.join("\n")}\n}`);
  return rules.join("\n");
}

function enhancedKeyframes(name: string, property: string, track: EnhancedTrack, total: number): string {
  const lines = track.points.map(({ t, v, ease }) => {
    const timing = ease ? ` animation-timing-function: ${ease};` : "";
    return `  ${motionPercent(t, total)} { ${property}: ${v};${timing} }`;
  });
  return `@keyframes ${name} {\n${lines.join("\n")}\n}`;
}

// --- Storage on the page root cell ---

function rootCellElement(model: DomEl): DomEl | null {
  const root = firstByTag(model, "root");
  if (!root) return null;
  return elemChildren(root).find((child) => attr(child, "id") === "0") ?? null;
}

/** The stored motion JSON of a page, or null. */
export function readStoredMotion(model: DomEl): string | null {
  const cell = rootCellElement(model);
  return cell ? attr(cell, MOTION_ATTRIBUTE) : null;
}

/**
 * Store motion JSON on the page root cell, wrapping a plain `<mxCell id="0"/>`
 * in a `UserObject` (draw.io's form for a root cell with custom properties).
 */
export function storeMotion(model: DomEl, json: string): void {
  const cell = rootCellElement(model);
  if (!cell) throw new Error("page has no root cell id=\"0\"");
  if (cell.tagName === "UserObject" || cell.tagName === "object") {
    cell.setAttribute(MOTION_ATTRIBUTE, json);
    return;
  }
  const node = cell as unknown as {
    ownerDocument: { createElement(tag: string): DomEl };
    parentNode: { replaceChild(next: unknown, old: unknown): void };
    attributes: { length: number; [i: number]: { name: string; value: string } };
  };
  const doc = node.ownerDocument;
  const wrapper = doc.createElement("UserObject");
  wrapper.setAttribute("label", "");
  wrapper.setAttribute(MOTION_ATTRIBUTE, json);
  wrapper.setAttribute("id", "0");
  const inner = doc.createElement("mxCell");
  for (const { name, value } of Array.from(node.attributes)) {
    if (name !== "id") inner.setAttribute(name, value);
  }
  (wrapper as unknown as { appendChild(child: unknown): void }).appendChild(inner);
  node.parentNode.replaceChild(wrapper, cell);
}

/** True when a page background color is dark (a Dark theme page). */
export function isDarkBackground(color: string | null): boolean {
  const match = /^#([0-9a-fA-F]{6})$/.exec(color ?? "");
  if (!match) return false;
  const value = Number.parseInt(match[1], 16);
  const channel = (shift: number): number => ((value >> shift) & 0xff) / 255;
  return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0) < 0.4;
}

/** Pick a 1-based page from a parsed `.drawio` document. */
export function selectPage(root: DomEl, pageIndex = 1): { diagram: DomEl; model: DomEl; name: string } {
  if (!Number.isInteger(pageIndex) || pageIndex < 1) throw new Error("pageIndex must be a positive 1-based integer");
  const pageList = childrenByTag(root, "diagram");
  const pages = pageList.length > 0 ? pageList : [root];
  const diagram = pages[pageIndex - 1];
  if (!diagram) throw new Error(`pageIndex ${pageIndex} is out of range (diagram has ${pages.length} page(s))`);
  const model = graphModel(diagram);
  if (!model) throw new Error("compressed or missing page model cannot be animated; save the diagram uncompressed");
  return { diagram, model, name: attr(diagram, "name") ?? "?" };
}

/** Parse and compile stored motion. With a sink, emit each error synchronously instead of returning it. */
export function analyzeStoredMotion(model: DomEl, emit?: MotionFinding): MotionAnalysis | null {
  const raw = readStoredMotion(model);
  if (raw === null || raw.trim() === "") return null;
  const findings = motionFindings(emit);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    findings.addError(() => `stored motion contains malformed JSON: ${(error as Error).message}`);
    return { spec: null, compiled: null, errors: findings.errors };
  }
  const decoded = decodeStoredMotion(parsed);
  if (!decoded) {
    reportInvalidBody(parsed, findings.addError);
    return { spec: null, compiled: null, errors: findings.errors };
  }
  const spec = parseSpec(decoded.body, decoded.version, findings.addError);
  if (!spec || findings.failed) return { spec, compiled: null, errors: findings.errors };
  return compileTimeline(spec, motionCells(model), themeAccent(model), findings, decoded.version);
}

/** Default motion accent for a page: the Dark preset accent on a dark background, else the Light one. */
export function themeAccent(model: DomEl): string {
  return isDarkBackground(attr(model, "background")) ? DEFAULT_DARK_ACCENT : DEFAULT_ACCENT;
}

// --- SVG injection ---

function linePath(group: DomEl): DomEl | null {
  return walkElements(group).find((element) => element.tagName === "path" && attr(element, "fill") === "none") ?? null;
}

type Parented = DomEl & { parentNode: Parented | null };

/** Mark everything in an edge group except the line path (arrowheads, label) as decoration. */
function markDecor(group: DomEl, line: DomEl): void {
  let current = line as Parented;
  while (current !== (group as Parented) && current.parentNode) {
    const parent = current.parentNode;
    for (const sibling of elemChildren(parent)) {
      if (sibling !== current) sibling.setAttribute("data-drawme-decor", "1"); // NOSONAR: xmldom XML elements have no browser dataset API.
    }
    current = parent;
  }
}

function keyTimes(times: number[], total: number): string {
  return times.map((t) => String(Math.min(1, Math.max(0, round(t / total))))).join(";");
}

function appendDot(doc: XmlDocument, group: DomEl, path: string, dot: MotionDot, motion: CompiledMotion): void {
  const total = motion.durationMs;
  const { start, duration } = dot;
  const end = start + duration;
  const fade = Math.min(150, duration * 0.15);
  const repeat = motion.loop ? "indefinite" : "1";
  const circle = doc.createElementNS(SVG_NS, "circle");
  circle.setAttribute("r", "5");
  circle.setAttribute("fill", dot.color);
  circle.setAttribute("stroke", "#ffffff");
  circle.setAttribute("stroke-width", "1.5");
  circle.setAttribute("opacity", "0");
  circle.setAttribute("data-drawme-dot", "1"); // NOSONAR: xmldom XML elements have no browser dataset API.
  const travel = doc.createElementNS(SVG_NS, "animateMotion");
  travel.setAttribute("path", path);
  travel.setAttribute("dur", `${total}ms`);
  travel.setAttribute("repeatCount", repeat);
  travel.setAttribute("fill", "freeze");
  travel.setAttribute("calcMode", "linear");
  travel.setAttribute("keyPoints", "0;0;1;1");
  travel.setAttribute("keyTimes", keyTimes([0, start, end, total], total));
  const opacity = doc.createElementNS(SVG_NS, "animate");
  opacity.setAttribute("attributeName", "opacity");
  opacity.setAttribute("dur", `${total}ms`);
  opacity.setAttribute("repeatCount", repeat);
  opacity.setAttribute("fill", "freeze");
  opacity.setAttribute("calcMode", "linear");
  opacity.setAttribute("values", "0;0;1;1;0;0");
  opacity.setAttribute("keyTimes", keyTimes([0, start, start + fade, end - fade, end, total], total));
  circle.appendChild(travel);
  circle.appendChild(opacity);
  (group as unknown as { appendChild(node: unknown): void }).appendChild(circle);
}

function motionSvgGroups(root: DomEl, version: MotionVersion): Map<string, DomEl> {
  const groups = new Map<string, DomEl>();
  for (const element of walkElements(root)) {
    if (version === 2 && element.tagName !== "g") continue;
    const id = attr(element, "data-cell-id");
    if (id !== null && !groups.has(id)) groups.set(id, element);
  }
  return groups;
}

function injectLegacy(doc: XmlDocument, groups: Map<string, DomEl>, motion: CompiledMotion): void {
  for (const id of motion.drawInEdgeIds) {
    const group = groups.get(id)!;
    const line = linePath(group);
    if (!line) throw new Error(`connector '${id}' has no line path in the SVG to draw in`);
    line.setAttribute("pathLength", "1");
    line.setAttribute("data-drawme-line", "1"); // NOSONAR: xmldom XML elements have no browser dataset API.
    markDecor(group, line);
  }
  for (const dot of motion.dots) {
    const group = groups.get(dot.cellId)!;
    const line = linePath(group);
    const d = line ? attr(line, "d") : null;
    if (!d) throw new Error(`connector '${dot.cellId}' has no line path in the SVG for a travelling dot`);
    appendDot(doc, group, d, dot, motion);
  }
}

const NON_PAINT = new Set(["defs", "mask", "clipPath", "marker", "style", "title", "desc"]);
const LABEL_TAGS = new Set(["text", "foreignObject", "switch"]);
const TRANSPARENT = new Set(["none", "transparent"]);

/** Draw.io nests cell groups; never collect another cell's artwork as part of this one. */
function* ownedPaint(group: DomEl, skipHidden = true): Iterable<DomEl> {
  const pending = elemChildren(group).reverse();
  while (pending.length) {
    const element = pending.pop()!;
    if (attr(element, "data-cell-id") !== null || NON_PAINT.has(element.tagName ?? "") || (skipHidden && isHiddenPaint(element))) continue;
    yield element;
    if (LABEL_TAGS.has(element.tagName ?? "")) continue;
    const children = elemChildren(element);
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
  }
}

function popPaintRuns(group: DomEl): DomEl[][] {
  const excluded = (node: DomEl) => attr(node, "data-cell-id") !== null
    || NON_PAINT.has(node.tagName ?? "") || LABEL_TAGS.has(node.tagName ?? "");
  const mixed = new WeakMap<DomEl, boolean>();
  const containsExclusions = (node: DomEl): boolean => {
    const cached = mixed.get(node);
    if (cached !== undefined) return cached;
    const result = excluded(node) || elemChildren(node).some(containsExclusions);
    mixed.set(node, result);
    return result;
  };
  const runs: DomEl[][] = [];
  const visit = (parent: DomEl) => {
    let run: DomEl[] | undefined;
    for (const child of elemChildren(parent)) {
      if (containsExclusions(child)) {
        run = undefined;
        if (!excluded(child)) visit(child);
      } else {
        if (!run) {
          run = [];
          runs.push(run);
        }
        run.push(child);
      }
    }
  };
  visit(group);
  return runs;
}

const SHAPE_PAINT = new Set(["rect", "circle", "ellipse", "path", "polygon", "polyline", "line"]);

function isPopShape(element: DomEl, group: DomEl): boolean {
  if (element.tagName === "image" || element.tagName === "use") return true;
  if (!SHAPE_PAINT.has(element.tagName ?? "")) return false;
  const fill = svgInherited(element, group, "fill") ?? "black";
  return hasPaintedStroke(element, group)
    || (element.tagName !== "line" && paintedColor(fill, svgInherited(element, group, "fill-opacity")));
}

function markPopPaint(element: DomEl | Element, id: string): void {
  element.setAttribute("data-drawme-pop-for", id); // NOSONAR: xmldom XML nodes do not have dataset.
}

function wrapPopPaint(doc: XmlDocument, id: string, run: DomEl[]): void {
  const wrapper = doc.createElementNS(SVG_NS, "g");
  markPopPaint(wrapper, id);
  const first = run[0] as unknown as Element;
  first.parentNode!.insertBefore(wrapper, first);
  for (const element of run) wrapper.appendChild(element as unknown as Element);
}

function popLabelPaint(doc: XmlDocument, id: string, label: DomEl): void {
  const html = label.tagName === "foreignObject" ? label : firstByTag(label, "foreignObject");
  const positioner = html && firstByTag(html, "div");
  const box = positioner && firstByTag(positioner, "div");
  if (!box) {
    wrapPopPaint(doc, id, [label]);
    return;
  }
  // Native draw.io's outer flex box positions the label within a page-size
  // foreignObject. Scale the inner box (which also paints the label background).
  markPopPaint(box, id);
  if (label !== html) {
    for (const alternative of elemChildren(label)) {
      if (alternative !== html) wrapPopPaint(doc, id, [alternative]);
    }
  }
}

function preparePopPaint(doc: XmlDocument, timeline: Timeline, groups: Map<string, DomEl>): void {
  const ids = new Set<string>();
  for (const { step } of timeline.steps) {
    if (POPS.has(step.effect)) for (const id of step.cells ?? []) ids.add(id);
  }
  for (const id of ids) {
    const group = groups.get(id)!;
    const paint = [...ownedPaint(group)];
    const labels = paint.filter((element) => LABEL_TAGS.has(element.tagName ?? ""));
    // Shape labels must not contribute to the pivot. If the label is itself
    // the only painted art, put the pop on that label instead of its hit area.
    if (!labels.length || paint.some((element) => isPopShape(element, group))) {
      for (const run of popPaintRuns(group)) wrapPopPaint(doc, id, run);
      continue;
    }
    for (const label of labels) popLabelPaint(doc, id, label);
  }
}

const PAINT_ALPHA = ["fill-opacity", "stroke-opacity", "opacity"] as const;

/** A dim value above the authored alpha needs brighter base paint, not a clamped CSS opacity > 1. */
function normalizeEnhancedPaint(motion: CompiledMotion, groups: Map<string, DomEl>): void {
  const series = timelineOpacity.get(motion.timeline);
  if (!series) return;
  for (const [id, opacity] of series) {
    const style = motion.timeline.cells.get(id)!.style;
    const authored = authoredOpacity(style);
    if (authored === 0 || authored === 1) continue;
    const base = opacity.paintBase(authored);
    if (base === authored) continue;
    const group = groups.get(id)!;
    for (const element of ownedPaint(group, false)) rescalePaint(element, authored, base);
  }
}

function rescalePaint(element: DomEl, authored: number, base: number): void {
  for (const key of PAINT_ALPHA) {
    const value = attr(element, key);
    if (value === null || value.trim() === "") continue;
    const alpha = Number(value);
    if (Number.isFinite(alpha) && alpha > 0 && alpha <= authored) element.setAttribute(key, String((alpha / authored) * base));
  }
}

export function svgPresentation(element: DomEl, name: string): string | null {
  const prefix = `${name}:`;
  for (const item of (attr(element, "style") ?? "").split(";")) {
    const text = item.trim();
    if (text.startsWith(prefix)) return text.slice(prefix.length).trim();
  }
  return attr(element, name);
}

export function svgInherited(element: DomEl, group: DomEl, key: string): string | null {
  for (let current: Parented | null = element as Parented; current; current = current.parentNode) {
    const value = svgPresentation(current, key);
    if (value !== null) return value;
    if (current === group) break;
  }
  return null;
}

function paintedColor(color: string | null, alpha: string | null): boolean {
  return color !== null && !TRANSPARENT.has(color) && (alpha === null || Number.parseFloat(alpha) > 0)
    && !/^#[\da-f]{3}0$|^#[\da-f]{6}00$/i.test(color) && !/^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/i.test(color);
}

function isHiddenPaint(element: DomEl): boolean {
  const opacity = svgPresentation(element, "opacity");
  return svgPresentation(element, "display") === "none" || svgPresentation(element, "visibility") === "hidden"
    || (opacity !== null && Number.parseFloat(opacity) === 0);
}

function hasPaintedStroke(element: DomEl, group: DomEl): boolean {
  const width = svgInherited(element, group, "stroke-width");
  return (width === null || Number.parseFloat(width) !== 0)
    && paintedColor(svgInherited(element, group, "stroke"), svgInherited(element, group, "stroke-opacity"));
}

const ELLIPSE_MARKERS = new Set(["oval", "sysMLPackCont"]);

function renderedEdgeParts(edge: MotionCell, group: DomEl, labels: DomEl[]): EdgeParts {
  const shafts: DomEl[] = [];
  const decor: DomEl[] = [];
  const startArrow = styleValue(edge.style, "startArrow") ?? "none";
  const endArrow = styleValue(edge.style, "endArrow") ?? "";
  const elliptical = ELLIPSE_MARKERS.has(startArrow) || ELLIPSE_MARKERS.has(endArrow);
  for (const element of ownedPaint(group)) {
    if (LABEL_TAGS.has(element.tagName ?? "")) {
      labels.push(element);
      continue;
    }
    const path = element.tagName === "path" && Boolean(attr(element, "d"));
    const marker = attr(element, "pointer-events") === "all";
    if (!path && !(elliptical && marker && element.tagName === "ellipse")) continue;
    const fill = svgInherited(element, group, "fill") ?? "black";
    const hasStroke = hasPaintedStroke(element, group);
    // Draw.io marks its unfilled open-arrow markers as pointer-events=all,
    // unlike the painted shaft (stroke) and transparent interaction path.
    if (path && hasStroke && fill === "none" && !marker) shafts.push(element);
    else if (hasStroke || paintedColor(fill, svgInherited(element, group, "fill-opacity"))) decor.push(element);
  }
  // Native draw.io paints the source before the target. SysML containment
  // paints two primitives per terminal (crosshair path and ellipse).
  const sourceCount = Number(startArrow !== "none" && startArrow !== "") + Number(startArrow === "sysMLPackCont");
  return { shafts, sourceDecor: decor.slice(0, sourceCount), targetDecor: decor.slice(sourceCount), labels };
}

const PATH_TOKEN = /[a-zA-Z]|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/g;
const DRAWIO_PATH_COMMANDS = new Set(["M", "L", "Q", "C", "S", "T", "A"]);

/** Only needed for disambiguating split draw.io shafts (absolute path commands). */
function shaftEndpoints(path: DomEl): { first: number[]; last: number[] } | null {
  const tokens = attr(path, "d")?.match(PATH_TOKEN);
  if (!tokens || tokens.length < 6 || tokens[0] !== "M") return null;
  const first = tokens.slice(1, 3).map(Number);
  const last = tokens.slice(-2).map(Number);
  if (![...first, ...last].every(Number.isFinite)) return null;
  // A second move or relative command cannot certify one continuous exported shaft.
  if (tokens.slice(1).some((token) => !Number.isFinite(Number(token)) && (token === "M" || !DRAWIO_PATH_COMMANDS.has(token)))) return null;
  return { first, last };
}

function localTransforms(path: DomEl, group: DomEl): string {
  const transforms: string[] = [];
  for (let node = path as Parented; node && node !== group; node = node.parentNode!) {
    const value = attr(node, "transform");
    if (value) transforms.push(value);
  }
  return transforms.join("\n");
}

function contiguousShafts(shafts: DomEl[], group: DomEl): boolean {
  if (shafts.length < 2) return true;
  const coords = shafts.map(shaftEndpoints);
  const transform = localTransforms(shafts[0], group);
  return shafts.slice(1).every((shaft, i) => {
    const a = coords[i]?.last;
    const b = coords[i + 1]?.first;
    return a && b && localTransforms(shaft, group) === transform && Math.hypot(a[0] - b[0], a[1] - b[1]) <= 0.05;
  });
}

function originalEdgeParts(model: DomEl, motion: CompiledMotion, groups: Map<string, DomEl>): LayerContext["parts"] {
  const labels = new Map<string, DomEl[]>();
  const { ids } = collectCellsWithIds(firstByTag(model, "root"));
  for (const [id, cell] of ids) {
    const parent = attr(cell, "parent");
    const group = groups.get(id);
    if (!parent || !group || !isEdgeLabel(cell, ids)) continue;
    const parts = labels.get(parent) ?? [];
    parts.push(group);
    labels.set(parent, parts);
  }
  const original = new Map<string, EdgeParts | string>();
  for (const [id, edge] of motion.timeline.cells) {
    if (edge.kind !== "edge") continue;
    const group = groups.get(id);
    if (!group) continue;
    const parts = renderedEdgeParts(edge, group, labels.get(id) ?? []);
    if (!parts.shafts.length) original.set(id, `connector '${id}' has no painted line path in the SVG`);
    else if (!contiguousShafts(parts.shafts, group)) original.set(id, `connector '${id}' has ambiguous painted line paths in the SVG`);
    else original.set(id, parts);
  }
  return (id) => {
    const parts = original.get(id);
    if (!parts || typeof parts === "string") throw new Error(parts ?? `SVG is missing connector group '${id}'`);
    return parts;
  };
}

function svgIdAllocator(root: DomEl): () => string {
  const used = new Set(walkElements(root).map((element) => attr(element, "id")));
  let next = 0;
  return () => {
    let id: string;
    do { id = `drawme-motion-part-${++next}`; } while (used.has(id));
    used.add(id);
    return id;
  };
}

function reducedFlows(ids: string[], groups: Map<string, DomEl>, version: MotionVersion): string {
  if (!ids.length) return "";
  if (version === 1) {
    const rules = ids.map((id) => `  ${groupSelector(id)} * { animation: none !important; }`);
    return `\n@media (prefers-reduced-motion: reduce) {\n${rules.join("\n")}\n}`;
  }
  for (const id of ids) {
    const paths = [...ownedPaint(groups.get(id)!, false)].filter((element) => element.tagName === "path" && svgPresentation(element, "animation"));
    if (!paths.length) throw new Error(`draw.io did not preserve flow animation on the original paths of connector '${id}'`);
    for (const path of paths) path.setAttribute("data-drawme-native-flow", "1"); // NOSONAR: xmldom has no dataset API.
  }
  return "\n@media (prefers-reduced-motion: reduce) {\n  [data-drawme-native-flow] { animation: none !important; }\n}";
}

function svgDefs(doc: XmlDocument, root: DomEl): DomEl {
  const existing = walkElements(root).find((element) => element.tagName === "defs");
  if (existing) return existing;
  const defs = doc.createElementNS(SVG_NS, "defs");
  const rootNode = root as unknown as { firstChild: unknown; insertBefore(node: unknown, before: unknown): void };
  rootNode.insertBefore(defs, rootNode.firstChild);
  return defs as unknown as DomEl;
}

const LAYER_EFFECTS: ReadonlySet<MotionEffect> = new Set(["drawIn", "erase", "highlight", "release", "travel"]);

function verifyLayerParts(timeline: Timeline, parts: LayerContext["parts"]): void {
  for (const { step } of timeline.steps) {
    if (!LAYER_EFFECTS.has(step.effect)) continue;
    for (const id of step.cells ?? []) {
      if (timeline.cells.get(id)?.kind === "edge") parts(id);
    }
  }
}

/** Inject core tracks plus the selected SVG layers. Legacy continues to use its original emitter. */
export function injectMotion(
  svg: string, motion: CompiledMotion, flowEdgeIds: string[] = [], enhanced?: { model: DomEl; layers: readonly MotionLayer[] },
): string {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement as unknown as DomEl | null;
  if (root?.tagName !== "svg") throw new Error("draw.io output is not valid SVG");
  const version = motion.timeline.version;
  const groups = motionSvgGroups(root, version);
  const missing = motion.targetCellIds.filter((id) => !groups.has(id));
  if (missing.length > 0) {
    throw new Error(`SVG is missing animated cell group(s): ${missing.join(", ")}; do not use visible=0 on animated cells`);
  }
  verifyFlowGroups(flowEdgeIds, groups);
  if (version === 1) injectLegacy(doc, groups, motion);
  else {
    normalizeEnhancedPaint(motion, groups);
    preparePopPaint(doc, motion.timeline, groups);
  }
  const flow = reducedFlows(flowEdgeIds, groups, version);
  const defs = svgDefs(doc, root);
  const css = [motion.css + flow];
  if (version === 2) {
    if (enhanced?.layers.length) {
      const { model, layers } = enhanced;
      const parts = originalEdgeParts(model, motion, groups);
      verifyLayerParts(motion.timeline, parts);
      const context: LayerContext = {
        doc, root, defs, groups, model, motion, parts,
        addCss: (rule) => css.push(rule),
        freshId: svgIdAllocator(root),
      };
      for (const layer of layers) layer(context);
    } else if (motion.timeline.steps.some(({ step }) => LAYER_EFFECTS.has(step.effect))) {
      throw new Error("enhanced motion needs SVG layers to render reveal, emphasis and travel effects");
    }
  }
  const style = doc.createElementNS(SVG_NS, "style");
  style.setAttribute("type", "text/css");
  style.setAttribute("data-drawme-animation", "motion"); // NOSONAR: xmldom XML elements have no browser dataset API.
  style.appendChild(doc.createTextNode(css.join("\n")));
  (defs as unknown as { appendChild(node: unknown): void }).appendChild(style);
  return new XMLSerializer().serializeToString(doc);
}
