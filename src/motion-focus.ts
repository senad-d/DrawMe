import type { Element } from "@xmldom/xmldom";
import { type DomEl, attr, elemChildren } from "./dom";
import { SVG_NS, easeCss, easedFraction, motionPercent, svgInherited, svgPresentation } from "./motion";
import { MOTION_RANGES, type Ease, type LayerContext, type ScheduledStep, type Timeline } from "./motion-contract";

interface Peak {
  color: string;
  radius: number;
}

interface FocusPoint {
  time: number;
  peak: Peak | null;
  ease?: Ease;
}

interface FocusTrack {
  points: FocusPoint[];
  final: Peak | null;
}

interface FocusEvent {
  start: number;
  scheduled: ScheduledStep;
}

const PEAK_FRACTION = 0.4;
const VERTEX_SCALE = 1.04;
const focusTracks = new WeakMap<Timeline, Map<string, FocusTrack>>();

function eventsByCell(timeline: Timeline): Map<string, FocusEvent[]> {
  const events = new Map<string, FocusEvent[]>();
  for (const scheduled of timeline.steps) {
    if (scheduled.step.effect !== "highlight" && scheduled.step.effect !== "release") continue;
    for (const [i, id] of (scheduled.step.cells ?? []).entries()) {
      const event = { start: scheduled.start + i * scheduled.stagger, scheduled };
      const list = events.get(id);
      if (list) list.push(event);
      else events.set(id, [event]);
    }
  }
  return events;
}

function put(points: FocusPoint[], point: FocusPoint): void {
  if (points.at(-1)?.time === point.time) points[points.length - 1] = point;
  else points.push(point);
}

function appendPulses(points: FocusPoint[], { start, scheduled }: FocusEvent, enhanced: boolean): void {
  const { step, duration, color } = scheduled;
  const repeat = enhanced ? step.repeat ?? MOTION_RANGES.repeat.default : 1;
  const peak = { color, radius: (enhanced ? step.glowRadius : undefined) ?? MOTION_RANGES.glowRadius.default };
  const ease = enhanced ? step.ease : undefined;
  for (let i = 0; i < repeat; i++) {
    const sustain = enhanced && step.sustain && i + 1 === repeat;
    const peakTime = start + duration * ((i + PEAK_FRACTION) / repeat);
    put(points, { time: start + duration * (i / repeat), peak: null, ease: ease ?? "easeOut" });
    put(points, { time: peakTime, peak, ease: sustain ? undefined : ease ?? "easeInOut" });
    if (!sustain) put(points, { time: start + duration * ((i + 1) / repeat), peak: null });
  }
}

function buildTrack(timeline: Timeline, events: FocusEvent[]): FocusTrack {
  const points: FocusPoint[] = [{ time: 0, peak: null }];
  events.sort((a, b) => a.start - b.start || a.scheduled.index - b.scheduled.index);
  for (const event of events) {
    const { start, scheduled: { step, duration } } = event;
    if (step.effect === "highlight") {
      appendPulses(points, event, timeline.version === 2);
    } else {
      put(points, { time: start, peak: points.at(-1)!.peak, ease: step.ease ?? "easeInOut" });
      put(points, { time: start + duration, peak: null });
    }
  }
  const final = points.at(-1)!.peak;
  if (timeline.fadeMs > 0 && final) {
    const fadeStart = Math.max(timeline.sequenceMs, timeline.durationMs - timeline.fadeMs);
    put(points, { time: fadeStart, peak: final, ease: "easeInOut" });
    put(points, { time: timeline.durationMs, peak: null });
  } else {
    put(points, { time: timeline.durationMs, peak: final });
  }
  return { points, final };
}

function tracksFor(timeline: Timeline): Map<string, FocusTrack> {
  const cached = focusTracks.get(timeline);
  if (cached) return cached;
  const tracks = new Map<string, FocusTrack>();
  for (const [id, events] of eventsByCell(timeline)) tracks.set(id, buildTrack(timeline, events));
  focusTracks.set(timeline, tracks);
  return tracks;
}

function pointAt(points: FocusPoint[], time: number): number {
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (points[mid].time <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Sample actual time in one iteration; sequenceMs is the state before any wrap fade. */
export function focusAt(timeline: Timeline, id: string, time: number): { strength: number; color: string } | null {
  const points = tracksFor(timeline).get(id)?.points;
  if (!points || time < 0) return null;
  const i = pointAt(points, time);
  const from = points[i];
  const to = points[i + 1];
  const peak = from.peak ?? to?.peak;
  if (!peak) return null;
  let strength = from.peak ? 1 : 0;
  if (to && Boolean(from.peak) !== Boolean(to.peak)) {
    const progress = easedFraction(from.ease ?? "linear", (time - from.time) / (to.time - from.time));
    strength = from.peak ? 1 - progress : progress;
  }
  return strength > 0 ? { strength, color: peak.color } : null;
}

const NON_ART = new Set(["defs", "style", "title", "desc", "metadata", "mask", "clipPath"]);
const SHAFT_TRANSFORMS = ["transform", "transform-box", "transform-origin", "opacity"] as const;
// Clip the path before the parent filter runs, so the glow can spread outside
// the reveal mask but cannot originate from the unrevealed part of the shaft.
const SHAFT_PAINT = ["mask", "clip-path", "stroke-dasharray", "stroke-dashoffset", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-opacity", "vector-effect"] as const;

function glow(peak: Peak | null): string {
  return peak?.radius ? `drop-shadow(0px 0px ${peak.radius}px ${peak.color})` : "none";
}

function focusCss(c: LayerContext, track: FocusTrack, name: string, style: (peak: Peak | null) => string): void {
  const { durationMs, loop } = c.motion.timeline;
  const keyframes = track.points.map(({ time, peak, ease }) => {
    const timing = ease ? ` animation-timing-function: ${easeCss(ease)};` : "";
    return `    ${motionPercent(time, durationMs)} { ${style(peak)}${timing} }`;
  });
  const selector = `[data-drawme-focus="${name}"]`;
  c.addCss(`${selector} { ${style(track.final)} }
@media (prefers-reduced-motion: no-preference) {
  ${selector} { animation: ${name} ${durationMs}ms linear ${loop ? "infinite" : "1"} both; }
  @keyframes ${name} {
${keyframes.join("\n")}
  }
}`);
}

function wrapPaintRuns(c: LayerContext, root: DomEl, exclude: (node: DomEl) => boolean, accept: (wrapper: Element) => void): void {
  // Keep excluded art at its original stacking position, even inside a translated group.
  const mixed = new WeakMap<DomEl, boolean>();
  const hasExcluded = (node: DomEl): boolean => {
    const known = mixed.get(node);
    if (known !== undefined) return known;
    const result = exclude(node) || elemChildren(node).some(hasExcluded);
    mixed.set(node, result);
    return result;
  };
  const wrap = (parent: DomEl): void => {
    let wrapper: Element | null = null;
    const runs: Element[] = [];
    for (const child of elemChildren(parent)) {
      if (NON_ART.has(child.tagName ?? "") || exclude(child)) {
        wrapper = null;
      } else if (hasExcluded(child)) {
        wrapper = null;
        wrap(child);
      } else {
        const node = child as unknown as Element;
        if (!wrapper) {
          wrapper = c.doc.createElementNS(SVG_NS, "g");
          node.parentNode!.insertBefore(wrapper, node);
          runs.push(wrapper);
        }
        wrapper.appendChild(node);
      }
    }
    runs.forEach(accept);
  };
  wrap(root);
}

function isHtmlLabel(node: DomEl): boolean {
  return node.tagName === "foreignObject" || (node.tagName === "switch" && elemChildren(node).some(isHtmlLabel));
}

function emphasizeVertex(c: LayerContext, group: DomEl, track: FocusTrack): void {
  const glowName = c.freshId();
  const scaleName = c.freshId();
  let hasScale = false;
  wrapPaintRuns(c, group, (node) => node.hasAttribute("data-cell-id"), (wrapper) => {
    wrapper.setAttribute("data-drawme-focus", glowName); // NOSONAR: xmldom XML nodes do not have dataset.
    // Draw.io's foreignObject label can span the whole viewBox. Exclude it and
    // its SVG fallback from the scale's fill-box; keep the label anchored.
    wrapPaintRuns(c, wrapper as unknown as DomEl, isHtmlLabel, (scale) => {
      hasScale = true;
      scale.setAttribute("data-drawme-focus", scaleName); // NOSONAR: xmldom XML nodes do not have dataset.
      scale.setAttribute("style", "transform-box: fill-box; transform-origin: center;");
    });
  });
  focusCss(c, track, glowName, (peak) => `filter: ${glow(peak)};`);
  if (hasScale) focusCss(c, track, scaleName, (peak) => `transform: scale(${peak ? VERTEX_SCALE : 1});`);
}

function copyPresentation(source: DomEl, target: Element, properties: readonly string[], inline = ""): void {
  const styles = [inline];
  for (const property of properties) {
    const attribute = attr(source, property);
    if (attribute !== null) target.setAttribute(property, attribute);
    const value = svgPresentation(source, property);
    if (value !== null && value !== attribute) styles.push(`${property}: ${value};`);
  }
  const style = styles.join(" ").trim();
  if (style) target.setAttribute("style", style);
}

function overlayShaft(c: LayerContext, shaft: DomEl, track: FocusTrack, baseWidth: number): void {
  const name = c.freshId();
  const original = shaft as unknown as Element;
  const overlay = c.doc.createElementNS(SVG_NS, "g");
  overlay.setAttribute("data-drawme-focus", name); // NOSONAR: xmldom XML nodes do not have dataset.
  overlay.setAttribute("aria-hidden", "true");
  overlay.setAttribute("pointer-events", "none");
  copyPresentation(shaft, overlay, SHAFT_TRANSFORMS);
  const path = c.doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", original.getAttribute("d")!);
  path.setAttribute("fill", "none");
  if (original.hasAttribute("pathLength")) path.setAttribute("pathLength", original.getAttribute("pathLength")!);
  // Keep the copied dash pattern in phase, but animate focus on its own group
  // so the renderer's dash animation is untouched on either path.
  const flow = original.hasAttribute("data-drawme-native-flow") ? svgPresentation(shaft, "animation") : null;
  copyPresentation(shaft, path, SHAFT_PAINT, flow ? `animation: ${flow};` : "");
  if (flow) path.setAttribute("data-drawme-native-flow", "1"); // NOSONAR: xmldom XML nodes do not have dataset.
  overlay.appendChild(path);
  original.parentNode!.insertBefore(overlay, original.nextSibling);
  const wide = Math.max(baseWidth + 2, baseWidth * 1.5);
  focusCss(c, track, name, (peak) =>
    `stroke: ${peak?.color ?? "transparent"}; stroke-width: ${peak ? wide : baseWidth}; filter: ${glow(peak)};`);
}

function emphasizeEdge(c: LayerContext, id: string, group: DomEl, track: FocusTrack): void {
  for (const shaft of c.parts(id).shafts) {
    const width = Number.parseFloat(svgInherited(shaft, group, "stroke-width") ?? "1");
    overlayShaft(c, shaft, track, Number.isFinite(width) && width > 0 ? width : 1);
  }
}

/** Add focus without taking over the cell's entrance, reveal, or native flow animation. */
export function applyHighlight(c: LayerContext): void {
  const { timeline } = c.motion;
  if (timeline.version !== 2) return;
  for (const [id, track] of tracksFor(timeline)) {
    const group = c.groups.get(id)!;
    if (timeline.cells.get(id)?.kind === "edge") emphasizeEdge(c, id, group, track);
    else emphasizeVertex(c, group, track);
  }
}
