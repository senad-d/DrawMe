/** Select actual-time samples and render static graph estimates on a captioned draw.io page. */
import { type Element, XMLSerializer } from "@xmldom/xmldom";
import { type DomEl, attr, childrenByTag, elemChildren, firstByTag } from "./dom";
import {
  type ById, type Point, absRect, anchorSegment, contentBounds, collectCellsWithIds, edgeRoute, edgeWaypoints,
  endpoint, geometryIsRelative, isVisible, orthogonalRoute, parentOrigin, pyFloat, routePointAt, styleNum,
} from "./geometry";
import { shiftCell } from "./fitcanvas";
import { authoredOpacity, easedFraction, isDarkBackground, opacityAt, styleValue, travelTerminals } from "./motion";
import {
  DEFAULT_ACCENT, MOTION_COLOR, MOTION_RANGES, POPS, SLIDES,
  type CompiledMotion, type MotionFrame, type MotionFrameKind, type ScheduledStep, type Timeline, type TravelDot,
} from "./motion-contract";
import { focusAt } from "./motion-focus";
import { revealAt } from "./motion-reveal";
import { travelDots } from "./motion-travel";

export const MAX_STORYBOARD_FRAMES = 12;
const GAP = 80;
const CAPTION_HEIGHT = 56;

interface PageEntry {
  id: string;
  element: DomEl;
  cell: DomEl;
}

type Marker = NonNullable<MotionFrame["markers"]>[number] & { inheritsOpacity?: boolean };
type ReviewDot = TravelDot & { inheritsOpacity: boolean };
type RouteFor = (id: string) => Point[] | null;
interface ReviewFrame extends MotionFrame {
  focusStrength?: Map<string, number>;
  legacyDecor?: Map<string, number>;
  brightenedPaintBases?: ReadonlyMap<string, number>;
}

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const midpoint = (a: number, b: number) => a + (b - a) / 2;
const aligned = ([x, y]: Point, [u, v]: Point) => x === u || y === v;
const isDraw = (effect: string) => effect === "drawIn" || effect === "erase";

function fixedPoint(edge: DomEl, end: "source" | "target", origin: Point): Point | null {
  const geometry = firstByTag(edge, "mxGeometry");
  const point = geometry && childrenByTag(geometry, "mxPoint").find((el) => attr(el, "as") === `${end}Point`);
  if (!point) return null;
  const x = pyFloat(attr(point, "x") ?? "0"), y = pyFloat(attr(point, "y") ?? "0");
  return x !== undefined && y !== undefined && Number.isFinite(x + y) ? [x + origin[0], y + origin[1]] : null;
}

function simpleCoordinates(cell: DomEl, byId: ById): boolean {
  const seen = new Set<DomEl>();
  for (let current: DomEl | undefined = cell; current; current = byId.get(attr(current, "parent") ?? "")) {
    if (seen.has(current)) return false;
    seen.add(current);
    if (attr(current, "vertex") !== "1") continue;
    if (geometryIsRelative(current) || (styleNum(attr(current, "style"), "rotation") ?? 0) !== 0) return false;
  }
  return true;
}

function pinnedEnd(edge: DomEl, end: "source" | "target", byId: ById): Point | null {
  const style = attr(edge, "style");
  const key = end === "source" ? "exit" : "entry";
  const x = styleNum(style, `${key}X`), y = styleNum(style, `${key}Y`);
  if (x === undefined || y === undefined || x !== clamp(x) || y !== clamp(y)) return null;
  if (x !== 0 && x !== 1 && y !== 0 && y !== 1) return null;
  return endpoint(edge, end, byId);
}

function simplePerimeter(cell: DomEl): boolean {
  const style = attr(cell, "style") ?? "";
  const perimeter = styleValue(style, "perimeter");
  if (perimeter !== undefined) return perimeter === "rectanglePerimeter";
  // The ellipse preset projects corner pins onto the oval, not the bounding box.
  return styleValue(style, "shape") !== "ellipse" && !style.split(";").includes("ellipse");
}

function knownTerminal(edge: DomEl, end: "source" | "target", byId: ById, adjacent: Point): Point | null {
  const id = attr(edge, end);
  if (id === null) return fixedPoint(edge, end, parentOrigin(edge, byId));
  const cell = byId.get(id);
  if (!cell || attr(cell, "vertex") !== "1" || !simpleCoordinates(cell, byId)) return null;
  const style = attr(edge, "style") ?? "";
  const key = end === "source" ? "exit" : "entry";
  if (styleValue(style, `${end}Port`) || Number(styleValue(style, `${key}Dx`) ?? 0) !== 0 || Number(styleValue(style, `${key}Dy`) ?? 0) !== 0) return null;
  if (styleValue(style, `${key}X`) !== undefined || styleValue(style, `${key}Y`) !== undefined) {
    return styleValue(style, `${key}Perimeter`) === "0" || simplePerimeter(cell) ? pinnedEnd(edge, end, byId) : null;
  }
  if (!simplePerimeter(cell)) return null;
  const box = absRect(cell, byId);
  if (!box) return null;
  const [x, y, w, h] = box;
  const [cx, cy] = [x + w / 2, y + h / 2];
  const [u, v] = adjacent;
  if (cy === v && (u <= x || u >= x + w)) return [u <= x ? x : x + w, cy];
  if (cx === u && (v <= y || v >= y + h)) return [cx, v <= y ? y : y + h];
  return null;
}

const ORTHOGONAL = new Set(["orthogonalEdgeStyle", "elbowEdgeStyle"]);
const UNSUPPORTED_SPACING = ["perimeterSpacing", "sourcePerimeterSpacing", "targetPerimeterSpacing"];

function routerKind(edge: DomEl, byId: ById): "straight" | "orthogonal" | null {
  const style = attr(edge, "style") ?? "";
  if (styleValue(style, "curved") === "1" || !simpleCoordinates(edge, byId)) return null;
  if (UNSUPPORTED_SPACING.some((key) => Number(styleValue(style, key) ?? 0) !== 0)) return null;
  const router = styleValue(style, "edgeStyle");
  if (!router || router === "none" || styleValue(style, "noEdgeStyle") === "1") return "straight";
  return ORTHOGONAL.has(router) ? "orthogonal" : null;
}

function leavesPort(style: string, side: "exit" | "entry", port: Point, next: Point): boolean {
  const x = styleNum(style, `${side}X`), y = styleNum(style, `${side}Y`);
  if (x === undefined || y === undefined) return true;
  const [dx, dy] = [next[0] - port[0], next[1] - port[1]];
  if (dy === 0) return dx < 0 ? x === 0 : x === 1;
  return dx === 0 && (dy < 0 ? y === 0 : y === 1);
}

function knownRoute(edge: DomEl, byId: ById): Point[] | null {
  const kind = routerKind(edge, byId);
  if (!kind) return null;
  const [ox, oy] = parentOrigin(edge, byId);
  const points = edgeRoute(edge, byId)?.slice(1, -1) ?? edgeWaypoints(edge).map(([x, y]): Point => [x + ox, y + oy]);
  const center = (end: "source" | "target") => endpoint(edge, end, byId) ?? fixedPoint(edge, end, [ox, oy]);
  const before = points[0] ?? center("target"), after = points.at(-1) ?? center("source");
  const source = before && knownTerminal(edge, "source", byId, before);
  const target = after && knownTerminal(edge, "target", byId, after);
  if (!source || !target || (!points.length && kind === "orthogonal" && !aligned(source, target))) return null;
  const raw = [source, ...points, target];
  const route = kind === "orthogonal" ? orthogonalRoute(edge, raw) : raw;
  if (!route) return null;
  const distinct = route.filter((point, i) => i === 0 || !point.every((value, axis) => value === route[i - 1][axis]));
  if (distinct.length < 2 || !distinct.every(([x, y]) => Number.isFinite(x + y))) return null;
  const style = attr(edge, "style") ?? "";
  if (styleValue(style, "rounded") === "1" && hasTurn(distinct)) return null;
  if (kind === "orthogonal" && (!leavesPort(style, "exit", source, distinct[1]) || !leavesPort(style, "entry", target, distinct.at(-2)!))) return null;
  return distinct;
}

function hasTurn(route: Point[]): boolean {
  for (let i = 1; i < route.length - 1; i++) {
    const [x, y] = route[i];
    const [a, b] = [x - route[i - 1][0], y - route[i - 1][1]];
    const [u, v] = [route[i + 1][0] - x, route[i + 1][1] - y];
    if (a * v !== b * u || a * u + b * v < 0) return true;
  }
  return false;
}

function routeLookup(byId: ById): RouteFor {
  const cache = new Map<string, Point[] | null>();
  return (id) => {
    if (cache.has(id)) return cache.get(id)!;
    const edge = byId.get(id);
    const route = edge?.getAttribute("edge") === "1" ? knownRoute(edge, byId) : null;
    cache.set(id, route);
    return route;
  };
}

interface CellWindow { start: number; end: number; scheduled: ScheduledStep; id: string }
interface Candidate { time: number; kinds: Set<MotionFrameKind>; preferred: Set<MotionFrameKind> }
interface Boundary { active: number; supported: number }

function* overlappingSlabs(changes: Map<number, Boundary>): Iterable<{ time: number; supported: boolean }> {
  let previous: number | undefined;
  let active = 0, supported = 0;
  for (const [time, delta] of [...changes].sort(([a], [b]) => a - b)) {
    if (previous !== undefined && active >= 2) yield { time: midpoint(previous, time), supported: supported >= 2 };
    // Coalesce tied ends and starts before considering the next half-open slab.
    active += delta.active;
    supported += delta.supported;
    previous = time;
  }
}

function visualWindows(motion: CompiledMotion): CellWindow[] {
  return motion.timeline.steps.flatMap((scheduled) => {
    const { step, start, duration, stagger } = scheduled;
    if (step.effect === "wait") return [];
    const cells = step.route === "chain" ? step.cells?.slice(0, 1) : step.cells;
    return (cells ?? []).map((id, i) => ({ id, scheduled, start: start + i * stagger, end: start + i * stagger + duration }));
  });
}

function transformingCells(timeline: Timeline): Set<string> {
  const ids = new Set<string>();
  for (const { step } of timeline.steps) {
    const scales = POPS.has(step.effect) && (step.scale ?? MOTION_RANGES.scale.default) < 1;
    const slides = SLIDES.has(step.effect) && (step.distance ?? MOTION_RANGES.distance.default) > 0;
    if (scales || slides) for (const id of step.cells ?? []) ids.add(id);
  }
  return ids;
}

/** Graph-side equivalent of the SVG travel layer's choice of edge or root paint space. */
function followsEdgeGroup(dot: TravelDot, timeline: Timeline, transforming: ReadonlySet<string>): boolean {
  if (dot.legs.length !== 1 || transforming.size === 0) return false;
  const seen = new Set<string>();
  for (let id: string | null = dot.legs[0].edgeId; id && !seen.has(id); id = timeline.cells.get(id)?.parent ?? null) {
    if (transforming.has(id)) return true;
    seen.add(id);
  }
  return false;
}

function reviewTraffic(motion: CompiledMotion): ReviewDot[] {
  const { timeline } = motion;
  if (timeline.version === 2) {
    const transforming = transformingCells(timeline);
    return travelDots(timeline).map((dot) => ({ ...dot, inheritsOpacity: followsEdgeGroup(dot, timeline, transforming) }));
  }
  return motion.dots.map(({ cellId, start, duration, color }) => {
    const arrival = start + duration;
    return { color, inheritsOpacity: true, legs: [{ edgeId: cellId, nextEdgeId: null, reversed: false, start, arrival, bridgeEnd: arrival, pulseEnd: arrival, ease: "linear" }] };
  });
}

function candidates(windows: CellWindow[], traffic: TravelDot[], motion: CompiledMotion, route: RouteFor): Candidate[] {
  const at = new Map<number, Candidate>();
  function add(time: number, kind?: MotionFrameKind, preferred = false): void {
    let sample = at.get(time);
    if (!sample) at.set(time, sample = { time, kinds: new Set(), preferred: new Set() });
    if (!kind) return;
    sample.kinds.add(kind);
    if (preferred) sample.preferred.add(kind);
  }
  const changes = new Map<number, Boundary>();
  function boundary(time: number, delta: number, supported: boolean): void {
    const change = changes.get(time) ?? { active: 0, supported: 0 };
    change.active += delta;
    if (supported) change.supported += delta;
    changes.set(time, change);
  }
  for (const { id, start, end, scheduled: { step } } of windows) {
    const draw = isDraw(step.effect);
    // Classify touched routes once to prioritize representable samples, but do not clip/sample any coordinates yet.
    const supported = !(draw || step.effect === "travel") || route(id) !== null;
    add(start);
    add(end, "end");
    add(midpoint(start, end), "mid");
    if (draw) add(midpoint(start, end), "draw", supported);
    boundary(start, 1, supported);
    boundary(end, -1, supported);
  }
  // Visual batch ends already coincide with cell ends; don't add anchors extended only by a wait.
  for (const { legs } of traffic) {
    for (const leg of legs) {
      const sample = motion.timeline.version === 1 ? leg.start + (leg.arrival - leg.start) / 4 : midpoint(leg.start, leg.arrival);
      add(sample, "travel", route(leg.edgeId) !== null);
      if (leg.nextEdgeId !== null) add(midpoint(leg.arrival, leg.bridgeEnd), "travel");
    }
  }
  for (const { time, supported } of overlappingSlabs(changes)) add(time, "overlap", supported);
  return [...at.values()].sort((a, b) => a.time - b.time);
}

function selected(samples: Candidate[]): Candidate[] {
  if (samples.length <= MAX_STORYBOARD_FRAMES) return samples;
  const chosen = new Set([samples[0], samples.at(-1)!]);
  for (const kind of ["overlap", "draw", "travel"] as const) {
    const sample = samples.find((item) => item.preferred.has(kind)) ?? samples.find((item) => item.kinds.has(kind));
    if (sample) chosen.add(sample);
  }
  const available = samples.filter((sample) => !chosen.has(sample));
  const slots = MAX_STORYBOARD_FRAMES - chosen.size;
  for (let i = 0; i < slots; i++) chosen.add(available[Math.floor(((i + 0.5) * available.length) / slots)]);
  return [...chosen].sort((a, b) => a.time - b.time);
}

function markersAt(traffic: ReviewDot[], time: number): Marker[] {
  const markers: Marker[] = [];
  for (const { color, legs, inheritsOpacity } of traffic) {
    const leg = legs.find(({ start, bridgeEnd }) => time >= start && time < bridgeEnd);
    if (!leg || time === legs[0].start) continue;
    const bridge = time >= leg.arrival;
    const [start, end] = bridge ? [leg.arrival, leg.bridgeEnd] : [leg.start, leg.arrival];
    const fraction = easedFraction(leg.ease, (time - start) / (end - start));
    markers.push({ edgeId: leg.edgeId, nextEdgeId: leg.nextEdgeId, bridge, fraction: !bridge && leg.reversed ? 1 - fraction : fraction, color, inheritsOpacity });
  }
  return markers;
}

function describeFrame(sample: Candidate, windows: CellWindow[], phases: string[]): string {
  const active = new Map<number, string>();
  const ended = new Map<number, string>();
  for (const { start, end, scheduled: { index, step } } of windows) {
    if (start <= sample.time && sample.time < end) active.set(index, step.effect);
    if (sample.time === end) ended.set(index, step.effect);
  }
  const steps = [...(active.size ? active : ended)].sort(([a], [b]) => a - b);
  const names = steps.slice(0, 3).map(([index, effect]) => `${index} ${effect}`);
  if (steps.length > names.length) names.push(`+${steps.length - names.length} more`);
  if (!phases.length) phases.push(active.size ? "in progress" : "end sample");
  return [`${steps.length === 1 ? "Step" : "Steps"} ${names.join(" + ")}`, ...phases].join(" · ");
}

interface FrameContext {
  motion: CompiledMotion;
  windows: CellWindow[];
  traffic: ReviewDot[];
  route: RouteFor;
  brightenedPaintBases?: ReadonlyMap<string, number>;
}

/** The enhanced SVG divides its group track by the base paint alpha. Only dim can raise that base. */
function brightenedPaintBases(timeline: Timeline): Map<string, number> {
  const bases = new Map<string, number>();
  for (const { step } of timeline.steps) {
    if (step.effect !== "dim") continue;
    const value = step.value ?? MOTION_RANGES.value.default;
    for (const id of step.cells ?? []) {
      const base = bases.get(id) ?? authoredOpacity(timeline.cells.get(id)?.style ?? null);
      if (value > base) bases.set(id, value);
    }
  }
  return bases;
}

function paintAt(motion: CompiledMotion, time: number) {
  const { timeline } = motion;
  const opacity = new Map<string, number>();
  const accent = new Map<string, string>();
  const focusStrength = new Map<string, number>();
  for (const id of motion.targetCellIds) {
    opacity.set(id, opacityAt(timeline, id, time));
    const focus = focusAt(timeline, id, time);
    if (focus) {
      accent.set(id, focus.color);
      focusStrength.set(id, focus.strength);
    }
  }
  return { opacity, accent, focusStrength };
}

function legacyDecorAt(windows: CellWindow[], time: number): Map<string, number> {
  const values = new Map<string, number>();
  for (const { id, start, end, scheduled } of windows) {
    if (scheduled.step.effect !== "drawIn" || (start > time && values.has(id))) continue;
    const duration = scheduled.duration;
    values.set(id, time >= end ? 1 : easedFraction("easeOut", (time - (start + duration * 0.7)) / (duration * 0.3)));
  }
  return values;
}

function routePhases(frame: ReviewFrame, route: RouteFor): string[] {
  const phases: string[] = [];
  const incomplete = [...frame.drawProgress ?? []].filter(([id, progress]) => progress > 0 && (progress < 1 || (frame.legacyDecor?.get(id) ?? 1) < 1));
  const markers = frame.markers ?? [];
  const unsupported = incomplete.some(([id]) => !route(id)) || markers.some(({ edgeId, bridge, nextEdgeId }) => !route(edgeId) || (bridge && nextEdgeId !== null && !route(nextEdgeId)));
  if (frame.kinds?.includes("overlap")) phases.push("overlap");
  if (incomplete.some(([, progress]) => progress < 1)) phases.push("partial shaft");
  if (markers.length) phases.push(markers.some(({ bridge }) => bridge) ? "junction" : "in flight");
  if (unsupported) phases.push("playback-only route");
  return phases;
}

function materialize(sample: Candidate, { motion, windows, traffic, route, brightenedPaintBases }: FrameContext): ReviewFrame {
  const { time } = sample;
  const { timeline } = motion;
  const frame: ReviewFrame = {
    time, label: "", kinds: [...sample.kinds], ...paintAt(motion, time), markers: markersAt(traffic, time),
    drawProgress: new Map(motion.drawInEdgeIds.map((id) => [id, revealAt(timeline, id, time)])),
    legacyDecor: timeline.version === 1 ? legacyDecorAt(windows, time) : undefined,
    brightenedPaintBases,
  };
  frame.label = describeFrame(sample, windows, routePhases(frame, route));
  return frame;
}

/** Count cheap candidates and materialize at most twelve actual-time states, never legacy batch snapshots. */
export function reviewFrames(model: DomEl, motion: CompiledMotion): { frames: MotionFrame[]; total: number } {
  const { ids } = collectCellsWithIds(firstByTag(model, "root"));
  const route = routeLookup(ids);
  const windows = visualWindows(motion);
  const traffic = reviewTraffic(motion);
  const samples = candidates(windows, traffic, motion, route);
  const context: FrameContext = { motion, windows, traffic, route };
  if (motion.timeline.version === 2 && traffic.some((dot) => dot.inheritsOpacity)) {
    context.brightenedPaintBases = brightenedPaintBases(motion.timeline);
  }
  return { frames: selected(samples).map((sample) => materialize(sample, context)), total: samples.length };
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function setStyle(style: string, values: Record<string, string>): string {
  const items = style.split(";").filter((item) => item.trim() !== "");
  for (const [key, value] of Object.entries(values)) {
    const index = items.findIndex((item) => item.split("=")[0].trim() === key);
    if (index >= 0) items[index] = `${key}=${value}`;
    else items.push(`${key}=${value}`);
  }
  return `${items.join(";")};`;
}

/** Evenly sample at most MAX_STORYBOARD_FRAMES frames, always keeping the first and last. */
export function sampleFrames(frames: MotionFrame[]): MotionFrame[] {
  if (frames.length <= MAX_STORYBOARD_FRAMES) return frames;
  const last = frames.length - 1;
  const picks = new Set<number>();
  for (let i = 0; i < MAX_STORYBOARD_FRAMES; i++) picks.add(Math.round((i * last) / (MAX_STORYBOARD_FRAMES - 1)));
  return [...picks].map((index) => frames[index]);
}

function pageSize(model: DomEl): { width: number; height: number } {
  const width = pyFloat(attr(model, "pageWidth") ?? "");
  const height = pyFloat(attr(model, "pageHeight") ?? "");
  if (width !== undefined && height !== undefined && width > 0 && height > 0 && Number.isFinite(width + height)) {
    return { width, height };
  }
  const { cells, ids } = collectCellsWithIds(firstByTag(model, "root"));
  const bounds = contentBounds(cells, ids);
  return { width: Math.ceil((bounds?.maxX ?? 800) + 40), height: Math.ceil((bounds?.maxY ?? 600) + 40) };
}

function pageEntries(model: DomEl): PageEntry[] {
  const root = firstByTag(model, "root");
  const entries: PageEntry[] = [];
  for (const element of root ? elemChildren(root) : []) {
    const cell = element.tagName === "mxCell" ? element : firstByTag(element, "mxCell");
    const id = attr(element, "id");
    if (cell && id !== null) entries.push({ id, element, cell });
  }
  return entries;
}

/** Multiply ancestor alphas; edge-local enhanced dots inherit only the SVG group track, not authored paint. */
function effectiveOpacity(id: string, frame: MotionFrame, byId: ById, brightenedBases?: ReadonlyMap<string, number>): number {
  let opacity = 1;
  let current: string | null | undefined = id;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    seen.add(current);
    const cell = byId.get(current);
    if (!cell) break;
    const authored = authoredOpacity(attr(cell, "style"));
    const sampled = frame.opacity.get(current);
    const base = brightenedBases?.get(current) ?? authored;
    if (!brightenedBases) opacity *= sampled ?? authored;
    else if (sampled !== undefined && base > 0) opacity *= sampled / base;
    current = attr(cell, "parent");
  }
  return opacity;
}

function storyboardCell(entry: PageEntry, clones: Map<string, string>, ox: number, oy: number): DomEl {
  const element = (entry.element as unknown as Element).cloneNode(true) as unknown as DomEl;
  const cell = element.tagName === "mxCell" ? element : firstByTag(element, "mxCell")!;
  element.setAttribute("id", clones.get(entry.id)!);
  if (cell !== element) (cell as unknown as Element).removeAttribute("id");
  const parent = clones.get(attr(cell, "parent") ?? "");
  cell.setAttribute("parent", parent ?? "1");
  for (const end of ["source", "target"]) {
    const ref = attr(cell, end);
    if (ref === null) continue;
    const clone = clones.get(ref);
    if (clone === undefined) (cell as unknown as Element).removeAttribute(end);
    else cell.setAttribute(end, clone);
  }
  const topLevel = parent === undefined;
  if (topLevel) shiftCell(cell, ox, oy);
  return element;
}

function percent(value: number): string {
  return Number.isNaN(value) ? "100" : String(Math.round(clamp(value) * 100));
}

function labelAlpha(frame: ReviewFrame, edgeId: string, label: DomEl, route: RouteFor): number {
  const progress = frame.drawProgress?.get(edgeId) ?? 1;
  if (progress === 0 || (progress < 1 && !route(edgeId))) return 0;
  const legacy = frame.legacyDecor?.get(edgeId);
  if (legacy !== undefined) return legacy;
  const geometry = firstByTag(label, "mxGeometry");
  const x = geometry?.getAttribute("relative") === "1" ? Number(attr(geometry, "x") ?? 0) : 0;
  const anchor = Number.isFinite(x) ? clamp((x + 1) / 2) : 0.5;
  const start = Math.min(0.8, Math.max(0, anchor - 0.1));
  return progress === 1 ? 1 : clamp((progress - start) / 0.2);
}

function applyFrameStyle(cell: DomEl, id: string, frame: ReviewFrame, byId: ById, route: RouteFor): void {
  const updates: Record<string, string> = {};
  const style = attr(cell, "style");
  const opacity = effectiveOpacity(id, frame, byId);
  const textAlpha = (styleNum(style, "textOpacity") ?? 100) / 100;
  if (opacity !== authoredOpacity(style)) Object.assign(updates, { opacity: percent(opacity), textOpacity: percent(opacity * textAlpha) });
  const accent = frame.accent.get(id);
  if (accent) {
    const strength = frame.focusStrength?.get(id);
    const width = strength === undefined ? 3 : strokeWidth(style) + 2 * strength;
    Object.assign(updates, { strokeColor: accent, strokeWidth: String(width) });
  }
  // Inline and child labels use the full authored route as the geometry anchor.
  const edgeId = attr(cell, "edge") === "1" ? id : attr(byId.get(id)!, "parent") ?? "";
  if (frame.drawProgress?.has(edgeId)) {
    const alpha = labelAlpha(frame, edgeId, cell, route);
    if (alpha !== 1) updates.textOpacity = percent(opacity * alpha * textAlpha);
  }
  if (Object.keys(updates).length > 0) cell.setAttribute("style", setStyle(style ?? "", updates));
}

function strokeWidth(style: string | null): number {
  const width = styleNum(style, "strokeWidth");
  return width !== undefined && Number.isFinite(width) && width > 0 ? width : 1;
}

function routePrefix(points: Point[], progress: number): Point[] {
  if (progress === 1) return points;
  return [...points.slice(0, anchorSegment(points, progress) + 1), routePointAt(points, progress)];
}

function pointXml([x, y]: Point, [ox, oy]: Point, as?: string): string {
  return `<mxPoint x="${x + ox}" y="${y + oy}"${as ? ` as="${as}"` : ""}/>`;
}

function shaftXml(id: string, parent: string, style: string, points: Point[], offset: Point): string {
  const routeStyle = setStyle(style, { noEdgeStyle: "1", curved: "0", rounded: "0", flowAnimation: "0" });
  const source = pointXml(points[0], offset, "sourcePoint"), target = pointXml(points.at(-1)!, offset, "targetPoint");
  const waypoints = points.slice(1, -1).map((point) => pointXml(point, offset)).join("");
  return `<mxCell id="${id}" edge="1" parent="${escapeXml(parent)}" style="${escapeXml(routeStyle)}"><mxGeometry relative="1" as="geometry">${source}${target}<Array as="points">${waypoints}</Array></mxGeometry></mxCell>`;
}

interface Tile { route: RouteFor; ids: ById; offset: Point; fresh: (kind: string) => string }
interface StaticEdge { style: string; parent: string; points: Point[]; offset: Point }

function arrowXml(tile: Tile, edge: StaticEdge, side: "start" | "end", alpha: number): string {
  const { style, parent, points, offset } = edge;
  const arrow = styleValue(style, `${side}Arrow`) ?? (side === "end" ? "classic" : "none");
  if (arrow === "none" || alpha <= 0) return "";
  const start = side === "start";
  const tip = start ? points[0] : points.at(-1)!;
  const from = (start ? points : points.slice().reverse()).find((p) => Math.hypot(p[0] - tip[0], p[1] - tip[1]) > 0);
  if (!from) return "";
  const size = styleNum(style, `${side}Size`);
  const usableSize = size !== undefined && Number.isFinite(size) && size >= 0 ? size : 6;
  const length = Math.hypot(from[0] - tip[0], from[1] - tip[1]);
  const fraction = Math.min(1, (usableSize + strokeWidth(style) * 2) / length);
  const base: Point = [tip[0] + (from[0] - tip[0]) * fraction, tip[1] + (from[1] - tip[1]) * fraction];
  const opacity = authoredOpacity(style) * alpha;
  const updates = { [start ? "endArrow" : "startArrow"]: "none", [`${side}Arrow`]: arrow, opacity: percent(opacity), dashed: "0" };
  return shaftXml(tile.fresh("arrow"), parent, setStyle(style, updates), start ? [tip, base] : [base, tip], offset);
}

function clippedShaft(cell: DomEl, id: string, frame: ReviewFrame, tile: Tile): string[] {
  const progress = frame.drawProgress?.get(id) ?? 1;
  const legacy = frame.legacyDecor?.get(id);
  if (progress === 1 && (legacy === undefined || legacy === 1)) return [];
  const style = attr(cell, "style") ?? "";
  const points = progress > 0 ? tile.route(id) : null;
  const hideShaft = points || progress < 1;
  const noArrows = { startArrow: "none", endArrow: "none" };
  cell.setAttribute("style", setStyle(style, hideShaft ? { ...noArrows, strokeColor: "none" } : noArrows));
  if (!points) return [];
  const parent = attr(cell, "parent") ?? "1";
  const [x, y] = parentOrigin(tile.ids.get(id)!, tile.ids);
  const offset: Point = parent === "1" ? [tile.offset[0] - x, tile.offset[1] - y] : [-x, -y];
  const edge = { style, parent, points, offset };
  const prefix = routePrefix(points, progress);
  const shaft = shaftXml(tile.fresh("shaft"), parent, setStyle(style, noArrows), prefix, offset);
  return [shaft, arrowXml(tile, edge, "start", legacy ?? clamp(progress / 0.05)), arrowXml(tile, edge, "end", legacy ?? clamp((progress - 0.9) / 0.1))];
}

function reversed(edge: DomEl): boolean {
  return travelTerminals({ kind: "edge", parent: null, style: attr(edge, "style") ?? "" }).reversed;
}

function markerPoint(marker: Marker, tile: Tile): Point | null {
  const route = tile.route(marker.edgeId);
  if (!route) return null;
  if (!marker.bridge) return routePointAt(route, marker.fraction);
  const nextId = marker.nextEdgeId;
  const nextRoute = nextId === null ? null : tile.route(nextId);
  if (!nextRoute) return null;
  const arrival = reversed(tile.ids.get(marker.edgeId)!) ? route[0] : route.at(-1)!;
  const departure = reversed(tile.ids.get(nextId!)!) ? nextRoute.at(-1)! : nextRoute[0];
  return routePointAt([arrival, departure], marker.fraction);
}

function markerXml(marker: Marker, tile: Tile, background: string, frame: ReviewFrame): string {
  const point = markerPoint(marker, tile);
  if (!point) return "";
  const legacy = frame.legacyDecor !== undefined;
  const opacity = (marker.inheritsOpacity ?? legacy) ? effectiveOpacity(marker.edgeId, frame, tile.ids, frame.brightenedPaintBases) : 1;
  if (opacity <= 0) return "";
  const color = MOTION_COLOR.test(marker.color) ? marker.color : DEFAULT_ACCENT;
  const rim = legacy ? "#ffffff" : background;
  const radius = legacy ? 5 : Math.max(2, Math.min(10, strokeWidth(attr(tile.ids.get(marker.edgeId)!, "style")) * 2));
  const x = point[0] + tile.offset[0] - radius, y = point[1] + tile.offset[1] - radius;
  return `<mxCell id="${tile.fresh("dot")}" style="ellipse;fillColor=${color};strokeColor=${rim};strokeWidth=1.5;opacity=${clamp(opacity) * 100};" vertex="1" parent="1"><mxGeometry x="${x}" y="${y}" width="${radius * 2}" height="${radius * 2}" as="geometry"/></mxCell>`;
}

function decorationName(base: string, sourceIds: Map<string, DomEl>): string {
  let name = base;
  for (let suffix = 1; sourceIds.has(name); suffix++) name = `${base}-${suffix}`;
  return name;
}

/** Build a one-page `.drawio` document that lays out the frames as a captioned grid. */
export function buildStoryboard(model: DomEl, frames: ReviewFrame[]): string {
  if (frames.length === 0) throw new Error("motion has no visual steps to storyboard");
  const size = pageSize(model);
  const review = frames.some(({ kinds }) => kinds !== undefined);
  const width = review ? Math.max(size.width, 360) : size.width;
  const { height } = size;
  const captionHeight = review && width < 500 ? 76 : CAPTION_HEIGHT;
  const entries = pageEntries(model);
  const byId = new Map(entries.map((entry) => [entry.id, entry.cell]));
  const visible = entries.filter(({ id, cell }) => id !== "0" && attr(cell, "parent") !== "0" && isVisible(cell, byId));
  const frameName = decorationName("frame", byId);
  const captionName = decorationName("caption", byId);
  const route = routeLookup(byId);
  const background = attr(model, "background") ?? "";
  const rim = /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(background) ? background : "#ffffff";
  const columns = Math.min(frames.length, width >= height ? 2 : 3);
  const rows = Math.ceil(frames.length / columns);
  const tileHeight = captionHeight + height;
  const serializer = new XMLSerializer();
  const parts: string[] = [];
  const dark = isDarkBackground(attr(model, "background"));
  const captionColor = dark ? "#CBD5E1" : "#334155";
  const frameColor = dark ? "#334155" : "#CBD5E1";
  const pageWidth = GAP + columns * (width + GAP);
  if (review) {
    parts.push(`<mxCell id="storyboard-title" value="Storyboard · Static estimates" style="text;align=left;verticalAlign=middle;fontSize=24;fontStyle=1;fontColor=${captionColor};" vertex="1" parent="1"><mxGeometry x="${GAP}" y="24" width="${width}" height="36" as="geometry"/></mxCell>`);
  }

  frames.forEach((frame, index) => {
    const prefix = `f${index + 1}-`;
    const clones = new Map(visible.map(({ id }) => [id, `${prefix}${id}`]));
    const ox = GAP + (index % columns) * (width + GAP);
    const oy = GAP + Math.floor(index / columns) * (tileHeight + GAP);
    const seconds = frame.kinds
      ? (frame.time / 1000).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 4, useGrouping: false })
      : (frame.time / 1000).toFixed(1);
    const caption = `${index + 1} · ${seconds}s · ${frame.label}`;
    let next = 0;
    const tile: Tile = { route, ids: byId, offset: [ox, oy + captionHeight], fresh: (kind) => prefix + decorationName(`${kind}-${++next}`, byId) };
    parts.push(
      `<mxCell id="${prefix}${frameName}" value="" style="rounded=1;absoluteArcSize=1;arcSize=16;fillColor=none;strokeColor=${frameColor};dashed=1;" vertex="1" parent="1"><mxGeometry x="${ox}" y="${oy + captionHeight}" width="${width}" height="${height}" as="geometry"/></mxCell>`,
      `<mxCell id="${prefix}${captionName}" value="${escapeXml(caption)}" style="text;html=1;align=left;verticalAlign=middle;whiteSpace=wrap;fontSize=22;fontStyle=1;fontColor=${captionColor};" vertex="1" parent="1"><mxGeometry x="${ox}" y="${oy}" width="${width}" height="${captionHeight - 8}" as="geometry"/></mxCell>`,
    );
    for (const entry of visible) {
      const element = storyboardCell(entry, clones, ...tile.offset);
      const cell = element.tagName === "mxCell" ? element : firstByTag(element, "mxCell")!;
      applyFrameStyle(cell, entry.id, frame, byId, route);
      const shaft = clippedShaft(cell, entry.id, frame, tile);
      parts.push(...shaft, serializer.serializeToString(element as never));
    }
    for (const marker of frame.markers ?? []) parts.push(markerXml(marker, tile, rim, frame));
  });

  const pageHeight = GAP + rows * (tileHeight + GAP);
  const backgroundAttr = background ? ` background="${escapeXml(background)}"` : "";
  return [
    '<mxfile host="drawme">',
    '<diagram name="Storyboard">',
    `<mxGraphModel grid="0" page="1" pageScale="1" pageWidth="${pageWidth}" pageHeight="${pageHeight}"${backgroundAttr}>`,
    '<root><mxCell id="0"/><mxCell id="1" parent="0"/>',
    ...parts,
    "</root></mxGraphModel></diagram></mxfile>",
    "",
  ].join("\n");
}
