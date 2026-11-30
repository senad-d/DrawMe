import { constants } from "node:fs";
import { mkdtemp, open, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { DOMParser, XMLSerializer, onWarningStopParsing, type Document, type Element } from "@xmldom/xmldom";
import { DEFAULT_XML_BYTES, DiagramLimitError, readDiagramXml, sessionPath, siblingPath, withDiagramFiles } from "./diagram-files";
import { attr, childrenByTag, firstByTag, graphModel, type DomEl } from "./dom";
import { collectCellsWithIds, pyFloat } from "./geometry";
import { FEATURE_MIN, invokeRenderer, rendererUnavailable, resolveBinary } from "./renderer";

export interface MermaidOptions {
  /** Path to a `.mmd` file. */
  input?: string;
  /** Inline Mermaid text (written to a temp `.mmd`). Provide exactly one source. */
  mermaid?: string;
  output?: string;
  binary?: string;
}

export interface MermaidResult {
  output: string;
  binary: string;
  version?: string;
  command: string;
}

/** ELK layout presets the CLI accepts. Any other value can hang headless runs. */
export const LAYOUT_PRESETS = ["verticalFlow", "horizontalFlow", "verticalTree", "horizontalTree", "radialTree", "organic"] as const;
export type LayoutPreset = (typeof LAYOUT_PRESETS)[number];

export interface LayoutOptions {
  input: string;
  preset: LayoutPreset;
  /** Defaults to a sibling `<name>.layout.drawio`. */
  output?: string;
  binary?: string;
}

export interface LayoutResult extends MermaidResult {
  preset: LayoutPreset;
}

export function mermaidArgs(mmdPath: string, output: string): string[] {
  return ["-x", "-f", "xml", "-o", output, mmdPath];
}

export function layoutArgs(input: string, preset: LayoutPreset, output: string): string[] {
  return ["-x", "-f", "xml", "--layout", preset, "-o", output, input];
}

async function requireFeature(feature: "supportsMermaid" | "supportsLayout", label: string, override?: string) {
  const info = await resolveBinary(override);
  if (!info.available || !info.binary) throw new Error(rendererUnavailable(info));
  if (!info[feature]) {
    throw new Error(`${label} needs draw.io v${FEATURE_MIN}+, but ${info.version ?? "an unknown version"} is installed. Upgrade draw.io Desktop.`);
  }
  return { binary: info.binary, version: info.version };
}

function defaultOutput(input: string, suffix: string): string {
  return siblingPath(input, `${basename(input, extname(input))}${suffix}`);
}

async function withStaging<T>(action: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "drawme-import-"));
  try {
    return await action(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function readEditableXml(path: string, label: string, missing: string): Promise<Document> {
  const xml = await readDiagramXml(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new Error(missing);
    throw error;
  });
  try {
    return new DOMParser({ onError: onWarningStopParsing }).parseFromString(xml, "text/xml");
  } catch {
    // Do not surface raw XML snippets from the parser, including renderer output.
    throw new Error(`${label} is not valid XML`);
  }
}

type XmlElement = Element & DomEl;

function pages(doc: Document): DomEl[] {
  const root = doc.documentElement as XmlElement | null;
  if (root?.tagName === "mxfile") return childrenByTag(root, "diagram");
  return root?.tagName === "mxGraphModel" || root?.tagName === "diagram" ? [root] : [];
}

function editableModel(page: DomEl | undefined, label: string): XmlElement {
  const model = page && graphModel(page);
  if (!model) {
    throw new Error(`${label} has no uncompressed <mxGraphModel>; save the selected page uncompressed in draw.io`);
  }
  return model as XmlElement;
}

function graphCells(model: DomEl, label: string) {
  const root = firstByTag(model, "root");
  if (!root) throw new Error(`${label} has no graph <root>`);
  const { cells, ids } = collectCellsWithIds(root);
  if (ids.has("") || cells.length !== ids.size) throw new Error(`${label} has missing or duplicate cell IDs`);
  return ids;
}

function checkedGeometry(cell: DomEl, label: string): XmlElement | undefined {
  const geometries = childrenByTag(cell, "mxGeometry");
  const geometry = geometries[0];
  if (!geometry) return undefined;
  const parts = [geometry, ...childrenByTag(geometry, "mxPoint"), ...childrenByTag(geometry, "mxRectangle")];
  for (const array of childrenByTag(geometry, "Array")) parts.push(...childrenByTag(array, "mxPoint"));
  const invalid = parts.some((part) => ["x", "y", "width", "height"].some((name) => {
    const value = attr(part, name);
    return value !== null && !Number.isFinite(pyFloat(value));
  }));
  if (geometries.length !== 1 || invalid) throw new Error(`${label} has invalid geometry`);
  return geometry as XmlElement;
}

async function installEditableXml(output: string, doc: Document): Promise<void> {
  const xml = new XMLSerializer().serializeToString(doc);
  const bytes = Buffer.byteLength(xml);
  if (bytes > DEFAULT_XML_BYTES) throw new DiagramLimitError(DEFAULT_XML_BYTES);
  // Don't truncate before checking the descriptor. Writing in place keeps existing
  // hard links (including aliases reserved by other diagram mutators) intact.
  const file = await open(output, constants.O_WRONLY | constants.O_CREAT | (constants.O_NONBLOCK ?? 0));
  try {
    if (!(await file.stat()).isFile()) throw new Error(`output is not a regular file: ${output}`);
    await file.writeFile(xml, "utf8");
    await file.truncate(bytes);
  } finally {
    await file.close();
  }
}

async function mermaidFileOperand(input: string): Promise<string> {
  const file = await stat(input).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new Error(`input file not found: ${input}`);
    throw error;
  });
  if (!file.isFile()) throw new Error(`input is not a regular file: ${input}`);
  // Let the OS resolve directory symlink/.. components, but preserve the .mmd
  // basename (draw.io uses the filename extension, including on symlinks).
  return join(await realpath(dirname(input)), basename(input));
}

/** Convert Mermaid to a finite, editable diagram. Mermaid already supplies placement. */
export async function convertMermaid(opts: MermaidOptions): Promise<MermaidResult> {
  const input = opts.input?.trim() ? opts.input : undefined;
  const mermaid = opts.mermaid?.trim() ? opts.mermaid : undefined;
  if ((input === undefined) === (mermaid === undefined)) {
    throw new Error("provide exactly one: either `input` (a .mmd file path) or `mermaid` (inline Mermaid text)");
  }
  const cwd = process.cwd();
  const output = opts.output ?? (input ? defaultOutput(input, ".drawio") : join(cwd, "diagram.drawio"));
  const destination = sessionPath(cwd, output);
  const source = input === undefined ? undefined : sessionPath(cwd, input);
  return withDiagramFiles(source ? [source, destination] : [destination], undefined, async () => {
    const info = await requireFeature("supportsMermaid", "Mermaid conversion", opts.binary);
    return withStaging(async (dir) => {
      const mmd = source ? await mermaidFileOperand(source) : join(dir, "diagram.mmd");
      if (mermaid !== undefined) await writeFile(mmd, mermaid, "utf8");
      const staged = join(dir, "converted.drawio");
      const command = await invokeRenderer(info.binary, mermaidArgs(mmd, staged));
      const label = "Mermaid conversion output";
      const doc = await readEditableXml(staged, label, "Mermaid conversion produced no output");
      const convertedPages = pages(doc);
      if (!convertedPages.length) throw new Error(`${label} has no diagram pages`);
      for (const page of convertedPages) {
        const model = editableModel(page, label);
        for (const cell of graphCells(model, label).values()) checkedGeometry(cell, label);
        model.setAttribute("page", "1");
      }
      await installEditableXml(destination, doc);
      return { output, ...info, command };
    });
  });
}

/** Lay out only the first graph, retaining the original document outside of cell geometry. */
export async function applyLayout(opts: LayoutOptions): Promise<LayoutResult> {
  const { input, preset } = opts;
  if (!LAYOUT_PRESETS.includes(preset)) {
    throw new Error(`unknown layout preset '${preset}'. Allowed: ${LAYOUT_PRESETS.join(", ")}`);
  }
  const cwd = process.cwd();
  const source = sessionPath(cwd, input);
  const output = opts.output ?? defaultOutput(input, ".layout.drawio");
  const destination = sessionPath(cwd, output);
  return withDiagramFiles([source, destination], undefined, async () => {
    const doc = await readEditableXml(source, "layout input", `input file not found: ${input}`);
    const original = editableModel(pages(doc)[0], "layout input");
    const originalCells = graphCells(original, "layout input");
    const info = await requireFeature("supportsLayout", "The --layout pass", opts.binary);
    return withStaging(async (dir) => {
      const snapshot = join(dir, "selected.drawio");
      const staged = join(dir, "laid-out.drawio");
      await writeFile(snapshot, new XMLSerializer().serializeToString(original), "utf8");
      const command = await invokeRenderer(info.binary, layoutArgs(snapshot, preset, staged));
      const label = "layout output";
      const result = await readEditableXml(staged, label, "layout produced no output");
      const updates = graphCells(editableModel(pages(result)[0], label), label);
      if (updates.size !== originalCells.size) throw new Error(`${label} does not match the selected graph`);
      for (const [id, cell] of originalCells) {
        const update = updates.get(id);
        // Placement is relative to the parent, and waypoints are for these exact terminals.
        if (!update || ["parent", "source", "target"].some((name) => (attr(cell, name) ?? "") !== (attr(update, name) ?? ""))) {
          throw new Error(`${label} does not match the selected graph`);
        }
        const oldGeometry = firstByTag(cell, "mxGeometry") as XmlElement | null;
        const geometry = checkedGeometry(update, label);
        if (oldGeometry && !geometry) throw new Error(`${label} is missing cell geometry`);
        if (geometry) {
          const node = cell as XmlElement;
          const placed = doc.importNode(geometry, true);
          if (oldGeometry) node.replaceChild(placed, oldGeometry);
          else node.appendChild(placed);
        }
      }
      await installEditableXml(destination, doc);
      return { output, preset, ...info, command };
    });
  });
}
