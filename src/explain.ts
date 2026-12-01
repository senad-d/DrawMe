/**
 * Describe a `.drawio` as structured Markdown. The inverse of authoring: it
 * lists components (grouped by container/swimlane/tier), the relations between
 * them (edge labels become the relation verb), and a per-page breakdown for
 * multi-page files. Handy for a README/PR summary or a text-only read-back.
 */
import { basename } from "node:path";
import { DOMParser } from "@xmldom/xmldom";
import { readDiagramXml } from "./diagram-files";
import { type DomEl, attr, childrenByTag, firstByTag, graphModel } from "./dom";
import { collectCells, isEdgeLabel } from "./geometry";

// style fragment -> human noun. First match wins; order matters (specific first).
const SHAPE_TYPES: [string, string][] = [
  ["mxgraph.aws", "AWS"],
  ["img/lib/azure", "Azure"],
  ["mxgraph.gcp", "GCP"],
  ["mxgraph.kubernetes", "Kubernetes"],
  ["umlActor", "actor"],
  ["shape=actor", "actor"],
  ["shape=cylinder", "data store"],
  ["shape=datastore", "data store"],
  ["shape=cloud", "cloud"],
  ["rhombus", "decision"],
  ["mscae", "Azure"],
  ["shape=process", "process"],
  ["shape=hexagon", "queue"],
];

const NAMED_ENTITIES: Record<string, string> = { quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", amp: "&" };

/** Decode the HTML entities draw.io may leave in a doubly-encoded label, once. */
function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|(quot|apos|lt|gt|nbsp|amp));/g, (reference, decimal, hex, name) => {
    if (name) return NAMED_ENTITIES[name];
    const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return reference;
    return String.fromCodePoint(code);
  });
}

/** Strip tag-shaped spans in linear time while preserving unmatched delimiters. */
function stripTags(text: string): string {
  const parts: string[] = [];
  let copiedThrough = 0;
  let tagStart = -1;

  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "<") {
      tagStart = i;
    } else if (text[i] === ">" && tagStart !== -1) {
      // Do not mistake angle-bracketed URLs or comparisons for HTML tags.
      if (/^<(?:\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?|!--[^<>]*--)>$/i.test(text.slice(tagStart, i + 1))) {
        parts.push(text.slice(copiedThrough, tagStart));
        copiedThrough = i + 1;
      }
      tagStart = -1;
    }
  }

  parts.push(text.slice(copiedThrough));
  return parts.join("");
}

/** Strip HTML tags/entities draw.io stores in labels; collapse whitespace. */
function clean(text: string | null): string {
  if (!text) return "";
  const withLineBreaks = text.replace(/<br\s*\/?>/gi, " ");
  return decodeEntities(stripTags(withLineBreaks)).replace(/\s+/g, " ").trim();
}

/** One line of literal Markdown text, including in GFM autolink and list contexts. */
function literal(text: string): string {
  // ASCII punctuation is backslash-escapable; the empty pair <> is already inert.
  return text.replace(/\s+/g, " ").trim().replace(/<>|[!-/:-@[-`{-~]/g, (part) => part === "<>" ? part : `\\${part}`);
}

function displayName(label: string, id: string | null): string {
  return label ? literal(label) : `(unlabeled ${literal(id ?? "null")})`;
}

function shapeOf(style: string): string | null {
  for (const [frag, noun] of SHAPE_TYPES) if ((style || "").includes(frag)) return noun;
  return null;
}

interface Entry {
  cell: DomEl;
  id: string | null;
  label: string;
}

interface PageIndex {
  /** cell id -> cleaned label, including empty labels */
  labels: Map<string, string>;
  /** parent edge id -> separate label texts in file order */
  edgeLabels: Map<string, string[]>;
  /** ids of vertices that are a parent of some other cell */
  containers: Set<string>;
}

function indexPage(cells: Entry[]): PageIndex {
  const labels = new Map<string, string>();
  const edgeLabels = new Map<string, string[]>();
  const parents = new Set<string>();
  for (const { id, cell, label } of cells) {
    if (id !== null) labels.set(id, label);
    const parent = attr(cell, "parent");
    if (!parent) continue;
    parents.add(parent);
    if (label && cell.getAttribute("vertex") === "1" && isEdgeLabel(cell)) {
      const siblings = edgeLabels.get(parent);
      if (siblings) siblings.push(label);
      else edgeLabels.set(parent, [label]);
    }
  }
  const containers = new Set<string>();
  for (const e of cells) {
    if (e.cell.getAttribute("vertex") === "1" && e.id !== null && parents.has(e.id)) containers.add(e.id);
  }
  return { labels, edgeLabels, containers };
}

/** Leaf vertices: real nodes (not containers, not edge labels). */
function leafEntries(cells: Entry[], idx: PageIndex): Entry[] {
  return cells.filter(
    (e) =>
      e.cell.getAttribute("vertex") === "1" &&
      (e.id === null || !idx.containers.has(e.id)) &&
      !isEdgeLabel(e.cell),
  );
}

/** Group leaves by their container's label (else "Ungrouped"), keeping first-seen order. */
function renderComponents(leaves: Entry[], idx: PageIndex): string[] {
  const groups = new Map<string, string[]>();
  for (const { cell, id, label } of leaves) {
    const parent = attr(cell, "parent");
    const named = parent !== null && idx.containers.has(parent) ? idx.labels.get(parent) : undefined;
    const group = named || "Ungrouped";
    const typ = shapeOf(attr(cell, "style") ?? "");
    const item = displayName(label, id) + (typ ? ` _${typ}_` : "");
    const items = groups.get(group);
    if (items) items.push(item);
    else groups.set(group, [item]);
  }

  const lines: string[] = [`### Components (${leaves.length})`, ""];
  const flat = groups.size === 1 && groups.has("Ungrouped");
  for (const [group, items] of groups) {
    if (!flat) lines.push(`- **${literal(group)}**`);
    for (const item of items) lines.push(`${flat ? "" : "  "}- ${item}`);
  }
  return [...lines, ""];
}

function renderRelations(cells: Entry[], idx: PageIndex): string[] {
  const rels: string[] = [];
  for (const e of cells) {
    if (e.cell.getAttribute("edge") !== "1") continue;
    const source = attr(e.cell, "source");
    const target = attr(e.cell, "target");
    if (!source || !target) continue;
    const sourceLabel = idx.labels.get(source);
    const targetLabel = idx.labels.get(target);
    if (sourceLabel === undefined || targetLabel === undefined) continue; // dangling endpoint
    const children = e.id === null ? [] : idx.edgeLabels.get(e.id) ?? [];
    const verb = [e.label, ...children].filter(Boolean).map(literal).join("; ");
    const from = displayName(sourceLabel, source);
    const to = displayName(targetLabel, target);
    rels.push(verb ? `- ${from} —${verb}→ ${to}` : `- ${from} → ${to}`);
  }
  return [`### Relations (${rels.length})`, "", ...(rels.length ? rels : ["_(none)_"]), ""];
}

function describePage(page: DomEl): string[] {
  const model = graphModel(page);
  if (!model) return ["_(compressed page — cannot describe)_"];
  const cells = collectCells(firstByTag(model, "root")).map((cell) => ({
    cell,
    id: attr(cell, "id") || null,
    label: clean(attr(cell, "value")),
  }));
  const idx = indexPage(cells);
  return [...renderComponents(leafEntries(cells, idx), idx), ...renderRelations(cells, idx)];
}

/** Describe a `.drawio` XML string as Markdown. */
export function explainXml(xml: string, title = "diagram"): string {
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const rootEl = doc.documentElement as unknown as DomEl | null;
  if (!rootEl) throw new Error("no root element (malformed XML)");
  const pageList = childrenByTag(rootEl, "diagram");
  const pages = pageList.length ? pageList : [rootEl];

  const lines: string[] = [`# ${literal(title)}`, ""];
  pages.forEach((page, i) => {
    if (pages.length > 1) {
      const name = literal(attr(page, "name") ?? "");
      lines.push(name ? `## Page ${i + 1}: ${name}` : `## Page ${i + 1}`, "");
    }
    lines.push(...describePage(page));
  });
  return lines.join("\n").trimEnd() + "\n";
}

/** Read a `.drawio` file and describe it as Markdown. */
export async function explainFile(path: string): Promise<string> {
  const xml = await readDiagramXml(path);
  const title = basename(path).replace(/\.[^.]*$/, "");
  return explainXml(xml, title);
}
