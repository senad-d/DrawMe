/** Read-only role and container membership shared by motion generation and pacing. */
import { type DomEl, attr, elemChildren, firstByTag } from "./dom";
import { type ById, type Rect, absRect, collectCellsWithIds, geometryIsRelative, isEdgeLabel, isVisible, styleNum } from "./geometry";
import { authoredOpacity, styleValue } from "./motion";
import type { PageRole } from "./motion-contract";

interface CellEntry { id: string | null; cell: DomEl }
const vertex = (cell: DomEl) => cell.getAttribute("vertex") === "1";
const edge = (cell: DomEl) => cell.getAttribute("edge") === "1";

/** Real XML vertex parents, independent of geometry or style. */
export function vertexParentIds(entries: readonly CellEntry[]): Set<string> {
  const parents = new Set<string>();
  for (const { cell } of entries) {
    const id = attr(cell, "parent");
    if (id) parents.add(id);
  }
  const containers = new Set<string>();
  for (const { id, cell } of entries) {
    if (id !== null && parents.has(id) && vertex(cell)) containers.add(id);
  }
  return containers;
}

export function isLeafVertex(cell: DomEl, id: string | null, containers: ReadonlySet<string>): boolean {
  return vertex(cell) && (id === null || !containers.has(id)) && !isEdgeLabel(cell);
}

interface Position { id: string; box: Rect | null }
interface Boxed { id: string; box: Rect; area: number }
type RoleKind = PageRole["kind"];

const idOrder = (a: string, b: string) => a < b ? -1 : Number(a > b);

export function comparePagePosition(a: Position, b: Position): number {
  if (a.box && b.box) return a.box[1] - b.box[1] || a.box[0] - b.box[0] || idOrder(a.id, b.id);
  return Number(!a.box) - Number(!b.box) || idOrder(a.id, b.id);
}

export function vertexBox(cell: DomEl, ids: ById): Rect | null {
  if (geometryIsRelative(cell)) return null;
  const box = absRect(cell, ids);
  if (!box) return null;
  const [x, y, w, h] = box;
  return w > 0 && h > 0 && [x + w, y + h, w * h].every(Number.isFinite) ? box : null;
}

/** Zero-opacity ancestors can include layers, which have no motion cell of their own. */
export function nonzeroOpacity(ids: ById): (id: string) => boolean {
  const cache = new Map<string, boolean>();
  return (id) => {
    const path = new Set<string>();
    let next: string | null = id;
    while (next && ids.has(next) && !cache.has(next) && !path.has(next)) {
      path.add(next);
      const cell = ids.get(next)!;
      if (authoredOpacity(attr(cell, "style")) === 0) {
        cache.set(next, false);
        break;
      }
      next = attr(cell, "parent");
    }
    const shown = !next || !ids.has(next) || cache.get(next) === true;
    for (const visited of path) cache.set(visited, shown);
    return shown;
  };
}

interface Entry extends Position {
  cell: DomEl;
  style: string;
  names: string[];
  label: string;
  shown: boolean;
}

function entriesOf(ids: ById, root: DomEl | null): Entry[] {
  const wrapped = new Map<string, string>();
  for (const el of root ? elemChildren(root) : []) {
    if (el.tagName !== "UserObject" && el.tagName !== "object") continue;
    const label = attr(el, "label") ?? attr(el, "value");
    if (label !== null) wrapped.set(attr(el, "id") ?? "", label);
  }
  const shown = nonzeroOpacity(ids);
  const entries: Entry[] = [];
  for (const [id, cell] of ids) {
    if (!id || !(vertex(cell) || edge(cell)) || !isVisible(cell, ids)) continue;
    const style = attr(cell, "style") ?? "";
    const names = style.split(";").map((part) => part.trim()).filter((part) => part && !part.includes("="));
    entries.push({ id, cell, style, names, label: wrapped.get(id) ?? attr(cell, "value") ?? "", box: vertexBox(cell, ids), shown: shown(id) });
  }
  return entries;
}

function hasShape(entry: Entry, name: string): boolean {
  return entry.names.includes(name) || styleValue(entry.style, "shape") === name;
}

function annotation(entry: Entry): boolean {
  return ["note", "legend", "annotation"].some((name) => hasShape(entry, name) || styleValue(entry.style, name) === "1")
    || /^(?:legend(?:$|\s*:)|notes?\s*:)/i.test(entry.label.trim());
}

function ancestorIn(entry: Entry, ids: ById, group: ReadonlySet<string>): string | null {
  const seen = new Set([entry.id]);
  let parent = attr(entry.cell, "parent");
  while (parent && !seen.has(parent)) {
    if (group.has(parent)) return parent;
    seen.add(parent);
    const cell = ids.get(parent);
    parent = cell ? attr(cell, "parent") : null;
  }
  return null;
}

function terminalIds(cell: DomEl): [string, string] {
  return [attr(cell, "source") ?? "", attr(cell, "target") ?? ""];
}

function connectedIds(entries: Entry[]): Set<string> {
  const connected = new Set<string>();
  for (const e of entries) {
    if (!e.shown || !edge(e.cell)) continue;
    for (const id of terminalIds(e.cell)) if (id) connected.add(id);
  }
  return connected;
}

function structure(kind: RoleKind | undefined): boolean {
  return kind === "container" || kind === "lane";
}

function styledContainer(entry: Entry): "lane" | "container" | null {
  if (hasShape(entry, "swimlane")) return "lane";
  return styleValue(entry.style, "container") === "1" ? "container" : null;
}

function initialKind(entry: Entry, ids: ById, parents: ReadonlySet<string>, annotations: ReadonlySet<string>): RoleKind {
  const { id, cell } = entry;
  if (annotations.has(id) || ancestorIn(entry, ids, annotations)) return "annotation";
  if (edge(cell)) return "edge";
  if (isEdgeLabel(cell) || ids.get(attr(cell, "parent") ?? "")?.getAttribute("edge") === "1") return "edgeLabel";
  return styledContainer(entry) ?? (isLeafVertex(cell, id, parents) ? "node" : "container");
}

function rectangle(entry: Entry): boolean {
  const shape = styleValue(entry.style, "shape");
  return shape === "rectangle" || (!shape && entry.names.every((name) => name === "rectangle"));
}

function boxes(entries: Entry[]): Boxed[] {
  return entries.flatMap(({ id, box }) => box ? [{ id, box, area: box[2] * box[3] }] : []);
}

function contains(outer: Rect, inner: Rect): boolean {
  return outer[0] <= inner[0] && outer[1] <= inner[1]
    && outer[0] + outer[2] >= inner[0] + inner[2] && outer[1] + outer[3] >= inner[1] + inner[3];
}

function flowEnclosed(lane: Boxed, flow: Boxed[], kinds: ReadonlyMap<string, RoleKind>): boolean {
  // Prune by the sorted x coordinates; only ordinary, strictly smaller vertices count.
  const [x, , width] = lane.box;
  let low = 0;
  let high = flow.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (flow[mid].box[0] < x) low = mid + 1;
    else high = mid;
  }
  let count = 0;
  for (let i = low; i < flow.length && flow[i].box[0] < x + width; i++) {
    const { id, area, box } = flow[i];
    if (area < lane.area && kinds.get(id) === "node" && contains(lane.box, box) && ++count === 2) return true;
  }
  return false;
}

function geometricLanes(entries: Entry[], kinds: Map<string, RoleKind>, connected: ReadonlySet<string>): Boxed[] {
  const shown = entries.filter((entry) => entry.shown);
  const flow = boxes(shown.filter(({ id }) => kinds.get(id) === "node")).sort((a, b) => a.box[0] - b.box[0]);
  const minArea = flow.reduce((min, { area }) => Math.min(min, area), Infinity);
  const styled = new Set(shown.filter((entry) => structure(kinds.get(entry.id)) && styledContainer(entry)).map(({ id }) => id));
  const candidates = boxes(shown.filter((entry) => {
    const kind = kinds.get(entry.id);
    const plain = (kind === "node" || kind === "container") && !connected.has(entry.id) && rectangle(entry);
    return styled.has(entry.id) || plain;
  })).sort((a, b) => a.area - b.area || idOrder(a.id, b.id));
  return candidates.filter((lane) => {
    if (styled.has(lane.id)) return true;
    if (lane.area <= minArea || !flowEnclosed(lane, flow, kinds)) return false;
    if (kinds.get(lane.id) === "node") kinds.set(lane.id, "lane");
    return true;
  });
}

function pageTitle(entries: Entry[], containers: ReadonlyMap<string, string | null>, flowY: number): string | null {
  const titles = entries.flatMap((entry) => {
    const size = styleNum(entry.style, "fontSize") ?? 0;
    return entry.shown && !containers.get(entry.id) && entry.label.trim() && entry.box
      && entry.box[1] + entry.box[3] <= flowY && Number.isFinite(size) && size > 14 ? [{ ...entry, size }] : [];
  });
  return titles.sort((a, b) => b.size - a.size || comparePagePosition(a, b))[0]?.id ?? null;
}

function containerOf(entry: Entry, ids: ById, xml: ReadonlySet<string>, lanes: readonly Boxed[]): string | null {
  const parent = ancestorIn(entry, ids, xml);
  const box = entry.box;
  if (parent || !box) return parent;
  const area = box[2] * box[3];
  return lanes.find((lane) => lane.area > area && contains(lane.box, box))?.id ?? null;
}

function assignConnectorMembership(entries: Entry[], roles: Map<string, PageRole>): void {
  for (const { id, cell } of entries) {
    const role = roles.get(id)!;
    if (role.kind !== "edge" || role.containerId) continue;
    const [source, target] = terminalIds(cell);
    const a = roles.get(source)?.containerId;
    if (a && a === roles.get(target)?.containerId) role.containerId = a;
  }
  for (const { id, cell } of entries) {
    const role = roles.get(id)!;
    if (role.kind === "edgeLabel" && !role.containerId) role.containerId = roles.get(attr(cell, "parent") ?? "")?.containerId ?? null;
  }
}

/** Classify just this page, using effective wrapper ids without touching any mxCell attributes. */
export function pageRoles(model: DomEl): ReadonlyMap<string, PageRole> {
  const root = firstByTag(model, "root");
  const { ids } = collectCellsWithIds(root);
  const entries = entriesOf(ids, root);
  const connected = connectedIds(entries);
  const parents = vertexParentIds(entries);
  const annotations = new Set(entries.filter((entry) => vertex(entry.cell) && annotation(entry)).map(({ id }) => id));
  const kinds = new Map(entries.map((entry) => [entry.id, initialKind(entry, ids, parents, annotations)]));
  const text = entries.filter((entry) => kinds.get(entry.id) === "node" && !connected.has(entry.id) && hasShape(entry, "text"));
  for (const { id } of text) kinds.set(id, "annotation");
  const xml = new Set(entries.filter(({ id }) => structure(kinds.get(id))).map(({ id }) => id));
  const lanes = geometricLanes(entries, kinds, connected);
  const containers = new Map(entries.map((entry) => [entry.id, containerOf(entry, ids, xml, lanes)]));
  const flowY = entries.reduce((min, { id, box, shown }) => shown && kinds.get(id) === "node" && box ? Math.min(min, box[1]) : min, Infinity);
  const title = pageTitle(text, containers, flowY);
  if (title) kinds.set(title, "title");
  const roles = new Map(entries.map(({ id }) => [id, { kind: kinds.get(id)!, containerId: containers.get(id)! }]));
  assignConnectorMembership(entries, roles);
  return roles;
}
