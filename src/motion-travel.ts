import type { Element } from "@xmldom/xmldom";
import { attr, type DomEl } from "./dom";
import { styleNum, type Point } from "./geometry";
import { opacityAt, SVG_NS, svgInherited, svgPresentation, travelTerminals } from "./motion";
import {
  DEFAULT_TRAVEL_EASE, MOTION_COLOR, MOTION_CURVES, MOTION_RANGES, POPS, SLIDES,
  type Ease, type LayerContext, type ScheduledStep, type Timeline, type TravelDot, type TravelLeg,
} from "./motion-contract";

function pulseDuration(duration: number): number {
  return Math.min(150, duration * 0.12);
}

function canPulse(tl: Timeline, target: string | null, time: number): boolean {
  if (!target || tl.cells.get(target)?.kind !== "vertex") return false;
  const seen = new Set<string>();
  for (let id: string | null = target; id && !seen.has(id); id = tl.cells.get(id)?.parent ?? null) {
    if (opacityAt(tl, id, time) <= 0) return false;
    seen.add(id);
  }
  return true;
}

function chainDots(tl: Timeline, scheduled: ScheduledStep, ids: string[]): TravelDot {
  const { start, end, duration, step, color } = scheduled;
  const tail = pulseDuration(duration);
  const movementEnd = end - tail;
  const slot = (movementEnd - start) / ids.length;
  const legs = ids.map((edgeId, i): TravelLeg => {
    const nextEdgeId = ids[i + 1] ?? null;
    const bridgeEnd = nextEdgeId === null ? movementEnd : start + (i + 1) * slot;
    const arrival = nextEdgeId === null ? movementEnd : bridgeEnd - slot * 0.1;
    const pulseEnd = nextEdgeId === null ? end : Math.min(end, arrival + tail);
    const { target, reversed } = travelTerminals(tl.cells.get(edgeId)!);
    return {
      edgeId, nextEdgeId, reversed, start: start + i * slot, arrival, bridgeEnd,
      pulseEnd: canPulse(tl, target, arrival) ? pulseEnd : arrival,
      ease: step.ease ?? DEFAULT_TRAVEL_EASE,
    };
  });
  return { color, legs };
}

function independentDots(tl: Timeline, scheduled: ScheduledStep, edgeId: string, index: number): TravelDot[] {
  const { color, duration, stagger, step } = scheduled;
  const start = scheduled.start + index * stagger;
  const end = start + duration;
  const enhanced = tl.version === 2;
  const tail = enhanced ? pulseDuration(duration) : 0;
  const movementEnd = end - tail;
  const count = enhanced ? step.dots ?? MOTION_RANGES.dots.default : 1;
  const spread = count > 1 ? (movementEnd - start) * 0.3 : 0;
  const stride = count > 1 ? spread / (count - 1) : 0;
  const { reversed, target } = enhanced ? travelTerminals(tl.cells.get(edgeId)!) : { reversed: false, target: null };
  return Array.from({ length: count }, (_unused, i): TravelDot => {
    const arrival = movementEnd - (spread - i * stride);
    const pulseEnd = i === count - 1 ? end : Math.min(end, arrival + tail);
    return { color, legs: [{
      edgeId, nextEdgeId: null, reversed, start: start + i * stride, arrival, bridgeEnd: arrival,
      pulseEnd: canPulse(tl, target, arrival) ? pulseEnd : arrival,
      ease: enhanced ? step.ease ?? DEFAULT_TRAVEL_EASE : "linear",
    }] };
  });
}

/** Physical dots and absolute movement/arrival windows, shared with static review. */
export function travelDots(tl: Timeline): TravelDot[] {
  const dots: TravelDot[] = [];
  for (const scheduled of tl.steps) {
    if (scheduled.step.effect !== "travel") continue;
    const ids = scheduled.step.cells ?? [];
    if (tl.version === 2 && scheduled.step.route === "chain") dots.push(chainDots(tl, scheduled, ids));
    else for (const [i, id] of ids.entries()) dots.push(...independentDots(tl, scheduled, id, i));
  }
  return dots;
}

// Draw.io exports paths and affine transforms, not graph-coordinate waypoints.
// Keep curves as curves. Each SMIL motion adds one displacement in the dot's
// own paint space, so the browser measures each leg's exact arc length.
type Matrix = readonly [number, number, number, number, number, number];
type Parented = DomEl & { parentNode: Parented | null };
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const ZERO: Point = [0, 0];

function multiply([a, b, c, d, x, y]: Matrix, [e, f, g, h, v, w]: Matrix): Matrix {
  return [a * e + c * f, b * e + d * f, a * g + c * h, b * g + d * h, a * v + c * w + x, b * v + d * w + y];
}

function transform([a, b, c, d, x, y]: Matrix, [u, v]: Point): Point {
  return [a * u + c * v + x, b * u + d * v + y];
}

function determinant([a, b, c, d]: Matrix): number { return a * d - b * c; }

function inverse([a, b, c, d, x, y]: Matrix): Matrix {
  const det = a * d - b * c;
  if (!Number.isFinite(det) || det === 0) throw new Error("singular SVG transform");
  return [d / det, -b / det, -c / det, a / det, (c * y - d * x) / det, (b * x - a * y) / det];
}

const NUMBER = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/g;
const PATH_TOKEN = new RegExp(`${NUMBER.source}|[a-z]`, "gi");
const SEPARATOR = /^[\s,]*$/;

function tokens(text: string, pattern: RegExp): string[] {
  const result: string[] = [];
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    if (!SEPARATOR.test(text.slice(end, match.index))) throw new Error("invalid SVG geometry");
    result.push(match[0]);
    end = match.index + match[0].length;
  }
  if (!SEPARATOR.test(text.slice(end))) throw new Error("invalid SVG geometry");
  return result;
}

function rotate(angle: number, x: number, y: number): Matrix {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return [cos, sin, -sin, cos, x - x * cos + y * sin, y - x * sin - y * cos];
}

const TRANSFORM_ARGS = new Map(Object.entries({ matrix: [6], translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewX: [1], skewY: [1] }));

function operation(name: string, v: number[]): Matrix {
  if (!TRANSFORM_ARGS.get(name)?.includes(v.length)) throw new Error("unsupported SVG transform");
  const [x, y, z] = v;
  const angle = x * Math.PI / 180;
  switch (name) {
    case "matrix": return [x, y, z, v[3], v[4], v[5]];
    case "translate": return [1, 0, 0, 1, x, y ?? 0];
    case "scale": return [x, 0, 0, y ?? x, 0, 0];
    case "rotate": return rotate(angle, y ?? 0, z ?? 0);
    case "skewX": return [1, 0, Math.tan(angle), 1, 0, 0];
    default: return [1, Math.tan(angle), 0, 1, 0, 0]; // skewY
  }
}

function localMatrix(element: DomEl): Matrix {
  const text = svgPresentation(element, "transform") ?? "";
  if (text === "none") return IDENTITY;
  const transforms = /([a-zA-Z]+)\s*\(([^()]*)\)/g;
  let end = 0;
  let matrix = IDENTITY;
  for (const match of text.matchAll(transforms)) {
    if (!SEPARATOR.test(text.slice(end, match.index))) throw new Error("invalid SVG transform");
    const next = operation(match[1], tokens(match[2], NUMBER).map(Number));
    matrix = multiply(matrix, next);
    end = match.index + match[0].length;
  }
  if (!SEPARATOR.test(text.slice(end)) || !matrix.every(Number.isFinite)) throw new Error("invalid SVG transform");
  return matrix;
}

function sceneTransforms(root: DomEl): (element: DomEl) => Matrix {
  const cache = new Map<DomEl, Matrix>([[root, IDENTITY]]);
  return (element) => {
    const parents: DomEl[] = [];
    let node = element as Parented | null;
    while (node && !cache.has(node)) {
      parents.push(node);
      node = node.parentNode;
    }
    let matrix = node ? cache.get(node)! : IDENTITY;
    for (const parent of parents.reverse()) {
      matrix = multiply(matrix, localMatrix(parent));
      cache.set(parent, matrix);
    }
    return matrix;
  };
}

interface Segment { command: string; args: number[]; points: Point[] }
interface Shaft { start: Point; segments: Segment[] }
const PATH_ARGS = new Map(Object.entries({ M: 2, L: 2, H: 1, V: 1, Q: 4, T: 2, C: 6, S: 4, A: 7 }));

function readSegment(command: string, values: number[], origin: Point): Segment {
  const upper = command.toUpperCase();
  const relative = upper !== command;
  const [x, y] = relative ? origin : ZERO;
  if (upper === "H") return { command: "L", args: [], points: [[x + values[0], origin[1]]] };
  if (upper === "V") return { command: "L", args: [], points: [[origin[0], y + values[0]]] };
  const argCount = upper === "A" ? 5 : 0;
  const points: Point[] = [];
  for (let i = argCount; i < values.length; i += 2) points.push([x + values[i], y + values[i + 1]]);
  return { command: upper, args: values.slice(0, argCount), points };
}

function coordinates(pieces: string[], offset: number, count: number): number[] {
  const values = pieces.slice(offset, offset + count).map(Number);
  if (values.length !== count || !values.every(Number.isFinite)) throw new Error("invalid shaft path coordinates");
  return values;
}

function readShaft(path: DomEl): Shaft {
  const pieces = tokens(attr(path, "d") ?? "", PATH_TOKEN);
  const segments: Segment[] = [];
  let start: Point | undefined;
  let cursor = ZERO;
  let command = "";
  let i = 0;
  while (i < pieces.length) {
    if (/^[a-z]$/i.test(pieces[i])) command = pieces[i++];
    const count = PATH_ARGS.get(command.toUpperCase());
    if (count === undefined) throw new Error("unsupported shaft path command");
    const segment = readSegment(command, coordinates(pieces, i, count), cursor);
    cursor = segment.points.at(-1)!;
    if (segment.command === "M") {
      if (start) throw new Error("shaft path has more than one subpath");
      start = cursor;
      command = command === "M" ? "L" : "l";
    } else if (start) segments.push(segment);
    else throw new Error("shaft path must start with a move");
    i += count;
  }
  if (!start || !segments.length) throw new Error("shaft path has no continuous line");
  return { start, segments };
}

/** Transform the ellipse axes and recover its principal axes; reflect the sweep if needed. */
function transformedArc([rx, ry, angle, large, sweep]: number[], matrix: Matrix): number[] {
  const a = angle * Math.PI / 180;
  const linear: Matrix = [matrix[0], matrix[1], matrix[2], matrix[3], 0, 0];
  const [x, y] = transform(linear, [rx * Math.cos(a), rx * Math.sin(a)]);
  const [u, v] = transform(linear, [-ry * Math.sin(a), ry * Math.cos(a)]);
  const xx = x * x + u * u, yy = y * y + v * v, xy = x * y + u * v;
  const major = Math.sqrt((xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2);
  const minor = major ? Math.abs(x * v - y * u) / major : 0;
  return [major, minor, Math.atan2(2 * xy, xx - yy) * 90 / Math.PI, large, determinant(matrix) < 0 ? 1 - sweep : sweep];
}

function sceneShaft(path: DomEl, matrix: Matrix): Shaft {
  const { start, segments } = readShaft(path);
  return {
    start: transform(matrix, start),
    segments: segments.map(({ command, args, points }) => ({
      command, args: command === "A" ? transformedArc(args, matrix) : args,
      points: points.map((point) => transform(matrix, point)),
    })),
  };
}

function shaftEnd(shaft: Shaft): Point { return shaft.segments.at(-1)!.points.at(-1)!; }
function distance(a: Point, b: Point): number { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

function joinShafts(paths: Shaft[]): Shaft {
  const [first, ...rest] = paths;
  if (!first) throw new Error("no painted shaft");
  const segments = first.segments.slice();
  let end = shaftEnd(first);
  for (const path of rest) {
    if (distance(end, path.start) > 0.05) throw new Error("painted shaft segments are disconnected");
    // Reset shorthand curve reflection at the original subpath start.
    segments.push({ command: "L", args: [], points: [path.start] });
    for (const part of path.segments) segments.push(part);
    end = shaftEnd(path);
  }
  return { start: first.start, segments };
}

function paintedRadius(path: DomEl, matrix: Matrix, c: LayerContext, edgeId: string): number {
  const declared = svgInherited(path, c.root, "stroke-width");
  const length = declared?.match(/^([\d.]+)(?:px)?$/)?.[1];
  const width = length === undefined ? styleNum(c.motion.timeline.cells.get(edgeId)!.style, "strokeWidth") ?? 1 : Number(length);
  const scale = svgPresentation(path, "vector-effect") === "non-scaling-stroke" ? 1 : Math.sqrt(Math.abs(determinant(matrix)));
  const effective = Number.isFinite(width * scale) ? width * scale : 1;
  return Math.min(10, Math.max(2, 2 * effective));
}

interface TransformWindow { start: number; end: number }

function transformingGroups(c: LayerContext): Map<DomEl, TransformWindow[]> {
  const groups = new Map<DomEl, TransformWindow[]>();
  for (const { step, start, duration, stagger } of c.motion.timeline.steps) {
    const scales = POPS.has(step.effect) && (step.scale ?? MOTION_RANGES.scale.default) < 1;
    const slides = SLIDES.has(step.effect) && (step.distance ?? MOTION_RANGES.distance.default) > 0;
    if (!scales && !slides) continue;
    for (const [i, id] of (step.cells ?? []).entries()) {
      const group = c.groups.get(id)!;
      const begin = start + i * stagger;
      const windows = groups.get(group) ?? [];
      windows.push({ start: begin, end: begin + duration });
      groups.set(group, windows);
    }
  }
  return groups;
}

function* movingAncestors(group: DomEl, windows: Map<DomEl, TransformWindow[]>): Iterable<[DomEl, TransformWindow[]]> {
  for (let node: Parented | null = group as Parented; node; node = node.parentNode) {
    const transforms = windows.get(node);
    if (transforms) yield [node, transforms];
  }
}

function travelSpace(c: LayerContext, legs: TravelLeg[], windows: Map<DomEl, TransformWindow[]>): DomEl {
  if (!windows.size) return c.root;
  const start = legs[0].start, end = legs.at(-1)!.arrival;
  for (const { edgeId } of legs) {
    const edge = c.groups.get(edgeId)!;
    for (const [ancestor, transforms] of movingAncestors(edge, windows)) {
      if (legs.length === 1) return edge;
      // A chain uses root-space paths and bridges. CSS can move those paths
      // during travel, or override an authored transform even after settling.
      if (transforms.some((window) => window.start < end && start < window.end)
        || localMatrix(ancestor).some((value, i) => value !== IDENTITY[i])) {
        throw new Error(`connector '${edgeId}' cannot carry a travel chain through moving cell '${attr(ancestor, "data-cell-id")}'; use independent travel or keep that group's coordinate space stationary`);
      }
    }
  }
  return c.root;
}

interface PaintedRoute { shaft: Shaft; startRadius: number; endRadius: number }

function sceneRoutes(c: LayerContext, rootMatrix: (element: DomEl) => Matrix): (id: string, space: DomEl) => PaintedRoute {
  const cache = new Map<DomEl, Map<string, PaintedRoute>>();
  return (id, space) => {
    const routes = cache.get(space) ?? new Map<string, PaintedRoute>();
    const previous = routes.get(id);
    if (previous) return previous;
    const { shafts } = c.parts(id);
    const matrix = space === c.root ? rootMatrix : sceneTransforms(space);
    try {
      const shaft = joinShafts(shafts.map((path) => sceneShaft(path, matrix(path))));
      if (!shaft.segments.some(({ points }) => points.some((point) => distance(shaft.start, point) > 0))) {
        throw new Error("shaft path has no measurable line");
      }
      const first = shafts[0], last = shafts.at(-1)!;
      const route = { shaft, startRadius: paintedRadius(first, matrix(first), c, id), endRadius: paintedRadius(last, matrix(last), c, id) };
      routes.set(id, route);
      cache.set(space, routes);
      return route;
    } catch (error) {
      throw new Error(`connector '${id}' cannot carry a travelling dot: ${(error as Error).message}`, { cause: error });
    }
  };
}

// Clock values (unlike path coordinates) cannot use exponent notation in SMIL.
function decimal(n: number): string {
  if (!Number.isFinite(n)) throw new Error("non-finite SVG travel geometry or time");
  const text = String(n);
  const [mantissa, exponent] = text.split("e-");
  if (!exponent) return text;
  const negative = mantissa.startsWith("-");
  const digits = mantissa.replace(/[-.]/g, "");
  return `${negative ? "-" : ""}0.${"0".repeat(Number(exponent) - 1)}${digits}`;
}

function pathData(shaft: Shaft, [x, y]: Point): string {
  const point = ([u, v]: Point) => `${decimal(u - x)} ${decimal(v - y)}`;
  const body = shaft.segments.map(({ command, args, points }) => [command, ...args.map(decimal), ...points.map(point)].join(" "));
  return [`M ${point(shaft.start)}`, ...body].join(" ");
}

type Key<T> = { time: number; value: T; ease?: Ease };

function keyAttributes<T>(tl: Timeline, keys: Key<T>[], valueAttr: string, mode: "linear" | "discrete" | "spline") {
  // Coalesce only actual boundary ties. Rounding milliseconds or percentages
  // turns short, otherwise valid steps into malformed SMIL keyTimes.
  const normalized = new Map<number, Key<T>>();
  for (const key of keys) normalized.set(key.time / tl.durationMs, key);
  const entries = Array.from(normalized);
  const attrs = {
    dur: `${decimal(tl.durationMs)}ms`, repeatCount: tl.loop ? "indefinite" : "1", fill: "freeze", calcMode: mode,
    keyTimes: entries.map(([fraction]) => decimal(fraction)).join(";"),
    [valueAttr]: entries.map(([, { value }]) => String(value)).join(";"),
  };
  if (mode === "spline") attrs.keySplines = entries.slice(0, -1).map(([, { ease }]) => spline(ease)).join(";");
  return attrs;
}

function spline(ease: Ease = "linear"): string {
  return ease === "linear" ? "0 0 1 1" : MOTION_CURVES[ease].join(" ");
}

function svgElement(c: LayerContext, name: string, attrs: Record<string, string>, parent: DomEl | Element): Element {
  const element = c.doc.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  (parent as Element).appendChild(element);
  return element;
}

function animate(c: LayerContext, parent: Element, attributeName: string, keys: Key<number | string>[], mode: "linear" | "discrete" | "spline" = "linear"): void {
  if (keys.every(({ value }) => value === keys[0]?.value)) return;
  svgElement(c, "animate", { attributeName, ...keyAttributes(c.motion.timeline, keys, "values", mode) }, parent);
}

interface TrackPlacement { from: Point; to: Point; fromRadius: number; toRadius: number }

function placement(shaft: Shaft, route: PaintedRoute, reversed: boolean): TrackPlacement {
  const end = shaftEnd(shaft);
  return reversed
    ? { from: end, to: shaft.start, fromRadius: route.endRadius, toRadius: route.startRadius }
    : { from: shaft.start, to: end, fromRadius: route.startRadius, toRadius: route.endRadius };
}

function addMovement(c: LayerContext, circle: Element, path: string, leg: Pick<TravelLeg, "start" | "arrival" | "reversed" | "ease">): void {
  const { start, arrival, reversed, ease } = leg;
  if (!(arrival > start)) return;
  const from = reversed ? 1 : 0;
  const keys = [
    { time: 0, value: from }, { time: start, value: from, ease },
    { time: arrival, value: 1 - from }, { time: c.motion.durationMs, value: 1 - from },
  ];
  svgElement(c, "animateMotion", { path, additive: "sum", ...keyAttributes(c.motion.timeline, keys, "keyPoints", "spline") }, circle);
}

function ringColor(model: DomEl): string {
  const bg = attr(model, "background")?.trim();
  if (!bg || !MOTION_COLOR.test(bg)) return "#ffffff";
  if (bg.length === 4 || bg.length === 7) return bg;
  const alphaDigits = bg.length === 5 ? 1 : 2;
  return /^f{1,2}$/i.test(bg.slice(-alphaDigits)) ? bg.slice(0, -alphaDigits) : "#ffffff";
}

interface PlacedLeg { leg: TravelLeg; route: PaintedRoute; place: TrackPlacement }

function renderDot(c: LayerContext, parent: Element, color: string, ring: string, legs: PlacedLeg[]): void {
  const first = legs[0], last = legs.at(-1)!;
  const { start } = first.leg;
  const { arrival } = last.leg;
  const fade = Math.min(75, (first.leg.arrival - start) * 0.08, (arrival - last.leg.start) * 0.08);
  const circle = svgElement(c, "circle", {
    cx: decimal(first.place.from[0]), cy: decimal(first.place.from[1]), r: decimal(first.place.fromRadius),
    fill: color, stroke: ring, "stroke-width": "1.5", opacity: "0", "data-drawme-dot": "1",
  }, parent);
  if (!(fade > 0)) return;
  const radii: Key<number>[] = [{ time: 0, value: first.place.fromRadius }];
  for (const [index, { leg, route, place }] of legs.entries()) {
    addMovement(c, circle, pathData(route.shaft, place.from), leg);
    radii.push({ time: leg.start, value: place.fromRadius, ease: leg.ease });
    const next = legs[index + 1];
    radii.push({ time: leg.arrival, value: place.toRadius, ease: next ? leg.ease : undefined });
    if (next && distance(place.to, next.place.from) > 0) {
      const bridge: Shaft = { start: place.to, segments: [{ command: "L", args: [], points: [next.place.from] }] };
      addMovement(c, circle, pathData(bridge, place.to), { start: leg.arrival, arrival: leg.bridgeEnd, reversed: false, ease: leg.ease });
    }
  }
  radii.push({ time: c.motion.durationMs, value: last.place.toRadius });
  animate(c, circle, "r", radii, "spline");
  animate(c, circle, "opacity", [
    { time: 0, value: 0 }, { time: start, value: 0 }, { time: start + fade, value: 1 },
    { time: arrival - fade, value: 1 }, { time: arrival, value: 0 }, { time: c.motion.durationMs, value: 0 },
  ]);
}

interface Pulse { start: number; end: number; at: Point; color: string }
interface PulseSegment { start: number; end: number; from: number; to: number; pulse: Pulse }

function pulseStrength(segment: PulseSegment | undefined, t: number): number {
  if (!segment) return 0;
  const { start, end, from, to } = segment;
  return from + (to - from) * ((t - start) / (end - start));
}

function stronger(a: PulseSegment | undefined, b: PulseSegment | undefined, start: number, end: number, out: PulseSegment[]): void {
  const af = pulseStrength(a, start), at = pulseStrength(a, end);
  const bf = pulseStrength(b, start), bt = pulseStrength(b, end);
  if (a && af >= bf && at >= bt) out.push({ start, end, from: af, to: at, pulse: a.pulse });
  else if (b && bf >= af && bt >= at) out.push({ start, end, from: bf, to: bt, pulse: b.pulse });
  else if (a && b) {
    const u = (af - bf) / (af - bf - at + bt);
    const cross = start + (end - start) * u;
    const strength = af + (at - af) * u;
    const [left, right] = af >= bf ? [a.pulse, b.pulse] : [b.pulse, a.pulse];
    if (cross > start) out.push({ start, end: cross, from: Math.max(af, bf), to: strength, pulse: left });
    if (cross < end) out.push({ start: cross, end, from: strength, to: Math.max(at, bt), pulse: right });
  }
}

function strongestSegments(a: PulseSegment[], b: PulseSegment[]): PulseSegment[] {
  const times = new Set<number>();
  for (const list of [a, b]) for (const segment of list) {
    times.add(segment.start);
    times.add(segment.end);
  }
  const boundaries = Array.from(times).sort((x, y) => x - y);
  const out: PulseSegment[] = [];
  let ai = 0, bi = 0;
  for (let i = 1; i < boundaries.length; i++) {
    const start = boundaries[i - 1];
    while (a[ai] && a[ai].end <= start) ai++;
    while (b[bi] && b[bi].end <= start) bi++;
    stronger(a[ai]?.start <= start ? a[ai] : undefined, b[bi]?.start <= start ? b[bi] : undefined, start, boundaries[i], out);
  }
  return out;
}

// Take the pointwise maximum of the triangle pulses. The SVG paints only
// one halo per receiver, so several arrivals cannot stack paint or transforms.
function pulseEnvelope(pulses: Pulse[]): PulseSegment[] {
  if (!pulses.length) return [];
  if (pulses.length === 1) {
    const [pulse] = pulses;
    const { start, end } = pulse;
    const mid = start + (end - start) * 0.35;
    if (mid === start || mid === end) return [];
    return [{ start, end: mid, from: 0, to: 0.85, pulse }, { start: mid, end, from: 0.85, to: 0, pulse }];
  }
  const mid = Math.floor(pulses.length / 2);
  return strongestSegments(pulseEnvelope(pulses.slice(0, mid)), pulseEnvelope(pulses.slice(mid)));
}

function pulseAnchor(c: LayerContext, leg: TravelLeg, fallback: Point, matrix: (element: DomEl) => Matrix): Point {
  const parts = c.parts(leg.edgeId);
  const decor = leg.reversed ? parts.sourceDecor[0] : parts.targetDecor[0];
  if (!decor) return fallback;
  // The tip of a closed draw.io arrow normally leads its path. Open or
  // unrecognized decorations fall back to the painted shaft terminal.
  const d = attr(decor, "d") ?? "";
  if (!/[zZ]\s*$/.test(d)) return fallback;
  const [move, x, y] = d.trimStart().match(PATH_TOKEN) ?? [];
  if (move?.toUpperCase() !== "M" || !Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) return fallback;
  return transform(matrix(decor), [Number(x), Number(y)]);
}

function queuePulse(c: LayerContext, leg: TravelLeg, terminal: Point, color: string, pulses: Map<string, Pulse[]>, matrix: (element: DomEl) => Matrix): void {
  const { edgeId, arrival, pulseEnd } = leg;
  if (pulseEnd <= arrival) return;
  const target = travelTerminals(c.motion.timeline.cells.get(edgeId)!).target!;
  const group = c.groups.get(target);
  if (!group) return;
  const at = transform(inverse(matrix(group)), pulseAnchor(c, leg, terminal, matrix));
  const entry = { at, color, start: arrival, end: pulseEnd };
  const list = pulses.get(target);
  if (list) list.push(entry);
  else pulses.set(target, [entry]);
}

function pulseKeys<T extends string | number>(envelope: PulseSegment[], total: number, get: (segment: PulseSegment) => T): Key<T>[] {
  const first = get(envelope[0]);
  const keys: Key<T>[] = [{ time: 0, value: first }];
  for (const segment of envelope) {
    const value = get(segment);
    if (keys.at(-1)!.value !== value) keys.push({ time: segment.start, value });
  }
  keys.push({ time: total, value: keys.at(-1)!.value });
  return keys;
}

function renderPulse(c: LayerContext, group: DomEl, pulses: Pulse[]): void {
  const envelope = pulseEnvelope(pulses);
  if (!envelope.length) return;
  const total = c.motion.durationMs;
  const { at, color } = envelope[0].pulse;
  const halo = svgElement(c, "circle", {
    cx: decimal(at[0]), cy: decimal(at[1]), r: "8", fill: "none", stroke: color, "stroke-width": "2",
    opacity: "0", "pointer-events": "none", "aria-hidden": "true", "data-drawme-arrival": "1",
  }, group);
  const keys = [{ time: 0, value: 0 }];
  for (const segment of envelope) keys.push({ time: segment.start, value: segment.from }, { time: segment.end, value: segment.to });
  keys.push({ time: total, value: 0 });
  animate(c, halo, "opacity", keys);
  animate(c, halo, "cx", pulseKeys(envelope, total, (s) => s.pulse.at[0]), "discrete");
  animate(c, halo, "cy", pulseKeys(envelope, total, (s) => s.pulse.at[1]), "discrete");
  animate(c, halo, "stroke", pulseKeys(envelope, total, (s) => s.pulse.color), "discrete");
}

export function applyTravel(c: LayerContext): void {
  if (c.motion.timeline.version !== 2) return;
  const dots = travelDots(c.motion.timeline);
  if (!dots.length) return;
  const matrix = sceneTransforms(c.root);
  const routeFor = sceneRoutes(c, matrix);
  const windows = transformingGroups(c);
  const overlays = new Map<DomEl, Element>();
  const ring = ringColor(c.model);
  const pulses = new Map<string, Pulse[]>();
  for (const { color, legs } of dots) {
    const space = travelSpace(c, legs, windows);
    const placed = legs.map((leg): PlacedLeg => {
      const route = routeFor(leg.edgeId, space);
      return { leg, route, place: placement(route.shaft, route, leg.reversed) };
    });
    const overlay = overlays.get(space) ?? svgElement(c, "g", { "aria-hidden": "true", "pointer-events": "none" }, space);
    overlays.set(space, overlay);
    renderDot(c, overlay, color, ring, placed);
    for (const { leg, place } of placed) queuePulse(c, leg, transform(matrix(space), place.to), color, pulses, matrix);
  }
  for (const [id, arrivals] of pulses) renderPulse(c, c.groups.get(id)!, arrivals);
  c.addCss("@media (prefers-reduced-motion: reduce) { [data-drawme-dot], [data-drawme-arrival] { display: none !important; } }");
}
