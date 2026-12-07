/**
 * Shared `.drawio` geometry: cell collection, absolute rectangles, explicit
 * edge routes, and visible content bounds. Used by the structural validator
 * and the canvas-fit tool so both agree on what "content" means.
 */
import { type DomEl, attr, childrenByTag, elemChildren, firstByTag } from "./dom";

/** [x, y, width, height]. width/height may be NaN when the source omits them. */
export type Rect = [number, number, number, number];
export type Point = [number, number];
export type ById = Map<string, DomEl>;

export interface ContentBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Python `float()` semantics: accepts nan/inf, strict-numeric otherwise; else undefined (≈ ValueError). */
export function pyFloat(s: string): number | undefined {
  const t = s.trim().toLowerCase();
  if (t === "nan" || t === "+nan" || t === "-nan") return Number.NaN;
  if (t === "inf" || t === "+inf" || t === "infinity" || t === "+infinity") return Infinity;
  if (t === "-inf" || t === "-infinity") return -Infinity;
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(t)) return undefined;
  const n = Number(t);
  return Number.isNaN(n) ? undefined : n;
}

export function hasInvalidNumber(values: number[]): boolean {
  return values.some((value) => !Number.isFinite(value));
}

export function rect(cell: DomEl): Rect | null {
  const gy = firstByTag(cell, "mxGeometry");
  if (!gy) return null;
  const x = pyFloat(attr(gy, "x") ?? "0");
  const y = pyFloat(attr(gy, "y") ?? "0");
  const w = pyFloat(attr(gy, "width") ?? "nan");
  const h = pyFloat(attr(gy, "height") ?? "nan");
  if (x === undefined || y === undefined || w === undefined || h === undefined) return null;
  return [x, y, w, h];
}

export function geometryIsRelative(cell: DomEl): boolean {
  return firstByTag(cell, "mxGeometry")?.getAttribute("relative") === "1";
}

/** A style-tagged label, or (with page context) a vertex parented to an edge. */
export function isEdgeLabel(cell: DomEl, ids?: ById): boolean {
  return (attr(cell, "style") ?? "").includes("edgeLabel")
    || (cell.getAttribute("vertex") === "1" && ids?.get(attr(cell, "parent") ?? "")?.getAttribute("edge") === "1");
}

export function isVisible(cell: DomEl, byId: ById): boolean {
  let current: DomEl | undefined = cell;
  const seen = new Set<string>();
  while (current) {
    if (attr(current, "visible") === "0") return false;
    const parent = attr(current, "parent");
    if (!parent || seen.has(parent)) break;
    seen.add(parent);
    current = byId.get(parent);
  }
  return true;
}

export function styleNum(style: string | null, key: string): number | undefined {
  for (const part of (style ?? "").split(";")) {
    if (part.startsWith(key + "=")) return pyFloat(part.split("=").slice(1).join("="));
  }
  return undefined;
}

/** Accumulated origin of a cell's ancestor containers — the offset from parent-relative to absolute coordinates. */
export function parentOrigin(cell: DomEl, byId: ById): Point {
  let dx = 0;
  let dy = 0;
  let parent = attr(cell, "parent");
  const seen = new Set<string>();
  while (parent && byId.has(parent) && !seen.has(parent)) {
    seen.add(parent);
    const p = byId.get(parent)!;
    if (p.getAttribute("vertex") === "1" && !geometryIsRelative(p)) {
      const pr = rect(p);
      if (pr && !hasInvalidNumber(pr)) {
        dx += pr[0];
        dy += pr[1];
      }
    }
    parent = attr(p, "parent");
  }
  return [dx, dy];
}

/** Absolute (x, y, w, h) of a non-relative vertex, summing parent-container offsets. */
export function absRect(cell: DomEl, byId: ById): Rect | null {
  const r = rect(cell);
  if (r === null || hasInvalidNumber(r)) return null;
  const [ox, oy] = parentOrigin(cell, byId);
  return [r[0] + ox, r[1] + oy, r[2], r[3]];
}

/** Absolute point where `edge` meets its source/target vertex (honours exit/entry). */
export function endpoint(edge: DomEl, end: "source" | "target", byId: ById): Point | null {
  const vid = attr(edge, end);
  if (!vid || !byId.has(vid)) return null;
  const box = absRect(byId.get(vid)!, byId);
  if (box === null) return null;
  const [x, y, w, h] = box;
  const style = attr(edge, "style") ?? "";
  const fx = styleNum(style, end === "source" ? "exitX" : "entryX");
  const fy = styleNum(style, end === "source" ? "exitY" : "entryY");
  return [x + (fx ?? 0.5) * w, y + (fy ?? 0.5) * h];
}

export function edgeWaypoints(edge: DomEl): Point[] {
  const gy = firstByTag(edge, "mxGeometry");
  if (!gy) return [];
  const arr = firstByTag(gy, "Array");
  if (!arr) return [];
  const points: Point[] = [];
  for (const point of childrenByTag(arr, "mxPoint")) {
    const x = pyFloat(attr(point, "x") ?? "");
    const y = pyFloat(attr(point, "y") ?? "");
    if (x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y)) points.push([x, y]);
  }
  return points;
}

/** Absolute polyline for a waypointed edge, or null when auto-routed / unresolved. Waypoints are stored relative to the edge's parent. */
export function edgeRoute(edge: DomEl, byId: ById): Point[] | null {
  const waypoints = edgeWaypoints(edge);
  if (waypoints.length === 0) return null;
  const source = endpoint(edge, "source", byId);
  const target = endpoint(edge, "target", byId);
  if (source === null || target === null) return null;
  const [ox, oy] = parentOrigin(edge, byId);
  return [source, ...waypoints.map(([x, y]): Point => [x + ox, y + oy]), target];
}

function pointAlongRoute(points: Point[], fraction: number, normal: number): Point | null {
  const lengths: number[] = [];
  let total = 0;
  let lastSegment = -1;
  for (let i = 0; i < points.length - 1; i++) {
    const length = Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);
    lengths.push(length);
    total += length;
    if (length > 0) lastSegment = i;
  }
  if (!Number.isFinite(total)) return null;

  let remaining = total * fraction;
  for (const [i, length] of lengths.entries()) {
    if (length === 0) continue;
    // At a bend use the outgoing direction; at the end use the last nonzero segment.
    if (remaining < length || i === lastSegment) {
      const [x, y] = points[i];
      const dx = points[i + 1][0] - x;
      const dy = points[i + 1][1] - y;
      const progress = Math.min(1, remaining / length);
      return [x + progress * dx + normal * (dy / length), y + progress * dy - normal * (dx / length)];
    }
    remaining -= length;
  }
  return points.at(-1) ?? null;
}

/** Point at `fraction` (0..1) of the route's arc length. */
export function routePointAt(points: Point[], fraction: number): Point {
  return pointAlongRoute(points, fraction, 0) ?? [0, 0];
}

export function routeMidpoint(points: Point[]): Point {
  return routePointAt(points, 0.5);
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
export function orthogonalRoute(edge: DomEl, route: Point[]): Point[] | null {
  if (!isOrthogonal(edge)) return route;
  if (route.length < 2) return null;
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
export function anchorSegment(points: Point[], fraction: number): number {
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

function geometryPoint(geometry: DomEl | null, kind: string): DomEl | undefined {
  return geometry ? childrenByTag(geometry, "mxPoint").find((point) => attr(point, "as") === kind) : undefined;
}

function pointCoordinates(point: DomEl): Point | null {
  const x = pyFloat(attr(point, "x") ?? "0");
  const y = pyFloat(attr(point, "y") ?? "0");
  return x === undefined || y === undefined || hasInvalidNumber([x, y]) ? null : [x, y];
}

/** Label anchor: x runs from -1 to 1 along the route, y follows its signed normal, then offset is absolute. */
export function routeLabelPoint(cell: DomEl, route: Point[]): Point | null {
  const geometry = firstByTag(cell, "mxGeometry");
  const x = geometry ? pyFloat(attr(geometry, "x") ?? "0") : 0;
  const y = geometry ? pyFloat(attr(geometry, "y") ?? "0") : 0;
  if (x === undefined || y === undefined || hasInvalidNumber([x, y])) return null;
  const offsetNode = geometryPoint(geometry, "offset");
  const offset: Point | null = offsetNode ? pointCoordinates(offsetNode) : [0, 0];
  const anchor = pointAlongRoute(route, (Math.min(1, Math.max(-1, x)) + 1) / 2, y);
  if (!offset || !anchor) return null;
  const point: Point = [anchor[0] + offset[0], anchor[1] + offset[1]];
  return hasInvalidNumber(point) ? null : point;
}

/** Conservative box for a separately sized label on an explicitly routed edge. */
export function explicitEdgeLabelRect(cell: DomEl, byId: ById): Rect | null {
  if (!isEdgeLabel(cell)) return null;
  const local = rect(cell);
  const parent = attr(cell, "parent");
  const edge = parent ? byId.get(parent) : undefined;
  if (!local || hasInvalidNumber(local) || edge?.getAttribute("edge") !== "1") return null;
  const route = edgeRoute(edge, byId);
  const center = route ? routeLabelPoint(cell, route) : null;
  if (!center) return null;
  const [, , width, height] = local;
  return [center[0] - width / 2, center[1] - height / 2, width, height];
}

/** Analysis only: materialize effective wrapper ids and labels on their inner mxCells. */
export function collectCells(root: DomEl | null): DomEl[] {
  const cells: DomEl[] = [];
  for (const child of root ? elemChildren(root) : []) {
    if (child.tagName === "mxCell") cells.push(child);
    else if (child.tagName === "UserObject" || child.tagName === "object") {
      const inner = firstByTag(child, "mxCell");
      if (inner) {
        inner.setAttribute("id", attr(child, "id") ?? "");
        const value = attr(child, "label") ?? attr(child, "value");
        if (value !== null) inner.setAttribute("value", value);
        cells.push(inner);
      }
    }
  }
  return cells;
}

/**
 * Non-mutating variant of collectCells for callers that serialize the DOM
 * afterwards: wrapper ids resolve through the returned map instead of being
 * written onto the inner mxCell.
 */
export function collectCellsWithIds(root: DomEl | null): { cells: DomEl[]; ids: ById } {
  const cells: DomEl[] = [];
  const ids: ById = new Map();
  for (const child of root ? elemChildren(root) : []) {
    let cell: DomEl | null = null;
    let id: string | null = null;
    if (child.tagName === "mxCell") {
      cell = child;
      id = attr(child, "id");
    } else if (child.tagName === "UserObject" || child.tagName === "object") {
      const inner = firstByTag(child, "mxCell");
      if (inner) {
        cell = inner;
        id = attr(child, "id");
      }
    }
    if (cell) {
      cells.push(cell);
      ids.set(id ?? "", cell);
    }
  }
  return { cells, ids };
}

export function addRectToBounds(bounds: ContentBounds | null, box: Rect): ContentBounds {
  const [x, y, width, height] = box;
  const next = bounds ?? { minX: x, minY: y, maxX: x + width, maxY: y + height };
  next.minX = Math.min(next.minX, x);
  next.minY = Math.min(next.minY, y);
  next.maxX = Math.max(next.maxX, x + width);
  next.maxY = Math.max(next.maxY, y + height);
  return next;
}

export function addPointToBounds(bounds: ContentBounds | null, point: Point): ContentBounds {
  return addRectToBounds(bounds, [point[0], point[1], 0, 0]);
}

export function contentRect(cell: DomEl, ids: ById): Rect | null {
  if (cell.getAttribute("vertex") !== "1") return null;
  if (isEdgeLabel(cell)) return explicitEdgeLabelRect(cell, ids);
  if (geometryIsRelative(cell)) return null;
  return absRect(cell, ids);
}

export function contentWaypoints(cell: DomEl): Point[] {
  return cell.getAttribute("edge") === "1" ? edgeWaypoints(cell) : [];
}

/** Visible vertices/containers, practical edge-label boxes, waypoints, and floating terminals. */
export function contentBounds(cells: DomEl[], ids: ById): ContentBounds | null {
  let bounds: ContentBounds | null = null;
  for (const cell of cells) {
    if (!isVisible(cell, ids)) continue;
    const box = contentRect(cell, ids);
    if (box && !hasInvalidNumber(box)) bounds = addRectToBounds(bounds, box);
    if (attr(cell, "edge") !== "1") continue;

    const points = contentWaypoints(cell);
    const geometry = firstByTag(cell, "mxGeometry");
    for (const end of ["source", "target"]) {
      if (attr(cell, end) !== null) continue; // An attached end's stored point is not rendered.
      const terminal = geometryPoint(geometry, `${end}Point`);
      const point = terminal ? pointCoordinates(terminal) : null;
      if (point) points.push(point);
    }
    if (points.length === 0) continue;
    const [ox, oy] = parentOrigin(cell, ids);
    for (const [x, y] of points) {
      const point: Point = [x + ox, y + oy];
      if (!hasInvalidNumber(point)) bounds = addPointToBounds(bounds, point);
    }
  }
  return bounds;
}
