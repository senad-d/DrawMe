/**
 * Deterministic structural linter for `.drawio` files. It rejects broken cell
 * contracts and reports conservative geometry/readability findings that can be
 * checked without rendering. Typography and automatically routed connectors
 * still require visual review.
 */
import { DOMParser } from "@xmldom/xmldom";
import { DEFAULT_XML_BYTES, DiagramLimitError, readDiagramXml } from "./diagram-files";
import { ELEMENT_NODE, type DomEl, attr, childrenByTag, directText, firstByTag, graphModel } from "./dom";
import { analyzeAnimationPage } from "./animation";
import { analyzeStoredMotion, readStoredMotion } from "./motion";
import {
  type ById,
  type ContentBounds,
  type Point,
  type Rect,
  absRect,
  collectCells,
  contentBounds,
  edgeRoute,
  edgeWaypoints,
  endpoint,
  geometryIsRelative,
  hasInvalidNumber,
  explicitEdgeLabelRect,
  isEdgeLabel,
  isVisible,
  pyFloat,
  rect,
  routeLabelPoint,
  styleNum,
} from "./geometry";

const RESERVED = new Set(["0", "1"]);
export const MIN_OUTER_MARGIN = 20;
const EXCESSIVE_CANVAS_AREA_RATIO = 4;
const EXCESSIVE_CANVAS_AXIS_RATIO = 0.6;

export interface ValidateResult {
  errors: string[];
  warnings: string[];
  /** Informational limitations/settings that do not require a source correction. */
  observations: string[];
  /** Readability score (lower is better); comparable only across complete variants of the same graph. */
  score: { total: number; through: number; crossings: number; overlaps: number; anchors: number };
  complete: boolean;
  limit?: "bytes" | "pages" | "cells" | "work" | "diagnostics";
}

interface ValidationLimits {
  maxBytes: number;
  maxPages: number;
  maxCellsPerPage: number;
  maxWork: number;
  maxDiagnostics: number;
}

const DEFAULT_LIMITS: ValidationLimits = {
  maxBytes: DEFAULT_XML_BYTES,
  maxPages: 128,
  maxCellsPerPage: 10_000,
  maxWork: 100_000,
  maxDiagnostics: 200,
};

function validationLimits(overrides?: Partial<ValidationLimits>): ValidationLimits {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0 || value === Number.MAX_SAFE_INTEGER) {
      throw new RangeError(`invalid validation limit: ${name}`);
    }
  }
  return limits;
}

type Severity = "errors" | "warnings" | "observations";
const FINDING_WEIGHTS = { through: 20, crossings: 10, overlaps: 5, anchors: 8, other: 0 } as const;
type FindingKind = keyof typeof FINDING_WEIGHTS;
type Message = string | (() => string);
type Finding = (severity: Severity, message: Message, kind?: FindingKind) => void;

const MAX_MESSAGE_LENGTH = 1024;

function abbreviated(text: string, length = MAX_MESSAGE_LENGTH): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

class ValidationStop extends Error {
  constructor(readonly limit: NonNullable<ValidateResult["limit"]>, message: string) {
    super(message);
  }
}

class ValidationReport {
  readonly result: ValidateResult = {
    errors: [], warnings: [], observations: [],
    score: { total: 0, through: 0, crossings: 0, overlaps: 0, anchors: 0 },
    complete: true,
  };
  private workLeft: number;
  private lastFinding?: { severity: Severity; kind: FindingKind };
  private diagnosticCount = 0;

  constructor(readonly limits: ValidationLimits) {
    this.workLeft = limits.maxWork;
  }

  checkWork(stage: string, units: number): void {
    if (units > this.workLeft) {
      throw new ValidationStop("work", `work limit of ${this.limits.maxWork} exceeded during ${stage}`);
    }
  }

  spend(stage: string, units = 1): void {
    this.checkWork(stage, units);
    this.workLeft -= units;
  }

  stopDiagnosticsAtCap(): void {
    if (this.diagnosticCount >= this.limits.maxDiagnostics) {
      throw new ValidationStop("diagnostics", `diagnostic limit of ${this.limits.maxDiagnostics} reached`);
    }
  }

  add(severity: Severity, message: Message, kind: FindingKind = "other", prefix = ""): void {
    this.stopDiagnosticsAtCap();
    this.spend("diagnostic creation");
    this.result[severity].push(abbreviated(prefix + (typeof message === "function" ? message() : message)));
    if (kind !== "other") this.result.score[kind]++;
    this.result.score.total += FINDING_WEIGHTS[kind];
    this.lastFinding = { severity, kind };
    this.diagnosticCount++;
  }

  incomplete(message: string, limit?: ValidateResult["limit"]): ValidateResult {
    // The blocking explanation counts toward the same cap as every other item.
    if (this.diagnosticCount === this.limits.maxDiagnostics && this.lastFinding) {
      const { severity, kind } = this.lastFinding;
      this.result[severity].pop();
      if (kind !== "other") this.result.score[kind]--;
      this.result.score.total -= FINDING_WEIGHTS[kind];
    }
    this.result.errors.push(abbreviated(message));
    this.result.complete = false;
    if (limit) this.result.limit = limit;
    return this.result;
  }
}

/** Quote an optional attribute consistently in diagnostic messages. */
function repr(s: string | null): string {
  return s === null ? "None" : `'${abbreviated(s, 200)}'`;
}

function overlap(a: Rect, b: Rect): boolean {
  const [ax, ay, aw, ah] = a;
  const [bx, by, bw, bh] = b;
  return ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah;
}

function styleHas(style: string | null, key: string, expected: string): boolean {
  return (style ?? "").split(";").includes(`${key}=${expected}`);
}

function orient(a: Point, b: Point, c: Point): number {
  const value = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(value) < 1e-9) return 0;
  return value > 0 ? 1 : -1;
}

function segmentsCross(p1: Point, p2: Point, p3: Point, p4: Point): boolean {
  const o1 = orient(p1, p2, p3);
  const o2 = orient(p1, p2, p4);
  const o3 = orient(p3, p4, p1);
  const o4 = orient(p3, p4, p2);
  return o1 !== o2 && o3 !== o4 && ![o1, o2, o3, o4].includes(0);
}

function pointInRect(point: Point, box: Rect, epsilon = 1e-6): boolean {
  const [x, y, w, h] = box;
  return x + epsilon < point[0] && point[0] < x + w - epsilon && y + epsilon < point[1] && point[1] < y + h - epsilon;
}

function routeHitsRect(points: Point[], box: Rect, report: ValidationReport): boolean {
  const [x, y, w, h] = box;
  const corners: Point[] = [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
  const borders: [Point, Point][] = corners.map((corner, index) => [corner, corners[(index + 1) % 4]]);
  for (let i = 0; i < points.length - 1; i++) {
    report.spend("route segment and box comparisons");
    const start = points[i];
    const end = points[i + 1];
    if (pointInRect(start, box) || pointInRect(end, box)) return true;
    for (const [a, b] of borders) if (segmentsCross(start, end, a, b)) return true;
  }
  return false;
}

function routesCross(a: Point[], b: Point[], report: ValidationReport): boolean {
  for (let i = 0; i < a.length - 1; i++) {
    for (let j = 0; j < b.length - 1; j++) {
      report.spend("route segment pair comparisons");
      if (segmentsCross(a[i], a[i + 1], b[j], b[j + 1])) return true;
    }
  }
  return false;
}

type RoutedEdge = [string | null, Point[], Set<string | null>];
type LeafBox = [string | null, Rect];

/** Edges with a resolvable waypointed route, tagged with their id and endpoint ids. */
function collectRoutedEdges(cells: DomEl[], ids: ById): RoutedEdge[] {
  const routed: RoutedEdge[] = [];
  for (const cell of cells) {
    if (cell.getAttribute("edge") === "1" && isVisible(cell, ids)) {
      const points = edgeRoute(cell, ids);
      if (points) routed.push([attr(cell, "id"), points, new Set([attr(cell, "source"), attr(cell, "target")])]);
    }
  }
  return routed;
}

/** Absolute boxes of leaf vertices (real nodes, not containers or edge labels). */
function collectLeafBoxes(cells: DomEl[], ids: ById, parents: Set<string | null>): LeafBox[] {
  const leaves: LeafBox[] = [];
  for (const cell of cells) {
    if (
      cell.getAttribute("vertex") === "1" &&
      !parents.has(attr(cell, "id")) &&
      !isEdgeLabel(cell) &&
      !geometryIsRelative(cell) &&
      isVisible(cell, ids)
    ) {
      const box = absRect(cell, ids);
      if (box) leaves.push([attr(cell, "id"), box]);
    }
  }
  return leaves;
}

function checkRoutes(routed: RoutedEdge[], leaves: LeafBox[], report: ValidationReport, find: Finding): void {
  for (const [edgeId, points, ends] of routed) {
    for (const [vertexId, box] of leaves) {
      report.spend("route and vertex comparisons");
      if (!ends.has(vertexId) && routeHitsRect(points, box, report)) {
        find("warnings", () => `edge ${repr(edgeId)} routes through vertex ${repr(vertexId)}`, "through");
      }
    }
  }
  for (let i = 0; i < routed.length; i++) {
    for (let j = i + 1; j < routed.length; j++) {
      report.spend("route pair comparisons");
      if (routesCross(routed[i][1], routed[j][1], report)) {
        find("warnings", () => `edges ${repr(routed[i][0])} and ${repr(routed[j][0])} cross`, "crossings");
      }
    }
  }
}

type Side = "top" | "bottom" | "left" | "right";

/** Side containing a pinned connection point, or null for an interior, corner, or unpinned point. */
function pinnedSide(style: string, end: "source" | "target"): Side | null {
  const x = styleNum(style, end === "source" ? "exitX" : "entryX");
  const y = styleNum(style, end === "source" ? "exitY" : "entryY");
  if (x === undefined && y === undefined) return null;
  const xBorder = x === 0 || x === 1;
  const yBorder = y === 0 || y === 1;
  if (xBorder && !yBorder) return x === 0 ? "left" : "right";
  if (yBorder && !xBorder) return y === 0 ? "top" : "bottom";
  return null;
}

function directionDescription(dx: number, dy: number): string {
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? "to the right" : "to the left";
  return dy > 0 ? "below" : "above";
}

function facingSide(dx: number, dy: number): Side {
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? "right" : "left";
  return dy > 0 ? "bottom" : "top";
}

function sideStyleHint(side: Side, end: "source" | "target"): string {
  const prefix = end === "source" ? "exit" : "entry";
  switch (side) {
    case "top":
      return `${prefix}X=0.5;${prefix}Y=0`;
    case "bottom":
      return `${prefix}X=0.5;${prefix}Y=1`;
    case "left":
      return `${prefix}X=0;${prefix}Y=0.5`;
    case "right":
      return `${prefix}X=1;${prefix}Y=0.5`;
  }
}

function sideFacesAway(side: Side, dx: number, dy: number, tolerance: number): boolean {
  return (
    (side === "top" && dy > tolerance) ||
    (side === "bottom" && dy < -tolerance) ||
    (side === "left" && dx > tolerance) ||
    (side === "right" && dx < -tolerance)
  );
}

interface AnchorDirection {
  end: "source" | "target";
  reference: Point;
  center: Point;
  subject: string;
}

function rectCenter(box: Rect): Point {
  return [box[0] + box[2] / 2, box[1] + box[3] / 2];
}

function anchorDirectionWarning(
  cell: DomEl,
  style: string,
  tolerance: number,
  direction: AnchorDirection,
): string | null {
  const dx = direction.reference[0] - direction.center[0];
  const dy = direction.reference[1] - direction.center[1];
  const side = pinnedSide(style, direction.end);
  if (!side || !sideFacesAway(side, dx, dy, tolerance)) return null;
  const suggested = facingSide(dx, dy);
  const endLabel = direction.end === "source" ? "source exit" : "target entry";
  return `edge ${repr(attr(cell, "id"))}: ${endLabel} pinned to ${side} but ${direction.subject} is ${directionDescription(dx, dy)}; re-pin to ${suggested} (${sideStyleHint(suggested, direction.end)}) to shorten the route and reduce bends`;
}

/** Warn when a pinned border anchor faces away from its adjacent waypoint, or its peer when auto-routed. */
function checkEdgeAnchorFacing(cell: DomEl, ids: ById, find: Finding): void {
  if (cell.getAttribute("edge") !== "1" || !isVisible(cell, ids)) return;
  const sourceId = attr(cell, "source");
  const targetId = attr(cell, "target");
  if (!sourceId || !targetId) return;
  const source = ids.get(sourceId);
  const target = ids.get(targetId);
  if (!source || !target || geometryIsRelative(source) || geometryIsRelative(target)) return;
  const sourceBox = absRect(source, ids);
  const targetBox = absRect(target, ids);
  if (!sourceBox || !targetBox) return;

  const sourceCenter = rectCenter(sourceBox);
  const targetCenter = rectCenter(targetBox);
  const route = edgeRoute(cell, ids);
  const directions: AnchorDirection[] = [
    {
      end: "source",
      reference: route?.[1] ?? targetCenter,
      center: sourceCenter,
      subject: route ? "first waypoint" : "target",
    },
    {
      end: "target",
      reference: route?.at(-2) ?? sourceCenter,
      center: targetCenter,
      subject: route ? "last waypoint" : "source",
    },
  ];
  const tolerance = Math.max(sourceBox[2], sourceBox[3], targetBox[2], targetBox[3]) * 0.15;
  const style = attr(cell, "style") ?? "";
  for (const direction of directions) {
    const warning = anchorDirectionWarning(cell, style, tolerance, direction);
    if (warning) find("warnings", warning, "anchors");
  }
}

/** A segment that enters and exits a rectangle rather than merely touching its boundary. */
function segmentPiercesRect(start: Point, end: Point, box: Rect): boolean {
  const [x, y, width, height] = box;
  const corners: Point[] = [
    [x, y],
    [x + width, y],
    [x + width, y + height],
    [x, y + height],
  ];
  const borders: [Point, Point][] = corners.map((corner, index) => [corner, corners[(index + 1) % 4]]);
  let crossings = 0;
  for (const [a, b] of borders) if (segmentsCross(start, end, a, b)) crossings++;
  if (crossings >= 2) return true;
  return crossings === 1 && (pointInRect(start, box) || pointInRect(end, box));
}

function isDescendantOf(cell: DomEl, ancestorId: string, ids: ById, report: ValidationReport): boolean {
  // Only called after containment has been checked for cycles.
  let parent = attr(cell, "parent");
  while (parent) {
    report.spend("predicted route ancestor walks");
    if (parent === ancestorId) return true;
    const next = ids.get(parent);
    parent = next ? attr(next, "parent") : null;
  }
  return false;
}

function isTextAnnotation(cell: DomEl): boolean {
  return (attr(cell, "style") ?? "").split(";").some((token) => token.trim() === "text");
}

interface AutoRouteContext {
  edgeId: string | null;
  sourceId: string;
  targetId: string;
  sourcePoint: Point;
  targetPoint: Point;
}

function autoRouteContext(cell: DomEl, ids: ById): AutoRouteContext | null {
  if (cell.getAttribute("edge") !== "1" || !isVisible(cell, ids) || edgeWaypoints(cell).length > 0) return null;
  const sourceId = attr(cell, "source");
  const targetId = attr(cell, "target");
  if (!sourceId || !targetId) return null;
  const source = ids.get(sourceId);
  const target = ids.get(targetId);
  if (!source || !target || geometryIsRelative(source) || geometryIsRelative(target)) return null;
  const sourcePoint = endpoint(cell, "source", ids);
  const targetPoint = endpoint(cell, "target", ids);
  if (!sourcePoint || !targetPoint) return null;
  return { edgeId: attr(cell, "id"), sourceId, targetId, sourcePoint, targetPoint };
}

function checkPredictedRoutes(
  cells: DomEl[], ids: ById, leaves: LeafBox[], report: ValidationReport, find: Finding,
): void {
  // Preview guidance only: a renderer may route around the pierced leaf box.
  const annotations = new Set(cells.filter(isTextAnnotation));
  for (const cell of cells) {
    const context = autoRouteContext(cell, ids);
    if (!context) continue;
    for (const [vertexId, box] of leaves) {
      report.spend("predicted route and vertex comparisons");
      if (vertexId === null || vertexId === context.sourceId || vertexId === context.targetId) continue;
      if (!segmentPiercesRect(context.sourcePoint, context.targetPoint, box)) continue;
      const vertex = ids.get(vertexId);
      if (!vertex || annotations.has(vertex)) continue;
      if (isDescendantOf(vertex, context.sourceId, ids, report) || isDescendantOf(vertex, context.targetId, ids, report)) continue;
      find("observations", () => `edge ${repr(context.edgeId)} may pass over vertex ${repr(vertexId)} (predicted from the direct line; verify in the preview, then add waypoints or move the shape if needed)`);
    }
  }
}

/** Edges the route checks above cannot see: no explicit waypoints, so the renderer routes them blindly. */
function autoRoutedEdgeWarning(cells: DomEl[], ids: ById): string | null {
  const unrouted: string[] = [];
  let count = 0;
  let room = 750; // Leave room for the rest of the diagnostic and its recovery advice.
  for (const cell of cells) {
    if (cell.getAttribute("edge") === "1" && isVisible(cell, ids) && edgeRoute(cell, ids) === null) {
      if (room > 0) {
        const id = repr(attr(cell, "id"));
        room -= id.length + 2;
        if (room >= 0) unrouted.push(id);
      }
      count++;
    }
  }
  if (count === 0) return null;
  return (
    `${count} auto-routed edge(s) cannot be route-checked (no explicit waypoints): ${unrouted.join(", ")}${count > unrouted.length ? ", …" : ""}; ` +
    "add waypoints and pinned anchors, or verify their routing visually"
  );
}

/** Map every cell by id (blank key for id-less cells); report duplicate ids as errors. */
function buildIds(cells: DomEl[], report: ValidationReport, find: Finding): ById {
  const ids: ById = new Map();
  for (const cell of cells) {
    report.spend("cell ID indexing");
    const id = attr(cell, "id");
    if (id !== null && ids.has(id)) find("errors", () => `duplicate id ${repr(id)}`);
    ids.set(id ?? "", cell);
  }
  return ids;
}

/** Geometry checks for a single non-edge-label, non-relative vertex. */
function checkVertexGeometry(cell: DomEl, id: string | null, find: Finding): void {
  const box = rect(cell);
  if (box === null || hasInvalidNumber(box)) {
    find("errors", () => `vertex ${repr(id)} has missing/invalid geometry`);
    return;
  }
  const [x, y, width, height] = box;
  if (width <= 0 || height <= 0) find("warnings", () => `vertex ${repr(id)} non-positive size ${width}x${height}`);
  if (x < 0 || y < 0) find("warnings", () => `vertex ${repr(id)} negative position (${x},${y})`);
}

function checkEdgeGeometry(cell: DomEl, id: string | null, find: Finding): void {
  const geometry = firstByTag(cell, "mxGeometry");
  if (!geometry) {
    find("errors", () => `edge ${repr(id)} has missing geometry`);
    return;
  }
  if (attr(geometry, "relative") !== "1" || attr(geometry, "as") !== "geometry") {
    find("errors", () => `edge ${repr(id)} geometry must have relative='1' and as='geometry'`);
  }
}

function checkCellReferences(cell: DomEl, id: string | null, ids: ById, find: Finding): void {
  const parent = attr(cell, "parent");
  if (parent !== null && !ids.has(parent)) find("errors", () => `cell ${repr(id)} parent ${repr(parent)} does not exist`);
  for (const end of ["source", "target"] as const) {
    const reference = attr(cell, end);
    if (reference && !ids.has(reference)) find("errors", () => `edge ${repr(id)} ${end} ${repr(reference)} does not exist`);
  }
}

/** Per-cell reference and geometry checks. */
function checkCell(cell: DomEl, ids: ById, find: Finding): void {
  const id = attr(cell, "id");
  const isVertex = cell.getAttribute("vertex") === "1";
  const isEdge = cell.getAttribute("edge") === "1";
  checkCellReferences(cell, id, ids, find);
  if ((isVertex || isEdge) && id !== null && RESERVED.has(id)) find("errors", () => `cell ${repr(id)} reuses reserved id 0/1`);
  if (isVertex && !isEdgeLabel(cell) && !geometryIsRelative(cell)) checkVertexGeometry(cell, id, find);
  if (isEdge) checkEdgeGeometry(cell, id, find);
}

/** Sibling overlap: visible leaf vertices only (containers legitimately wrap children). */
function checkSiblingOverlap(
  cells: DomEl[], ids: ById, parents: Set<string | null>, origins: Map<DomEl, number>,
  report: ValidationReport, find: Finding,
): void {
  const groups = new Map<string | null, LeafBox[]>();
  for (const cell of cells) {
    report.spend("sibling box collection");
    const id = attr(cell, "id");
    if (cell.getAttribute("vertex") !== "1" || parents.has(id) || isEdgeLabel(cell) || geometryIsRelative(cell)) continue;
    report.spend("ancestor walks", origins.get(cell) ?? 1);
    if (!isVisible(cell, ids)) continue;
    const box = rect(cell);
    if (!box || hasInvalidNumber(box)) continue;
    const parent = attr(cell, "parent");
    const siblings = groups.get(parent);
    if (siblings) siblings.push([id, box]);
    else groups.set(parent, [[id, box]]);
  }
  for (const siblings of groups.values()) {
    for (let i = 0; i < siblings.length; i++) {
      for (let j = i + 1; j < siblings.length; j++) {
        report.spend("sibling overlap comparisons");
        const [aId, a] = siblings[i];
        const [bId, b] = siblings[j];
        if (overlap(a, b)) find("warnings", () => `vertices ${repr(aId)} and ${repr(bId)} overlap`, "overlaps");
      }
    }
  }
}

function isContainmentCandidate(cell: DomEl, ids: ById): boolean {
  return (
    cell.getAttribute("vertex") === "1" &&
    !geometryIsRelative(cell) &&
    !isEdgeLabel(cell) &&
    isVisible(cell, ids)
  );
}

function overflowSides(childBox: Rect, parentBox: Rect): string[] {
  const [x, y, width, height] = childBox;
  const [px, py, parentWidth, parentHeight] = parentBox;
  const sides: string[] = [];
  if (x < px) sides.push("left");
  if (y < py) sides.push("top");
  if (x + width > px + parentWidth) sides.push("right");
  if (y + height > py + parentHeight) sides.push("bottom");
  return sides;
}

function containmentWarning(cell: DomEl, ids: ById): string | null {
  if (!isContainmentCandidate(cell, ids)) return null;
  const parentId = attr(cell, "parent");
  const parent = parentId ? ids.get(parentId) : undefined;
  if (parent?.getAttribute("vertex") !== "1" || !isVisible(parent, ids)) return null;
  const childBox = absRect(cell, ids);
  const parentBox = absRect(parent, ids);
  if (!childBox || !parentBox) return null;
  const sides = overflowSides(childBox, parentBox);
  if (sides.length === 0) return null;
  return `vertex ${repr(attr(cell, "id"))} extends beyond parent ${repr(parentId)} (${sides.join(", ")})`;
}

interface PageSettings {
  enabled: boolean;
  width?: number;
  height?: number;
  scale: number;
}

function pageSettings(model: DomEl, find: Finding): PageSettings {
  const enabled = attr(model, "page") !== "0";
  if (!enabled) {
    find("observations", "page canvas is disabled (infinite canvas); boundary, margin, and empty-space checks skipped");
    return { enabled, scale: 1 };
  }

  const rawScale = attr(model, "pageScale");
  const parsedScale = rawScale === null ? 1 : pyFloat(rawScale);
  const scale = parsedScale && Number.isFinite(parsedScale) && parsedScale > 0 ? parsedScale : 1;
  if (rawScale !== null && scale !== parsedScale) find("warnings", () => `invalid pageScale ${repr(rawScale)}; using 1`);

  const parseDimension = (name: "pageWidth" | "pageHeight"): number | undefined => {
    const raw = attr(model, name);
    if (raw === null) return undefined;
    const value = pyFloat(raw);
    if (value === undefined || !Number.isFinite(value) || value <= 0) {
      find("warnings", () => `invalid ${name} ${repr(raw)}; page-boundary checks skipped`);
      return undefined;
    }
    return value * scale;
  };
  const width = parseDimension("pageWidth");
  const height = parseDimension("pageHeight");
  if (width === undefined || height === undefined) {
    find("observations",
      "page dimensions are omitted or invalid; boundary, outer-margin, and empty-space checks require both pageWidth and pageHeight",
    );
  }
  return { enabled, width, height, scale };
}

function boundaryWarnings(bounds: ContentBounds, width: number, height: number): string[] {
  const warnings: string[] = [];
  if (bounds.minX < 0) warnings.push(`content extends beyond left page boundary by ${-bounds.minX}px`);
  if (bounds.minY < 0) warnings.push(`content extends beyond top page boundary by ${-bounds.minY}px`);
  if (bounds.maxX > width) warnings.push(`content extends beyond right page boundary by ${bounds.maxX - width}px`);
  if (bounds.maxY > height) warnings.push(`content extends beyond bottom page boundary by ${bounds.maxY - height}px`);
  return warnings;
}

function outerMarginWarning(bounds: ContentBounds, width: number, height: number): string | null {
  const marginSides: string[] = [];
  if (bounds.minX >= 0 && bounds.minX < MIN_OUTER_MARGIN) marginSides.push(`left ${bounds.minX}px`);
  if (bounds.minY >= 0 && bounds.minY < MIN_OUTER_MARGIN) marginSides.push(`top ${bounds.minY}px`);
  const right = width - bounds.maxX;
  const bottom = height - bounds.maxY;
  if (right >= 0 && right < MIN_OUTER_MARGIN) marginSides.push(`right ${right}px`);
  if (bottom >= 0 && bottom < MIN_OUTER_MARGIN) marginSides.push(`bottom ${bottom}px`);
  return marginSides.length > 0
    ? `content outer margin is below ${MIN_OUTER_MARGIN}px (${marginSides.join(", ")})`
    : null;
}

function excessiveCanvasWarning(bounds: ContentBounds, width: number, height: number): string | null {
  const contentWidth = bounds.maxX - bounds.minX;
  const contentHeight = bounds.maxY - bounds.minY;
  if (contentWidth <= 0 || contentHeight <= 0) return null;
  const areaRatio = (width * height) / (contentWidth * contentHeight);
  if (
    areaRatio < EXCESSIVE_CANVAS_AREA_RATIO ||
    contentWidth / width > EXCESSIVE_CANVAS_AXIS_RATIO ||
    contentHeight / height > EXCESSIVE_CANVAS_AXIS_RATIO
  ) {
    return null;
  }
  return `canvas has excessive empty space (content ${contentWidth}x${contentHeight}px within ${width}x${height}px page)`;
}

function canvasWarnings(bounds: ContentBounds | null, settings: PageSettings): string[] {
  if (!bounds || !settings.enabled || settings.width === undefined || settings.height === undefined) return [];
  const { width, height } = settings;
  return [
    ...boundaryWarnings(bounds, width, height),
    outerMarginWarning(bounds, width, height),
    excessiveCanvasWarning(bounds, width, height),
  ].filter((warning): warning is string => warning !== null);
}

function isWhitespace(character: string): boolean {
  return character.trim() === "";
}

function isLineBreakTag(content: string): boolean {
  if (content.slice(0, 2).toLowerCase() !== "br") return false;
  let index = 2;
  while (index < content.length && isWhitespace(content[index])) index++;
  if (content[index] === "/") index++;
  while (index < content.length && isWhitespace(content[index])) index++;
  return index === content.length;
}

/** Remove draw.io's HTML-like label markup in one pass without regex backtracking. */
function stripLabelMarkup(value: string): string {
  const text: string[] = [];
  let cursor = 0;
  while (cursor < value.length) {
    const open = value.indexOf("<", cursor);
    if (open === -1) {
      text.push(value.slice(cursor));
      break;
    }
    text.push(value.slice(cursor, open));
    const close = value.indexOf(">", open + 1);
    if (close === -1) {
      text.push(value.slice(open));
      break;
    }
    if (close === open + 1) {
      text.push("<");
      cursor = open + 1;
      continue;
    }
    if (isLineBreakTag(value.slice(open + 1, close))) text.push("\n");
    cursor = close + 1;
  }
  return text.join("");
}

function labelText(cell: DomEl): string {
  return stripLabelMarkup(attr(cell, "value") ?? "").replaceAll("&nbsp;", " ").trim();
}

const DEFAULT_FONT_SIZE = 11;
const CHAR_WIDTH_FACTOR = 0.6;
const LINE_HEIGHT_FACTOR = 1.4;

function labelOffset(cell: DomEl): Point | null {
  const geometry = firstByTag(cell, "mxGeometry");
  const offset = geometry
    ? childrenByTag(geometry, "mxPoint").find((point) => attr(point, "as") === "offset")
    : undefined;
  if (!offset) return null;
  const x = pyFloat(attr(offset, "x") ?? "0");
  const y = pyFloat(attr(offset, "y") ?? "0");
  if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return [x, y];
}

/** Where an inline edge label is anchored along its route, as a 0..1 fraction (geometry x runs -1..1). */
function labelFraction(edge: DomEl): number {
  const geometry = firstByTag(edge, "mxGeometry");
  const along = geometry ? pyFloat(attr(geometry, "x") ?? "0") : 0;
  return along !== undefined && Number.isFinite(along) ? Math.min(1, Math.max(0, (along + 1) / 2)) : 0.5;
}

/** Estimated label box at the displaced label point on the edge. */
function labelBox(edge: DomEl, route: Point[], label: string): Rect | null {
  const center = routeLabelPoint(edge, route);
  if (!center) return null;
  const [centerX, centerY] = center;
  const fontSize = styleNum(attr(edge, "style"), "fontSize") ?? DEFAULT_FONT_SIZE;
  let lines = 1;
  let longest = 0;
  let lineStart = 0;
  for (let i = label.indexOf("\n"); i !== -1; i = label.indexOf("\n", lineStart)) {
    longest = Math.max(longest, i - lineStart);
    lineStart = i + 1;
    lines++;
  }
  const width = Math.max(longest, label.length - lineStart) * fontSize * CHAR_WIDTH_FACTOR;
  const height = lines * fontSize * LINE_HEIGHT_FACTOR;
  return [centerX - width / 2, centerY - height / 2, width, height];
}

function edgeLabelBox(cell: DomEl, ids: ById, routes: Map<DomEl, Point[]>): Rect | null {
  if (cell.getAttribute("edge") === "1") {
    const label = labelText(cell);
    if (!label) return null;
    const route = routes.get(cell) ?? edgeRoute(cell, ids);
    return route ? labelBox(cell, route, label) : null;
  }
  return isEdgeLabel(cell) && labelText(cell) ? explicitEdgeLabelRect(cell, ids) : null;
}

/** Edge-label text lying on top of a shape; sizes are estimated, so phrased as "likely". */
function checkLabelOverlap(
  cells: DomEl[], ids: ById, leaves: LeafBox[], routes: Map<DomEl, Point[]>, report: ValidationReport, find: Finding,
): void {
  for (const cell of cells) {
    if (!isVisible(cell, ids)) continue;
    const box = edgeLabelBox(cell, ids, routes);
    if (!box || hasInvalidNumber(box)) continue;
    for (const [vertexId, vertexBox] of leaves) {
      report.spend("edge label and vertex comparisons");
      if (overlap(box, vertexBox)) find("warnings", () => `edge label ${repr(attr(cell, "id"))} likely overlaps vertex ${repr(vertexId)}`);
    }
  }
}

/** Drop waypoints on a straight run and sub-2px jogs (not real bends), keeping the route's shape. */
function straightenRoute(points: Point[]): Point[] {
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 2;
  const within = (value: number, a: number, b: number): boolean =>
    Math.min(a, b) - 2 <= value && value <= Math.max(a, b) + 2;
  const result: Point[] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const previous = result.at(-1)!;
    const [point, next] = [points[i], points[i + 1]];
    const jog = near(point[0], previous[0]) && near(point[1], previous[1]);
    const between = within(point[0], previous[0], next[0]) && within(point[1], previous[1], next[1]);
    const run =
      between &&
      ((near(previous[1], point[1]) && near(point[1], next[1])) ||
        (near(previous[0], point[0]) && near(point[0], next[0])) ||
        orient(previous, point, next) === 0);
    if (!jog && !run) result.push(point);
  }
  result.push(points.at(-1)!);
  return result;
}

/** True for a horizontal or vertical segment, the only kind whose rendered path is known for orthogonal routing. */
function axisAligned(a: Point, b: Point): boolean {
  return Math.abs(a[0] - b[0]) < 2 || Math.abs(a[1] - b[1]) < 2;
}

function isOrthogonal(edge: DomEl): boolean {
  const style = attr(edge, "style") ?? "";
  return /(?:^|;)edgeStyle=(?:orthogonalEdgeStyle|elbowEdgeStyle)(?:;|$)/.test(style);
}

/**
 * Rebuild the corners draw.io adds to a diagonal first or last segment of an
 * orthogonal edge: it leaves a top/bottom exit vertically and a left/right exit
 * horizontally, and mirrors that at the entry. Returns null when a diagonal
 * remains whose rendered path cannot be inferred.
 */
function orthogonalRoute(edge: DomEl, route: Point[]): Point[] | null {
  if (!isOrthogonal(edge)) return route;
  const style = attr(edge, "style");
  const side = (x: string, y: string): "vertical" | "horizontal" | null => {
    const fy = styleNum(style, y);
    const fx = styleNum(style, x);
    if (fy === 0 || fy === 1) return "vertical";
    if (fx === 0 || fx === 1) return "horizontal";
    return null;
  };
  const points = [...route];
  const last = points.length - 1;
  if (!axisAligned(points[last - 1], points[last])) {
    const entry = side("entryX", "entryY");
    const [prev, end] = [points[last - 1], points[last]];
    if (entry === "horizontal") points.splice(last, 0, [prev[0], end[1]]);
    else if (entry === "vertical") points.splice(last, 0, [end[0], prev[1]]);
  }
  if (!axisAligned(points[0], points[1])) {
    const exit = side("exitX", "exitY");
    const [start, next] = [points[0], points[1]];
    if (exit === "vertical") points.splice(1, 0, [start[0], next[1]]);
    else if (exit === "horizontal") points.splice(1, 0, [next[0], start[1]]);
  }
  return points.slice(1).every((point, i) => axisAligned(points[i], point)) ? points : null;
}

/** Index of the route segment that holds the point at `fraction` of the route's length. */
function anchorSegment(points: Point[], fraction: number): number {
  const lengths = points.slice(1).map((point, i) => Math.hypot(point[0] - points[i][0], point[1] - points[i][1]));
  let remaining = lengths.reduce((sum, length) => sum + length, 0) * fraction;
  let last = 0;
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i] === 0) continue;
    if (remaining < lengths[i]) return i;
    remaining -= lengths[i];
    last = i;
  }
  return last;
}

/**
 * Inline labels whose estimated box lands on a bend or another segment of
 * their own connector (typically after an offset pushes them sideways), or on
 * another explicitly routed connector. A background color cannot fix these:
 * the line visibly runs into the text.
 */
function checkLabelRoutes(routes: Map<DomEl, Point[]>, report: ValidationReport, find: Finding): void {
  for (const [cell, route] of routes) {
    const label = labelText(cell);
    if (!label) continue;
    const box = labelBox(cell, route, label);
    if (!box || hasInvalidNumber(box)) continue;
    const id = attr(cell, "id");
    const anchor = anchorSegment(route, labelFraction(cell));
    for (let i = 0; i < route.length - 1; i++) {
      if (i !== anchor && routeHitsRect([route[i], route[i + 1]], box, report)) {
        find("warnings", () => `edge label ${repr(id)} likely sits on a bend or another segment of its own connector; move it along the edge (geometry x) or change its offset so the text clears every segment`);
        break;
      }
    }
    for (const [other, otherRoute] of routes) {
      report.spend("edge label and route comparisons");
      if (other !== cell && routeHitsRect(otherRoute, box, report)) {
        find("warnings", () => `edge label ${repr(id)} likely overlaps edge ${repr(attr(other, "id"))}`);
      }
    }
  }
}

function visibleEdgeRoutes(cells: DomEl[], ids: ById): Map<DomEl, Point[]> {
  const routes = new Map<DomEl, Point[]>();
  for (const cell of cells) {
    if (cell.getAttribute("edge") !== "1" || !isVisible(cell, ids)) continue;
    const explicit = edgeRoute(cell, ids);
    const route = explicit ? orthogonalRoute(cell, straightenRoute(explicit)) : null;
    if (route) routes.set(cell, route);
  }
  return routes;
}

function labelOnLineWarning(cell: DomEl, label: string, route: Point[] | undefined, report: ValidationReport): string | null {
  if (cell.getAttribute("edge") !== "1" || (attr(cell, "style") ?? "").includes("labelBackgroundColor=")) return null;
  if (route) {
    const box = labelBox(cell, route, label);
    if (!box || hasInvalidNumber(box)) return null;
    const anchor = anchorSegment(route, labelFraction(cell));
    if (!routeHitsRect([route[anchor], route[anchor + 1]], box, report)) return null;
  } else {
    // With no known route, only an undisplaced label is definitely on its line.
    const geometry = firstByTag(cell, "mxGeometry");
    const normal = geometry ? pyFloat(attr(geometry, "y") ?? "0") : 0;
    if (normal !== 0 || labelOffset(cell)?.some((coordinate) => coordinate !== 0)) return null;
  }
  return `edge ${repr(attr(cell, "id"))} label sits directly on its line; add an offset or labelBackgroundColor`;
}

function isCompactBorderPort(cell: DomEl, box: Rect | null): boolean {
  return (
    cell.getAttribute("vertex") === "1" &&
    geometryIsRelative(cell) &&
    !isEdgeLabel(cell) &&
    box !== null &&
    !hasInvalidNumber(box) &&
    box[2] <= 30 &&
    box[3] <= 30
  );
}

function smallFontWarning(cell: DomEl, box: Rect | null): string | null {
  const fontSize = styleNum(attr(cell, "style"), "fontSize");
  const isEdgeText = cell.getAttribute("edge") === "1" || isEdgeLabel(cell);
  const minimum = isEdgeText ? 10 : 11;
  if (
    isCompactBorderPort(cell, box) ||
    fontSize === undefined ||
    !Number.isFinite(fontSize) ||
    fontSize <= 0 ||
    fontSize >= minimum
  ) {
    return null;
  }
  return `${isEdgeText ? "connector label" : "vertex"} ${repr(attr(cell, "id"))} has very small explicit fontSize ${fontSize}px`;
}

function longLabelWarning(cell: DomEl, label: string, box: Rect | null): string | null {
  if (cell.getAttribute("vertex") !== "1" || isEdgeLabel(cell) || geometryIsRelative(cell)) return null;
  if (box === null || hasInvalidNumber(box)) return null;
  const oneLineLength = label.replaceAll("\n", "").length;
  if (
    oneLineLength <= 32 ||
    label.includes("\n") ||
    box[2] >= 160 ||
    styleHas(attr(cell, "style"), "whiteSpace", "wrap")
  ) {
    return null;
  }
  return `vertex ${repr(attr(cell, "id"))} has a long label in narrow geometry without whiteSpace=wrap`;
}

/** Conservative static checks only; uncertain typography remains a visual concern. */
function checkReadability(cell: DomEl, route: Point[] | undefined, report: ValidationReport, find: Finding): void {
  const label = labelText(cell);
  if (!label) return;
  const box = rect(cell);
  const font = smallFontWarning(cell, box);
  if (font) find("warnings", font);
  const wrapping = longLabelWarning(cell, label, box);
  if (wrapping) find("warnings", wrapping);
  const onLine = labelOnLineWarning(cell, label, route, report);
  if (onLine) find("warnings", onLine);
}

/** Walk a page without recursion or first materializing its node list. */
function admitDom(page: DomEl, report: ValidationReport): void {
  const stack = [{ node: page, next: 0 }];
  report.spend("DOM traversal");
  while (stack.length > 0) {
    const frame = stack.at(-1)!;
    if (frame.next === frame.node.childNodes.length) {
      stack.pop();
      continue;
    }
    // Depth also costs work: bound the active stack even for a cell-free tree.
    report.spend("DOM traversal", 1 + Math.floor(stack.length / 16));
    const child = frame.node.childNodes[frame.next++];
    if (child.nodeType === ELEMENT_NODE) stack.push({ node: child, next: 0 });
  }
}

function admitCells(root: DomEl, report: ValidationReport): void {
  let count = 0;
  for (let i = 0; i < root.childNodes.length; i++) {
    report.spend("cell admission");
    const child = root.childNodes[i];
    if (child.tagName !== "mxCell") {
      if (child.tagName !== "UserObject" && child.tagName !== "object") continue;
      report.spend("cell admission", child.childNodes.length);
      if (!firstByTag(child, "mxCell")) continue;
    }
    if (++count > report.limits.maxCellsPerPage) {
      throw new ValidationStop("cells", `page exceeds the ${report.limits.maxCellsPerPage}-cell limit`);
    }
  }
}

/** Approximate repeated scans in chunks; one small geometry or text token costs one unit. */
function textUnits(value: string | null): number {
  return Math.ceil((value?.length ?? 0) / 128);
}

function localGeometryUnits(cell: DomEl, report: ValidationReport): number {
  const children = Math.ceil(cell.childNodes.length / 8);
  report.spend("cell geometry admission", children);
  const geometry = firstByTag(cell, "mxGeometry");
  let size = children + Math.ceil((geometry?.childNodes.length ?? 0) / 8);
  if (geometry) {
    for (const key of ["x", "y", "width", "height"]) size += textUnits(attr(geometry, key));
  }
  return Math.max(1, Math.ceil(size / 8));
}

/** Detect each cycle once and memoize weighted ancestor-chain lengths in linear time. */
function checkHierarchy(
  cells: DomEl[], ids: ById, local: Map<DomEl, number>, report: ValidationReport, find: Finding,
): Map<DomEl, number> | null {
  const origins = new Map<DomEl, number>();
  let cyclic = false;
  for (const cell of cells) {
    if (origins.has(cell)) continue;
    const path: DomEl[] = [];
    const positions = new Map<DomEl, number>();
    let next: DomEl | undefined = cell;
    while (next && !origins.has(next)) {
      report.spend("containment hierarchy");
      const earlier = positions.get(next);
      if (earlier !== undefined) {
        cyclic = true;
        find("errors", () => {
          const members = path.slice(earlier, earlier + 4).map((member) => repr(attr(member, "id")));
          const more = path.length - earlier > members.length ? ", …" : "";
          return `parent cycle involving cell(s) ${members.join(", ")}${more}`;
        });
        break;
      }
      positions.set(next, path.length);
      path.push(next);
      const parent: string | null = attr(next, "parent");
      next = parent ? ids.get(parent) : undefined;
    }
    let cost = next ? origins.get(next) ?? 0 : 0;
    while (path.length > 0) {
      const member = path.pop()!;
      cost += local.get(member) ?? 1;
      origins.set(member, cost);
    }
  }
  return cyclic ? null : origins;
}

function pointUnits(geometry: DomEl | null, report: ValidationReport): number {
  if (!geometry) return 0;
  const array = firstByTag(geometry, "Array");
  const containers = array ? [geometry, array] : [geometry];
  let cost = 0;
  for (const container of containers) {
    for (let i = 0; i < container.childNodes.length; i++) {
      report.spend("waypoint admission");
      const point = container.childNodes[i];
      cost++;
      if (point.tagName === "mxPoint") cost += textUnits(attr(point, "x")) + textUnits(attr(point, "y"));
    }
  }
  return Math.ceil(cost / 8);
}

/** Prepay repeated scans in shared geometry helpers; nested comparisons are charged in their own loops. */
function admitGeometry(cells: DomEl[], ids: ById, origins: Map<DomEl, number>, report: ValidationReport): void {
  const walk = (cell: DomEl | undefined) => cell ? origins.get(cell) ?? 1 : 0;
  const referenced = (cell: DomEl, key: string) => {
    const id = attr(cell, key);
    return id ? ids.get(id) : undefined;
  };
  const edgeCosts = new Map<DomEl, number>();
  const edgeCost = (edge: DomEl) => {
    const known = edgeCosts.get(edge);
    if (known !== undefined) return known;
    const terminals = walk(referenced(edge, "source")) + walk(referenced(edge, "target"));
    const waypoints = pointUnits(firstByTag(edge, "mxGeometry"), report);
    const cost = walk(edge) + terminals + waypoints + textUnits(attr(edge, "style"));
    edgeCosts.set(edge, cost);
    return cost;
  };
  for (const cell of cells) {
    // Visibility checks, absolute rectangles, and containment inspect these chains repeatedly.
    report.spend("ancestor walks", 5 * walk(cell) + 2 * walk(referenced(cell, "parent")));
    report.spend("style and label analysis", 1 + 8 * textUnits(attr(cell, "style")) + 6 * textUnits(attr(cell, "value")));
    if (attr(cell, "edge") === "1") report.spend("edge and waypoint analysis", 8 * edgeCost(cell));
    else if (isEdgeLabel(cell)) {
      const edge = referenced(cell, "parent");
      if (edge && attr(edge, "edge") === "1") report.spend("edge label geometry", 3 * edgeCost(edge));
      report.spend("edge label geometry", 3 * pointUnits(firstByTag(cell, "mxGeometry"), report));
    }
  }
}

function jsonObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

/** Admission only: analyzers remain the authority for malformed JSON and effect semantics. */
function timelineSteps(raw: string | null, envelope: string, stage: string, report: ValidationReport): unknown[] {
  if (raw === null) return [];
  report.spend(stage, 1 + textUnits(raw));
  try {
    const parsed: unknown = JSON.parse(raw);
    const obj = jsonObject(parsed);
    const timeline = jsonObject(obj?.[envelope]) ?? obj;
    return Array.isArray(timeline?.steps) ? timeline.steps : [];
  } catch {
    return [];
  }
}

/** Budget the same root-cell candidates as the native analyzer, including a wrapped cell. */
function nativeTimeline(root: DomEl): string | null {
  for (let i = 0; i < root.childNodes.length; i++) {
    const cell = root.childNodes[i];
    if (cell.nodeType !== ELEMENT_NODE || attr(cell, "id") !== "0") continue;
    const direct = attr(cell, "animation");
    if (direct !== null) return direct;
    const inner = firstByTag(cell, "mxCell");
    const nested = inner ? attr(inner, "animation") : null;
    if (nested !== null) return nested;
  }
  return null;
}

function admitNativeAnimation(root: DomEl, cells: DomEl[], report: ValidationReport): void {
  const stage = "native animation analysis";
  let animatable = 0;
  for (const cell of cells) {
    // Flow-style checks can emit several findings per cell.
    const style = attr(cell, "style");
    report.spend(stage, 1 + textUnits(style) + (style?.includes("flowAnimation") ? 4 : 0));
    if (attr(cell, "vertex") === "1" || attr(cell, "edge") === "1") animatable++;
  }
  const steps = timelineSteps(nativeTimeline(root), "animation", stage, report);
  report.spend(stage, 3 * steps.length);
  for (const step of steps) {
    const obj = jsonObject(step);
    if (!obj) continue;
    for (const action in obj) {
      if (!Object.hasOwn(obj, action) || action === "immediate") continue;
      report.spend(stage, 5); // Action-level validation, including possible diagnostic creation.
      const params = jsonObject(obj[action]);
      if (Array.isArray(params?.excludeCells)) report.spend(stage, params.excludeCells.length);
      if (!Array.isArray(params?.cells)) continue;
      // Selector setup copies the page's candidate set; each wildcard visits it again.
      report.spend(stage, animatable + params.cells.length);
      for (const reference of params.cells) if (reference === "*") report.spend(stage, animatable);
    }
  }
}

function admitStoredMotion(raw: string, ids: ById, origins: Map<DomEl, number>, report: ValidationReport): void {
  const stage = "stored motion analysis";
  const steps = timelineSteps(raw, "motion", stage, report);
  if (steps.length === 0) return; // Cannot reach motion cell construction without steps.
  report.spend(stage, 8 * steps.length);
  const visits = new Map<string, number>();
  for (const raw of steps) {
    const step = jsonObject(raw);
    if (!Array.isArray(step?.cells)) continue;
    report.spend(stage, 3 * step.cells.length);
    for (const id of step.cells) {
      if (typeof id !== "string") continue;
      const cell = ids.get(id);
      if (!cell) continue;
      const seen = visits.get(id) ?? 0;
      // Track updates scan preceding keypoints. Account for growing tracks, repeated IDs/styles,
      // and the ancestor traversals needed to validate effective visibility.
      report.spend(stage, 1 + Math.ceil(seen / 4) + (origins.get(cell) ?? 1) + textUnits(id) + textUnits(attr(cell, "style")));
      visits.set(id, seen + 1);
    }
  }
  // The compiler snapshots tracked cells for each visual batch.
  report.spend(stage, steps.length * visits.size);
  // The analyzer builds a map and walks authored visibility for every vertex and edge,
  // not just ones named by the timeline. Use the already-computed chain costs.
  report.spend("stored motion cell ancestry", ids.size);
  for (const cell of ids.values()) {
    if (attr(cell, "vertex") === "1" || attr(cell, "edge") === "1") {
      report.spend("stored motion cell ancestry", origins.get(cell) ?? 1);
    }
  }
}

type AnalysisFinding = (severity: Severity, render: () => string) => void;

function analyzeWithFindings<T extends Partial<Record<Severity, string[]>> | null>(
  analyze: (input: DomEl, emit: AnalysisFinding) => T, input: DomEl, report: ValidationReport, find: Finding,
): T {
  const analysis = analyze(input, (severity, render) => {
    find(severity, render);
    report.stopDiagnosticsAtCap();
  });
  // Streamed findings are not returned again in the analysis result.
  for (const severity of ["errors", "warnings", "observations"] as const) {
    for (const message of analysis?.[severity] ?? []) find(severity, message);
  }
  return analysis;
}

function checkAnimations(
  diagram: DomEl, model: DomEl, root: DomEl, cells: DomEl[], ids: ById, origins: Map<DomEl, number>,
  report: ValidationReport, find: Finding,
): void {
  // Preflight delegate work (including possible diagnostics) before calling either analyzer.
  admitNativeAnimation(root, cells, report);
  const animation = analyzeWithFindings(analyzeAnimationPage, diagram, report, find);
  const rawMotion = readStoredMotion(model);
  if (rawMotion === null) return;
  admitStoredMotion(rawMotion, ids, origins, report);
  const motion = analyzeWithFindings(analyzeStoredMotion, model, report, find);
  if (!motion) return;
  if (motion.compiled) {
    find("observations", () =>
      `stored motion has ${motion.spec!.steps.length} step(s) lasting ${Math.round(motion.compiled!.sequenceMs)}ms; export it with drawio_animate`);
  }
  if (animation.sequence?.enabled) {
    find("errors", "page has both stored motion and an enabled native page animation; keep only one timeline");
  }
}

function checkPage(diagram: DomEl, report: ValidationReport): void {
  const prefix = `page ${repr(attr(diagram, "name") ?? "?")}: `;
  const find: Finding = (severity, message, kind) => report.add(severity, message, kind, prefix);
  report.spend("page model lookup", 1 + diagram.childNodes.length);
  const model = graphModel(diagram);
  if (!model) {
    if (directText(diagram).trim()) {
      report.result.complete = false;
      find("warnings", "compressed, skipped (cannot lint)");
    } else find("errors", "no <mxGraphModel>");
    return;
  }
  if (model !== diagram) report.spend("page model lookup", model.childNodes.length);
  const root = firstByTag(model, "root");
  if (!root) {
    find("errors", "<mxGraphModel> is missing its <root> element");
    return;
  }
  admitCells(root, report);
  admitDom(diagram, report);
  const cells = collectCells(root);
  const ids = buildIds(cells, report, find);
  const parents = new Set<string | null>();
  const local = new Map<DomEl, number>();
  for (const cell of cells) {
    const work = localGeometryUnits(cell, report);
    report.spend("cell structure and geometry", work + textUnits(attr(cell, "style")));
    local.set(cell, work);
    parents.add(attr(cell, "parent"));
    checkCell(cell, ids, find);
  }
  const origins = checkHierarchy(cells, ids, local, report, find);
  if (!origins) return; // Spatial and motion analysis cannot trust a cyclic containment hierarchy.
  checkAnimations(diagram, model, root, cells, ids, origins, report, find);
  checkSiblingOverlap(cells, ids, parents, origins, report, find);
  admitGeometry(cells, ids, origins, report);
  const leaves = collectLeafBoxes(cells, ids, parents);
  checkRoutes(collectRoutedEdges(cells, ids), leaves, report, find);
  for (const cell of cells) checkEdgeAnchorFacing(cell, ids, find);
  const routes = visibleEdgeRoutes(cells, ids);
  checkLabelOverlap(cells, ids, leaves, routes, report, find);
  checkLabelRoutes(routes, report, find);
  for (const cell of cells) {
    const containment = containmentWarning(cell, ids);
    if (containment) find("warnings", containment);
  }
  for (const cell of cells) checkReadability(cell, routes.get(cell), report, find);
  checkPredictedRoutes(cells, ids, leaves, report, find);
  const autoRouted = autoRoutedEdgeWarning(cells, ids);
  if (autoRouted) find("warnings", autoRouted);
  const settings = pageSettings(model, find);
  if (settings.enabled && settings.width !== undefined && settings.height !== undefined) {
    for (const warning of canvasWarnings(contentBounds(cells, ids), settings)) find("warnings", warning);
  }
}

/** Avoid building a huge DOM from dense markup within the byte ceiling. */
function admitMarkup(xml: string, report: ValidationReport): void {
  let candidates = 0;
  let cursor = 0;
  for (;;) {
    const open = xml.indexOf("<", cursor);
    if (open === -1) return;
    cursor = open + 1;
    if (xml[cursor] === "/") continue;
    // This is a conservative admission check, not an XML parser. Charge actual DOM nodes
    // when visiting them; don't count tag-like text inside XML comments, CDATA or PIs here.
    report.checkWork("XML markup admission", ++candidates);
    const endMarker = xml.startsWith("<!--", open) ? "-->"
      : xml.startsWith("<![CDATA[", open) ? "]]>"
      : xml[cursor] === "?" ? "?>" : undefined;
    if (endMarker) {
      const end = xml.indexOf(endMarker, open + (endMarker === "-->" ? 4 : endMarker === "]]>" ? 9 : 2));
      if (end === -1) return; // Let xmldom diagnose the unterminated section.
      cursor = end + endMarker.length;
    }
  }
}

function parseDiagram(xml: string, report: ValidationReport): DomEl {
  let parserStop: ValidationStop | undefined;
  try {
    const doc = new DOMParser({
      onError(level, message) {
        if (level === "fatalError") return; // xmldom already throws a distinct parse failure.
        try {
          report.add("errors", () => `malformed XML: ${abbreviated(message, MAX_MESSAGE_LENGTH - 15)}`);
          report.stopDiagnosticsAtCap(); // Stop recovery now, even if the remaining XML has a fatal tail.
        } catch (error) {
          if (error instanceof ValidationStop) parserStop = error;
          throw error;
        }
      },
    }).parseFromString(xml, "text/xml");
    const root = doc.documentElement as unknown as DomEl | null;
    if (!root) throw new Error("no root element (malformed XML)");
    return root;
  } catch (error) {
    // xmldom wraps exceptions thrown from onError in ParseError.
    throw parserStop ?? error;
  }
}

function validate(xml: string, report: ValidationReport): ValidateResult {
  try {
    const maxBytes = report.limits.maxBytes;
    if (xml.length > maxBytes || Buffer.byteLength(xml) > maxBytes) throw new DiagramLimitError(maxBytes);
    admitMarkup(xml, report);
    const root = parseDiagram(xml, report);
    let pages = 0;
    if (root.tagName !== "diagram" && root.tagName !== "mxGraphModel") {
      for (let i = 0; i < root.childNodes.length; i++) {
        report.spend("page traversal");
        const page = root.childNodes[i];
        if (page.tagName !== "diagram") continue;
        if (++pages > report.limits.maxPages) {
          throw new ValidationStop("pages", `document exceeds the ${report.limits.maxPages}-page limit`);
        }
        checkPage(page, report);
      }
    }
    if (pages === 0) checkPage(root, report);
    return report.result;
  } catch (error) {
    if (error instanceof DiagramLimitError) return report.incomplete(`Validation incomplete: ${error.message}`, error.reason);
    if (error instanceof ValidationStop) return report.incomplete(`Validation incomplete: ${error.message}`, error.limit);
    throw error;
  }
}

/** Lint a `.drawio` XML string. Throws on an unrecoverable parse failure. */
export function validateXml(xml: string, limits?: Partial<ValidationLimits>): ValidateResult {
  return validate(xml, new ValidationReport(validationLimits(limits)));
}

/** Read and lint a `.drawio` file. Read/parse failures are returned as errors. */
export async function validateFile(path: string, limits?: Partial<ValidationLimits>): Promise<ValidateResult> {
  const report = new ValidationReport(validationLimits(limits));
  let xml: string;
  try {
    xml = await readDiagramXml(path, report.limits.maxBytes);
  } catch (error) {
    if (error instanceof DiagramLimitError) return report.incomplete(`Validation incomplete: ${error.message}`, error.reason);
    return report.incomplete(`cannot read ${repr(path)}: ${(error as Error).message}`);
  }
  try {
    return validate(xml, report);
  } catch (error) {
    return report.incomplete(`cannot parse ${repr(path)}: ${(error as Error).message}`);
  }
}
