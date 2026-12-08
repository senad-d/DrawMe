import type { Element } from "@xmldom/xmldom";
import { type DomEl, attr, elemChildren, firstByTag } from "./dom";
import { type ContentBounds, type Point, addPointToBounds, collectCellsWithIds } from "./geometry";
import { SVG_NS, authoredOpacity, easeCss, easedFraction, motionPercent, styleValue, svgInherited } from "./motion";
import { ENTRANCES, EXITS, MOTION_RANGES, type Ease, type EdgeParts, type LayerContext, type MotionStep, type Timeline } from "./motion-contract";
import { walkElements } from "./svg-helpers";

const PROGRESS = "--drawme-connector-reveal";
const LABEL_ALPHA = "--drawme-connector-label-alpha";
const DEFAULT_EASE: Ease = "easeInOut";

interface CellWindow { step: MotionStep; start: number; end: number }
interface Span { start: number; end: number; from: number; to: number; ease: Ease }
interface Track { initial: number; spans: Span[]; reset?: "while-hidden" }
interface RevealSeries { reveal: Track; windows: CellWindow[] }

const seriesByTimeline = new WeakMap<Timeline, Map<string, RevealSeries>>();
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const isReveal = (step: MotionStep) => step.effect === "drawIn" || step.effect === "erase";

function revealWindows(tl: Timeline): Map<string, CellWindow[]> {
  const windows = new Map<string, CellWindow[]>();
  for (const { step } of tl.steps) {
    if (!isReveal(step)) continue;
    for (const id of step.cells ?? []) windows.set(id, []);
  }
  for (const { step, start, duration, stagger } of tl.steps) {
    for (const [i, id] of (step.cells ?? []).entries()) {
      const at = start + i * stagger;
      windows.get(id)?.push({ step, start: at, end: at + duration });
    }
  }
  // Steps are in base-start order, but a staggered cell may start later.
  for (const list of windows.values()) list.sort((a, b) => a.start - b.start);
  return windows;
}

function finalValue(track: Track): number {
  return track.spans.at(-1)?.to ?? track.initial;
}

function makeRevealTrack(tl: Timeline, windows: CellWindow[]): Track {
  const track: Track = { initial: tl.version === 1 || windows[0].step.effect === "drawIn" ? 0 : 1, spans: [], reset: "while-hidden" };
  for (const { step, start, end } of windows) {
    const ease = step.ease ?? DEFAULT_EASE;
    if (step.effect === "drawIn") {
      // Stored legacy SVG draws the shaft in the first 80% of the window.
      const arrival = tl.version === 1 ? start + (end - start) * 0.8 : end;
      track.spans.push({ start, end: arrival, from: 0, to: 1, ease });
    } else if (step.effect === "erase") {
      track.spans.push({ start, end, from: 1, to: 0, ease });
    } else if (tl.version === 2 && ENTRANCES.has(step.effect) && finalValue(track) === 0) {
      // A regular fade/pop/slide entrance restores the full connector, not an old mask.
      track.spans.push({ start, end: start, from: 1, to: 1, ease });
    }
  }
  return track;
}

function revealSeries(tl: Timeline): Map<string, RevealSeries> {
  const cached = seriesByTimeline.get(tl);
  if (cached) return cached;
  const series = new Map<string, RevealSeries>();
  for (const [id, windows] of revealWindows(tl)) series.set(id, { reveal: makeRevealTrack(tl, windows), windows });
  seriesByTimeline.set(tl, series);
  return series;
}

function resetSpan(tl: Timeline, track: Track): Span | null {
  const from = finalValue(track);
  if (!tl.loop || tl.fadeMs <= 0 || from === track.initial) return null;
  const tail = tl.durationMs - tl.fadeMs;
  if (track.reset === "while-hidden") {
    // The core opacity track fades the full connector. Re-arm its mask when
    // hidden instead of visibly drawing/erasing it during the loop fade.
    const time = from === 0 ? tail : tl.durationMs;
    return { start: time, end: time, from: track.initial, to: track.initial, ease: "linear" };
  }
  return { start: tail, end: tl.durationMs, from, to: track.initial, ease: DEFAULT_EASE };
}

function sample(span: Span, time: number): number {
  return span.from + (span.to - span.from) * easedFraction(span.ease, (time - span.start) / (span.end - span.start));
}

/** Exposed fraction of the painted route at absolute iteration time. */
export function revealAt(tl: Timeline, id: string, time: number): number {
  const track = revealSeries(tl).get(id)?.reveal;
  if (!track) return 1;
  let value = track.initial;
  for (const span of track.spans) {
    if (time < span.start) return value;
    if (time < span.end) return sample(span, time);
    value = span.to;
  }
  const reset = resetSpan(tl, track);
  if (!reset || time < reset.start || time === tl.sequenceMs) return value;
  return time < reset.end ? sample(reset, time) : reset.to;
}

interface PointInTime { time: number; value: number; timing?: string }

/** Hold between windows; use one keyframe at a shared draw/erase boundary. */
function keyPoints(tl: Timeline, track: Track): PointInTime[] {
  const points: PointInTime[] = [{ time: 0, value: track.initial }];
  const reset = resetSpan(tl, track);
  const spans = reset ? [...track.spans, reset] : track.spans;
  for (const { start, end, from, to, ease } of spans) {
    const last = points.at(-1)!;
    if (start > last.time) {
      last.timing = "step-end";
      points.push({ time: start, value: from });
    } else if (from !== last.value) {
      // A jump can share an instant with the preceding tween's endpoint.
      const previous = points.at(-2);
      if (previous) {
        last.time -= (start - previous.time) * 1e-6;
        last.timing = "step-end";
        points.push({ time: start, value: from });
      } else last.value = from;
    }
    if (end > start) {
      points.at(-1)!.timing = easeCss(ease);
      points.push({ time: end, value: to });
    }
  }
  if (points.at(-1)!.time < tl.durationMs) points.push({ time: tl.durationMs, value: points.at(-1)!.value });
  return points;
}

function addTrack(c: LayerContext, track: Track, property: string): string {
  const tl = c.motion.timeline;
  const id = c.freshId();
  const selector = `[data-drawme-reveal-track="${id}"]`;
  const frames = keyPoints(tl, track).map(({ time, value, timing }) => {
    const interpolation = timing ? ` animation-timing-function: ${timing};` : "";
    return `  ${motionPercent(time, tl.durationMs)} { ${property}: ${value};${interpolation} }`;
  });
  c.addCss(`${selector} { ${property}: ${finalValue(track)}; }
@keyframes ${id} {
${frames.join("\n")}
}
@media (prefers-reduced-motion: no-preference) {
  ${selector} { animation: ${id} ${tl.durationMs}ms linear ${tl.loop ? "infinite" : "1"} both; }
}`);
  return id;
}

// Draw.io emits connected M/L/Q/C paths, including rounded or curved bends.
// Recognize the other line and Bézier shorthands as well, but don't guess at missing paint.
const COORDINATES = new Map([["M", 2], ["L", 2], ["H", 1], ["V", 1], ["Q", 4], ["T", 2], ["C", 6], ["S", 4]]);
const PATH_TOKEN = /[\s,]*([a-zA-Z]|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/gy;
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const midpoint = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

type Curve = [Point, Point, Point, Point];

/** Measure via subdivision between the chord and control polygon bounds. */
function curveLength([a, b, c, d]: Curve, depth = 0): number {
  const chord = distance(a, d);
  const polygon = distance(a, b) + distance(b, c) + distance(c, d);
  if (depth === 8 || polygon - chord <= Math.max(1e-4, polygon * 1e-4)) return (chord + polygon) / 2;
  const ab = midpoint(a, b), bc = midpoint(b, c), cd = midpoint(c, d);
  const left = midpoint(ab, bc), right = midpoint(bc, cd);
  const center = midpoint(left, right);
  return curveLength([a, ab, left, center], depth + 1) + curveLength([center, right, cd, d], depth + 1);
}

function curveSegment(command: string, points: Point[], start: Point, reflection: Point): Point[] {
  if (command === "S" || command === "T") points.unshift(reflection);
  if (points.length !== 2) return points;
  // Elevate a quadratic to a cubic without changing its shape.
  const [control, end] = points;
  const third = (point: Point): Point => [control[0] + (point[0] - control[0]) / 3, control[1] + (point[1] - control[1]) / 3];
  return [third(start), third(end), end];
}

interface MeasuredPath { d: string; bounds: ContentBounds; length: number }

interface PathCommand { kind: string; relative: boolean; args: number[] }

function pathCommand(d: string, token: RegExp, last: PathCommand | undefined): PathCommand | null {
  const head = token.exec(d)?.[1];
  if (!head) return null;
  const number = Number(head);
  const implied = !Number.isNaN(number);
  const continuation = last?.kind === "M" ? "L" : last?.kind;
  const kind = implied ? continuation ?? "" : head.toUpperCase();
  const relative = implied ? last?.relative === true : kind !== head;
  const count = COORDINATES.get(kind);
  if (count === undefined || (kind === "M") !== !last) return null;
  const args = implied ? [number] : [];
  while (args.length < count) args.push(Number(token.exec(d)?.[1]));
  return args.every(Number.isFinite) ? { kind, relative, args } : null;
}

function commandPoints({ kind, relative, args }: PathCommand, start: Point): Point[] {
  const [x, y] = relative ? start : [0, 0];
  if (kind === "H") return [[args[0] + x, start[1]]];
  if (kind === "V") return [[start[0], args[0] + y]];
  const points: Point[] = [];
  for (let i = 0; i < args.length; i += 2) points.push([args[i] + x, args[i + 1] + y]);
  return points;
}

function reflectedControl(kind: string, previous: string | undefined, point: Point, control: Point): Point {
  const smoothCubic = kind === "S" && (previous === "C" || previous === "S");
  const smoothQuadratic = kind === "T" && (previous === "Q" || previous === "T");
  return smoothCubic || smoothQuadratic ? [2 * point[0] - control[0], 2 * point[1] - control[1]] : point;
}

function measurePath(path: string): MeasuredPath | null {
  const d = path.trim();
  const token = new RegExp(PATH_TOKEN);
  let prior: PathCommand | undefined;
  let point: Point = [0, 0];
  let control: Point = point;
  let bounds: ContentBounds | null = null;
  let length = 0;
  while (token.lastIndex < d.length) {
    const command = pathCommand(d, token, prior);
    if (!command) return null;
    const points = commandPoints(command, point);
    const reflection = reflectedControl(command.kind, prior?.kind, point, control);
    const curve = curveSegment(command.kind, points, point, reflection);
    const end = points.at(-1)!;
    for (const vertex of curve) bounds = addPointToBounds(bounds, vertex);
    if (curve.length === 3) length += curveLength([point, curve[0], curve[1], end]);
    else if (command.kind !== "M") length += distance(point, end);
    point = end;
    control = points.at(-2) ?? point;
    prior = command;
  }
  return bounds && length > 0 && Number.isFinite(length) ? { d: path, bounds, length } : null;
}

function xml(el: DomEl): Element {
  return el as unknown as Element;
}

function localProgress(property: string, start: number, span: number): string {
  return `clamp(0, calc((var(${property}) - ${start}) * ${1 / span}), 1)`;
}

function strokeNumber(shaft: DomEl, root: DomEl, key: string, fallback: number): number {
  const number = Number.parseFloat(svgInherited(shaft, root, key) ?? "");
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function maskShaft(c: LayerContext, shaft: DomEl, path: MeasuredPath, range: [number, number], trackId: string): void {
  const mask = c.doc.createElementNS(SVG_NS, "mask");
  const id = c.freshId();
  const strokeWidth = strokeNumber(shaft, c.root, "stroke-width", 1) + 2;
  const limit = strokeNumber(shaft, c.root, "stroke-miterlimit", 4);
  const padding = strokeWidth * Math.max(1, limit);
  const { minX, maxX, minY, maxY } = path.bounds;
  mask.setAttribute("id", id);
  mask.setAttribute("maskUnits", "userSpaceOnUse");
  mask.setAttribute("maskContentUnits", "userSpaceOnUse");
  mask.setAttribute("x", String(minX - padding));
  mask.setAttribute("y", String(minY - padding));
  mask.setAttribute("width", String(maxX - minX + 2 * padding));
  mask.setAttribute("height", String(maxY - minY + 2 * padding));
  const brush = c.doc.createElementNS(SVG_NS, "path");
  brush.setAttribute("d", path.d);
  brush.setAttribute("pathLength", "1");
  brush.setAttribute("fill", "none");
  brush.setAttribute("stroke", "white");
  brush.setAttribute("stroke-width", String(strokeWidth));
  brush.setAttribute("stroke-miterlimit", String(limit));
  for (const key of ["stroke-linecap", "stroke-linejoin"]) {
    const value = svgInherited(shaft, c.root, key);
    if (value) brush.setAttribute(key, value);
  }
  brush.setAttribute("stroke-dasharray", "1 1");
  brush.setAttribute("data-drawme-reveal-track", trackId);
  const progress = localProgress(PROGRESS, ...range);
  // At zero, a round cap can paint a dot even when the visible dash length is zero.
  brush.setAttribute("style", `stroke-dashoffset: calc(1 - ${progress}); opacity: min(1, calc(${progress} * 1000));`);
  mask.appendChild(brush);
  xml(c.defs).appendChild(mask);
  // Applying the mask to the shaft itself keeps the clone in its local coordinate system.
  shaft.setAttribute("mask", `url(#${id})`);
}

function wrapPaint(c: LayerContext, part: DomEl, trackId: string, opacity: string): Element {
  const node = xml(part);
  const wrapper = c.doc.createElementNS(SVG_NS, "g");
  wrapper.setAttribute("data-drawme-reveal-track", trackId);
  wrapper.setAttribute("style", `opacity: ${opacity};`);
  node.parentNode!.insertBefore(wrapper, node);
  wrapper.appendChild(node);
  return wrapper;
}

function labelPosition(cell: DomEl | undefined): number {
  const geometry = cell ? firstByTag(cell, "mxGeometry") : null;
  const x = geometry?.getAttribute("relative") === "1" ? Number(attr(geometry, "x") ?? 0) : 0;
  return Number.isFinite(x) ? clamp((x + 1) / 2) : 0.5;
}

function isInside(part: Element, group: Element): boolean {
  for (let parent = part.parentNode; parent; parent = parent.parentNode) if (parent === group) return true;
  return false;
}

const LABEL_PAINT = new Set(["text", "foreignObject", "switch", "rect"]);

/** Native plain-text labels can paint a background rect alongside their text. */
function labelPaint(parts: DomEl[], edge: Element): Set<DomEl> {
  return new Set(parts.map((part) => {
    if (attr(part, "data-cell-id") !== null) return part;
    const parent = xml(part).parentNode as unknown as DomEl;
    if (parent !== (edge as unknown as DomEl) && parent.tagName === "g" && attr(parent, "data-cell-id") === null
      && elemChildren(parent).every((child) => LABEL_PAINT.has(child.tagName ?? ""))) return parent;
    return part;
  }));
}

const ELLIPSE_MARKERS = new Set(["oval", "sysMLPackCont"]);

/** Draw.io paints source markers before target markers; SysML containment is a path and an ellipse. */
function decorations(edge: DomEl, parts: EdgeParts, style: string): [DomEl[], DomEl[]] {
  const start = styleValue(style, "startArrow") ?? "none";
  const end = styleValue(style, "endArrow") ?? "";
  if (!ELLIPSE_MARKERS.has(start) && !ELLIPSE_MARKERS.has(end)) return [parts.sourceDecor, parts.targetDecor];
  const known = new Set([...parts.sourceDecor, ...parts.targetDecor]);
  const markers = walkElements(edge).filter((part) => known.has(part) || (part.tagName === "ellipse"
    && attr(part, "pointer-events") === "all" && isOwned(part, edge)));
  let sourceCount = start === "none" ? 0 : 1;
  if (start === "sysMLPackCont") sourceCount = 2;
  return [markers.slice(0, sourceCount), markers.slice(sourceCount)];
}

const DEFINITION_TAGS = new Set(["defs", "mask", "marker", "clipPath"]);

function isOwned(part: DomEl, edge: DomEl): boolean {
  for (let parent = xml(part).parentNode as Element | null; parent; parent = parent.parentNode as Element | null) {
    if (parent === xml(edge)) return true;
    if (parent.nodeType === 1 && (parent.hasAttribute("data-cell-id") || DEFINITION_TAGS.has(parent.tagName))) return false;
  }
  return false;
}

/** Detached labels don't inherit the edge's opacity for ordinary entrances and exits. */
function detachedAlpha(windows: CellWindow[], authored: number): Track {
  const track: Track = { initial: ENTRANCES.has(windows[0].step.effect) ? 0 : 1, spans: [] };
  for (const { step, start, end } of windows) {
    const from = finalValue(track);
    const entering = ENTRANCES.has(step.effect);
    if (entering || EXITS.has(step.effect)) {
      const [s, e] = opacityWindow(step.effect, start, end);
      const to = entering ? 1 : 0;
      track.spans.push({ start: s, end: e, from: s === e ? to : from, to, ease: step.ease ?? (entering ? "easeOut" : "easeIn") });
    } else if (step.effect === "dim") {
      const to = clamp((step.value ?? MOTION_RANGES.value.default) / authored);
      track.spans.push({ start, end, from, to, ease: step.ease ?? DEFAULT_EASE });
    }
  }
  return track;
}

function opacityWindow(effect: MotionStep["effect"], start: number, end: number): [number, number] {
  switch (effect) {
    case "drawIn": return [start, start];
    case "erase": return [end, end];
    case "popIn": return [start, start + (end - start) * 0.6];
    case "popOut": return [start + (end - start) * 0.4, end];
    default: return [start, end];
  }
}

function animateLabels(c: LayerContext, edgeId: string, ids: Map<string, DomEl>, labels: DomEl[], trackId: string, windows: CellWindow[]): void {
  const edge = xml(c.groups.get(edgeId)!);
  let detachedId: string | undefined;
  for (const label of labelPaint(labels, edge)) {
    const cellId = attr(label, "data-cell-id") ?? edgeId;
    const start = Math.min(0.8, Math.max(0, labelPosition(ids.get(cellId)) - 0.1));
    const wrapper = wrapPaint(c, label, trackId, localProgress(PROGRESS, start, 0.2));
    if (!isInside(wrapper, edge)) {
      const authored = authoredOpacity(c.motion.timeline.cells.get(edgeId)?.style ?? null);
      detachedId ??= addTrack(c, detachedAlpha(windows, authored), LABEL_ALPHA);
      wrapPaint(c, wrapper as unknown as DomEl, detachedId, `var(${LABEL_ALPHA})`);
    }
  }
}

/** Reveal only the original painted shaft; dashes and native flow remain its own paint. */
export function applyReveal(c: LayerContext): void {
  const tl = c.motion.timeline;
  if (tl.version === 1 || !c.motion.drawInEdgeIds.length) return;
  const { ids } = collectCellsWithIds(firstByTag(c.model, "root"));
  c.addCss(`@property ${PROGRESS} { syntax: '<number>'; inherits: false; initial-value: 1; }
@property ${LABEL_ALPHA} { syntax: '<number>'; inherits: false; initial-value: 1; }`);
  for (const [id, { reveal, windows }] of revealSeries(tl)) {
    const edge = c.groups.get(id)!;
    const parts = c.parts(id);
    const { shafts, labels } = parts;
    const paths = shafts.map((shaft) => {
      const measured = measurePath(attr(shaft, "d") ?? "");
      if (!measured) throw new Error(`connector '${id}' has no measurable painted shaft in the SVG`);
      return measured;
    });
    const total = paths.reduce((sum, path) => sum + path.length, 0);
    if (!Number.isFinite(total)) throw new Error(`connector '${id}' has an invalid painted route length in the SVG`);
    const trackId = addTrack(c, reveal, PROGRESS);
    let traversed = 0;
    for (const [i, path] of paths.entries()) {
      maskShaft(c, shafts[i], path, [traversed / total, path.length / total], trackId);
      traversed += path.length;
    }
    const [sourceDecor, targetDecor] = decorations(edge, parts, tl.cells.get(id)!.style);
    for (const part of sourceDecor) wrapPaint(c, part, trackId, localProgress(PROGRESS, 0, 0.05));
    for (const part of targetDecor) wrapPaint(c, part, trackId, localProgress(PROGRESS, 0.9, 0.1));
    animateLabels(c, id, ids, labels, trackId, windows);
  }
}
