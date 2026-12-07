/** Build a concrete, editable first draft from the selected page's directed graph. */
import { type DomEl, firstByTag } from "./dom";
import { type ById, collectCellsWithIds } from "./geometry";
import { compileMotion, motionCells, styleValue, travelTerminals } from "./motion";
import { MAX_STEPS, MOTION_RANGES, type MotionCell, type MotionStep, type PageRole } from "./motion-contract";
import { comparePagePosition, nonzeroOpacity, vertexBox } from "./page-roles";

const PEER_MS = 100;
const DRAW_MS = 700;
const ARRIVAL_OVERLAP_MS = 150;
const AUTO_DURATION = { fadeIn: 500, popIn: 500, drawIn: DRAW_MS, travel: 900 } as const;
const MANUAL = "Select manual steps for the part of the diagram you want to animate.";

type Group = string | null;
type Phase = "structure" | "build" | "traffic";
type Compare = (a: string, b: string) => number;
type Roles = ReadonlyMap<string, PageRole>;
interface Link { id: string; from: string; to: string }
interface Flow {
  vertices: string[];
  directed: Link[];
  associations: Link[];
  into: Map<string, Link[]>;
  out: Map<string, Link[]>;
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

class Draft {
  readonly steps: MotionStep[] = [];
  private phase?: Phase;
  private membership: Group = null;

  group(phase: Phase, membership: Group = null): void {
    if (this.phase && (phase !== this.phase || (phase === "build" && membership !== this.membership))) {
      this.add({ effect: "wait", duration: 400 });
    }
    this.phase = phase;
    this.membership = membership;
  }

  effect(effect: keyof typeof AUTO_DURATION, cells: string[], timing?: Pick<MotionStep, "delay" | "parallel">): void {
    if (!cells.length) return;
    this.add({
      effect, cells, duration: AUTO_DURATION[effect],
      ...(effect !== "travel" && cells.length > 1 && { stagger: PEER_MS }),
      ...timing,
    });
  }

  private add(step: MotionStep): void {
    if (this.steps.length === MAX_STEPS) throw new Error(`Automatic motion would exceed ${MAX_STEPS} steps. ${MANUAL}`);
    this.steps.push(step);
  }
}

function isStructure(role: PageRole): boolean {
  return role.kind === "container" || role.kind === "lane";
}

function* dependencyWaves<T>(next: ReadonlyMap<T, ReadonlySet<T>>): Iterable<T[]> {
  const indegree = new Map([...next.keys()].map((id) => [id, 0]));
  for (const children of next.values()) {
    for (const child of children) indegree.set(child, indegree.get(child)! + 1);
  }
  let wave = [...indegree.keys()].filter((id) => indegree.get(id) === 0);
  while (wave.length) {
    yield wave;
    const following: T[] = [];
    for (const id of wave) {
      for (const child of next.get(id)!) {
        const remaining = indegree.get(child)! - 1;
        indegree.set(child, remaining);
        if (remaining === 0) following.push(child);
      }
    }
    wave = following;
  }
}

function revealStructure(draft: Draft, ordered: string[], roles: Roles): void {
  const titles = ordered.filter((id) => roles.get(id)?.kind === "title");
  const structure = ordered.filter((id) => isStructure(roles.get(id)!));
  if (!titles.length && !structure.length) return;
  draft.group("structure");
  draft.effect("fadeIn", titles);
  const next = new Map(structure.map((id) => [id, new Set<string>()]));
  for (const id of structure) {
    const parent = roles.get(id)!.containerId;
    if (parent) next.get(parent)?.add(id);
  }
  const ranks = new Map(structure.map((id, index) => [id, index]));
  let revealed = 0;
  for (const wave of dependencyWaves(next)) {
    draft.effect("fadeIn", wave.sort((a, b) => ranks.get(a)! - ranks.get(b)!));
    revealed += wave.length;
  }
  if (revealed !== structure.length) throw new Error(`Automatic motion cannot order the page's nested containers. ${MANUAL}`);
}

function isMessage(cell: MotionCell, directed: boolean): boolean {
  // travelTerminals distinguishes a single arrow from zero or two. In the latter
  // cases the end marker tells them apart (an omitted end marker is draw.io's default).
  const end = styleValue(cell.style, "endArrow");
  return directed || (end !== "none" && end !== "");
}

function buildFlow(cells: Map<string, MotionCell>, ordered: string[], roles: Roles): Flow {
  const vertices = ordered.filter((id) => roles.get(id)?.kind === "node" || isStructure(roles.get(id)!));
  const into = new Map<string, Link[]>(vertices.map((id) => [id, []]));
  const out = new Map<string, Link[]>(vertices.map((id) => [id, []]));
  const directed: Link[] = [];
  const associations: Link[] = [];
  for (const id of ordered) {
    if (roles.get(id)?.kind !== "edge") continue;
    const cell = cells.get(id)!;
    const { source: from, target: to, directed: oneArrow } = travelTerminals(cell);
    if (from && to && out.has(from) && into.has(to) && isMessage(cell, oneArrow)) {
      const link = { id, from, to };
      directed.push(link);
      out.get(from)!.push(link);
      into.get(to)!.push(link);
    } else {
      associations.push({ id, from: from ?? "", to: to ?? "" });
    }
  }
  return { vertices, directed, associations, into, out };
}

/** A nonrecursive DFS finishing order; even a graph too big to animate can be inspected. */
function finishingOrder(flow: Flow): string[] {
  const seen = new Set<string>();
  const finished: string[] = [];
  for (const id of flow.vertices) {
    if (seen.has(id)) continue;
    seen.add(id);
    const path = [{ id, i: 0 }];
    while (path.length) {
      const cursor = path.at(-1)!;
      const child = flow.out.get(cursor.id)![cursor.i++]?.to;
      if (child === undefined) {
        finished.push(path.pop()!.id);
      } else if (!seen.has(child)) {
        seen.add(child);
        path.push({ id: child, i: 0 });
      }
    }
  }
  return finished.reverse();
}

interface Components { groups: string[][]; byVertex: Map<string, number> }

/** The reverse pass collapses directed cycles before testing merge readiness. */
function components(flow: Flow): Components {
  const byVertex = new Map<string, number>();
  const groups: string[][] = [];
  for (const id of finishingOrder(flow)) {
    if (byVertex.has(id)) continue;
    const number = groups.length;
    const group = [id];
    byVertex.set(id, number);
    for (const vertex of group) {
      for (const { from } of flow.into.get(vertex)!) {
        if (!byVertex.has(from)) {
          byVertex.set(from, number);
          group.push(from);
        }
      }
    }
    groups.push(group);
  }
  return { groups, byVertex };
}

function firstEntry(flow: Flow, group: string[], reached: ReadonlyMap<string, number>, compare: Compare): string {
  let first = group.reduce((min, id) => compare(id, min) < 0 ? id : min);
  let firstFrom = Infinity;
  for (const id of group) {
    for (const { from } of flow.into.get(id)!) {
      const rank = reached.get(from);
      if (rank !== undefined && (rank < firstFrom || (rank === firstFrom && compare(id, first) < 0))) {
        first = id;
        firstFrom = rank;
      }
    }
  }
  return first;
}

function visitComponent(flow: Flow, byVertex: Components["byVertex"], first: string, levels: string[][]): void {
  const number = byVertex.get(first)!;
  let frontier = [first];
  const visited = new Set(frontier);
  for (let depth = 0; frontier.length; depth++) {
    const level = levels[depth] ??= [];
    const next: string[] = [];
    for (const id of frontier) {
      level.push(id);
      for (const { to } of flow.out.get(id)!) {
        if (byVertex.get(to) === number && !visited.has(to)) {
          visited.add(to);
          next.push(to);
        }
      }
    }
    frontier = next;
  }
}

function flowWaves(flow: Flow, compare: Compare): string[][] {
  const index = components(flow);
  const next = new Map(index.groups.map((_, number) => [number, new Set<number>()]));
  for (const { from, to } of flow.directed) {
    const source = index.byVertex.get(from)!;
    const target = index.byVertex.get(to)!;
    if (source !== target) next.get(source)!.add(target);
  }
  const waves: string[][] = [];
  const reached = new Map<string, number>();
  for (const group of dependencyWaves(next)) {
    const levels: string[][] = [];
    for (const number of group) {
      const first = firstEntry(flow, index.groups[number], reached, compare);
      visitComponent(flow, index.byVertex, first, levels);
    }
    for (const level of levels) {
      waves.push(level.sort(compare));
      for (const id of level) reached.set(id, reached.size);
    }
  }
  return waves;
}

function compareLinks(compare: Compare): (a: Link, b: Link) => number {
  return (a, b) => compare(a.from, b.from) || compare(a.to, b.to) || compare(a.id, b.id);
}

function connectorWaves(flow: Flow, waves: string[][], roles: Roles, compare: Compare) {
  const level = new Map<string, number>();
  for (const [i, wave] of waves.entries()) for (const id of wave) level.set(id, i);
  const arrivals = new Map<string, Link[]>();
  const attached = new Map<number, Link[]>();
  const traffic = new Map<number, Link[]>();
  for (const link of flow.directed.sort(compareLinks(compare))) {
    const from = level.get(link.from)!;
    const to = level.get(link.to)!;
    if (from < to && roles.get(link.to)?.kind === "node") append(arrivals, link.to, link);
    else append(attached, Math.max(from, to), link); // No destination entrance to overlap.
    append(traffic, from, link);
  }
  for (const link of flow.associations) {
    append(attached, Math.max(level.get(link.from) ?? 0, level.get(link.to) ?? 0), link);
  }
  return { arrivals, attached, traffic };
}

function arrivalTiming(edges: number, offset: number): Pick<MotionStep, "delay" | "parallel"> | undefined {
  if (edges === 0) return undefined;
  const delay = DRAW_MS - ARRIVAL_OVERLAP_MS + PEER_MS * offset;
  if (delay <= MOTION_RANGES.delay.max) return { parallel: true, delay };
  // In a wide draw cascade, anchor at its end if the offset from its start cannot be encoded.
  const drawSpan = DRAW_MS + PEER_MS * (edges - 1);
  return { delay: Math.max(MOTION_RANGES.delay.min, delay - drawSpan) };
}

function revealArrivals(draft: Draft, nodes: string[], arrivals: ReadonlyMap<string, Link[]>): void {
  const edges: string[] = [];
  let offset = 0;
  for (const [i, id] of nodes.entries()) {
    const incoming = arrivals.get(id);
    if (!incoming) continue;
    for (const link of incoming) edges.push(link.id);
    offset = Math.max(offset, edges.length - 1 - i);
  }
  draft.effect("drawIn", edges);
  // Align to the last incoming connector for each destination, or the latest prerequisite
  // any peer needs when one shared stagger cannot align every join and fork exactly.
  draft.effect("popIn", nodes, arrivalTiming(edges.length, offset));
}

function revealOtherEdges(draft: Draft, links: Link[], roles: Roles): void {
  const groups = new Map<Group, string[]>();
  for (const { id } of links) append(groups, roles.get(id)!.containerId, id);
  for (const [membership, cells] of groups) {
    draft.group("build", membership);
    draft.effect("drawIn", cells);
  }
}

function revealFlow(draft: Draft, flow: Flow, roles: Roles, compare: Compare): void {
  const waves = flowWaves(flow, compare);
  const { arrivals, attached, traffic } = connectorWaves(flow, waves, roles, compare);
  for (const [i, wave] of (waves.length ? waves : [[]]).entries()) {
    const groups = new Map<Group, string[]>();
    for (const id of wave) {
      const role = roles.get(id)!;
      if (role.kind === "node") append(groups, role.containerId, id);
    }
    for (const [membership, nodes] of groups) {
      draft.group("build", membership);
      revealArrivals(draft, nodes, arrivals);
    }
    revealOtherEdges(draft, attached.get(i) ?? [], roles);
  }
  if (!traffic.size) return;
  draft.group("traffic");
  for (const [i] of waves.entries()) draft.effect("travel", (traffic.get(i) ?? []).map(({ id }) => id));
}

function availableRoles(ids: ById, roles: Roles, cells: Map<string, MotionCell>): Roles {
  const shown = nonzeroOpacity(ids);
  const shownCell = (id: string) => roles.has(id) && cells.get(id)?.visible !== false && shown(id);
  const available = new Map<string, PageRole>();
  for (const [id, role] of roles) {
    if (role.kind === "annotation" || role.kind === "edgeLabel") continue;
    const cell = cells.get(id);
    if (!cell || !shownCell(id)) continue;
    if (role.kind === "edge" && [cell.source, cell.target].some((end) => end && !shownCell(end))) continue;
    available.set(id, role);
  }
  return available;
}

/** The returned steps are normal v2 wire steps, independent of later layout or generation. */
export function generateMotionSteps(model: DomEl, roles: Roles): MotionStep[] {
  const { ids } = collectCellsWithIds(firstByTag(model, "root"));
  const cells = motionCells(model);
  const available = availableRoles(ids, roles, cells);
  const positions = [...available.keys()].map((id) => ({ id, box: vertexBox(ids.get(id)!, ids) }));
  const ordered = positions.sort(comparePagePosition).map(({ id }) => id);
  const ranks = new Map(ordered.map((id, i) => [id, i]));
  const compare: Compare = (a, b) => ranks.get(a)! - ranks.get(b)!;
  const draft = new Draft();
  revealStructure(draft, ordered, available);
  revealFlow(draft, buildFlow(cells, ordered, available), available, compare);
  if (!draft.steps.length) throw new Error(`Automatic motion found nothing to animate on this page. ${MANUAL}`);
  const { compiled, errors } = compileMotion({ steps: draft.steps }, cells, undefined, 2);
  if (!compiled) throw new Error(`Automatic motion could not build a valid timeline: ${errors[0]}. ${MANUAL}`);
  return draft.steps;
}
