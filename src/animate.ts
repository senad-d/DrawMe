/** Validate, stage, and publish DrawMe motion under a single diagram reservation. */
import { randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, ftruncateSync, openSync, writeFileSync } from "node:fs";
import { open, readFile, rm, writeFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { analyzeDrawioAnimation } from "./animation";
import { readDiagramXml, siblingPath, withDiagramFiles } from "./diagram-files";
import type { DomEl } from "./dom";
import { prepareExport, rejectSourceAlias, type PreparedExport } from "./drawio";
import {
  type MotionSpec,
  compileMotion,
  injectMotion,
  motionCells,
  parseMotionSpec,
  readStoredMotion,
  selectPage,
  storeMotion,
  themeAccent,
} from "./motion";
import { buildStoryboard, sampleFrames } from "./storyboard";

export interface AnimateOptions {
  input: string;
  /** New motion steps. Omit to re-export the motion already stored on the page. */
  steps?: unknown[];
  loop?: boolean;
  hold?: number;
  pageIndex?: number;
  output?: string;
  /** Render a storyboard PNG of the visual batch end states (default true). */
  storyboard?: boolean;
  binary?: string;
  signal?: AbortSignal;
}

export interface AnimateResult {
  source: string;
  /** True when the motion spec was written into the source file. */
  saved: boolean;
  page: string;
  output: string;
  steps: number;
  loop: boolean;
  sequenceMs: number;
  durationMs: number;
  animatedCells: number;
  drawnConnectors: number;
  travellingDots: number;
  connectorFlows: number;
  storyboard?: string;
  storyboardSha256?: string;
  storyboardFrames?: number;
  storyboardFramesTotal?: number;
  binary: string;
  version?: string;
}

function serialize(original: string, doc: unknown): string {
  let serialized = new XMLSerializer().serializeToString(doc as never);
  const declaration = /^<\?xml[^>]*\?>/.exec(original)?.[0];
  if (declaration && !serialized.startsWith("<?xml")) serialized = `${declaration}\n${serialized}`;
  if (original.endsWith("\n") && !serialized.endsWith("\n")) serialized += "\n";
  return serialized;
}

function resolveSpec(opts: AnimateOptions, model: DomEl): { spec: MotionSpec; changed: boolean } {
  const errors: string[] = [];
  const stored = readStoredMotion(model);
  let raw: unknown = { steps: opts.steps };
  if (opts.steps === undefined) {
    if (!stored?.trim()) throw new Error("the page has no stored motion; pass steps to define one");
    try {
      raw = JSON.parse(stored);
    } catch (error) {
      throw new Error(`stored motion contains malformed JSON: ${(error as Error).message}`, { cause: error });
    }
  }
  const spec = parseMotionSpec(raw, errors, opts);
  if (!spec || errors.length > 0) throw new Error(errors.join("; ") || "motion specification is invalid");
  if (opts.steps !== undefined) return { spec, changed: JSON.stringify(spec) !== stored };
  if (opts.loop === undefined && opts.hold === undefined) return { spec, changed: false };
  const previous = parseMotionSpec(raw, errors);
  return { spec, changed: errors.length > 0 || previous?.loop !== spec.loop || previous?.hold !== spec.hold };
}

async function stageDiagram(input: string, xml: string, cleanup: string[]): Promise<string> {
  // Stay beside the input so resolving any relative image references starts in the same directory.
  const path = siblingPath(input, `.drawme-motion-${randomUUID()}.drawio`);
  const handle = await open(path, "wx", 0o600);
  cleanup.push(path);
  try {
    await handle.writeFile(xml, "utf8");
    return path;
  } finally {
    await handle.close();
  }
}

function saveMotion(input: string, xml: string): void {
  // Do not rename a new inode over an editable source: hard-linked paths must see the edit.
  const source = openSync(input, "r+");
  try {
    writeFileSync(source, xml, "utf8");
    ftruncateSync(source, Buffer.byteLength(xml, "utf8"));
  } finally {
    closeSync(source);
  }
}

function checkDistinctOutputs(svg: PreparedExport, board: PreparedExport, input: string): void {
  const svgEntry = svg.publicationDestination;
  const boardEntry = board.publicationDestination;
  // Case sensitivity belongs to the target filesystem, not the OS. Refuse ambiguous
  // spellings even for dangling links, without conflating distinct hard-link entries.
  const entryKey = (entry: string) => entry.toLowerCase().toUpperCase().normalize();
  if (entryKey(svgEntry) === entryKey(boardEntry)) {
    throw new Error("animated SVG and storyboard resolve to the same output file or differ only by case; choose a different SVG output");
  }
  rejectSourceAlias(input, boardEntry);
}

async function animateReserved(opts: AnimateOptions, output: string, storyboard: string | undefined): Promise<AnimateResult> {
  const { input, signal, binary } = opts;
  const pageIndex = opts.pageIndex ?? 1;
  const xml = await readDiagramXml(input).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new Error(`input file not found: ${input}`);
    throw error;
  });
  const doc = new DOMParser({ onError(level) {
    if (level !== "warning") throw new Error("invalid diagram XML");
  } }).parseFromString(xml, "text/xml");
  const root = doc.documentElement as unknown as DomEl | null;
  if (!root) throw new Error("no root element (malformed XML)");
  const { model, name } = selectPage(root, pageIndex);
  // Native analysis uses its own parse, and cannot rewrite the DOM we will save.
  const native = analyzeDrawioAnimation(xml, pageIndex);
  if (native.errors.length > 0) throw new Error(native.errors.join("; "));
  if (native.sequence?.enabled) {
    throw new Error(
      "the page already has a native draw.io page animation; remove its animation attribute (or set enabled:false) so the motion steps are the only timeline",
    );
  }
  const { spec, changed } = resolveSpec(opts, model);
  const analysis = compileMotion(spec, motionCells(model), themeAccent(model));
  if (!analysis.compiled) throw new Error(analysis.errors.join("; "));
  const motion = analysis.compiled;
  if (changed) {
    accessSync(input, constants.W_OK);
    storeMotion(model, JSON.stringify(spec));
  }
  if (storyboard !== undefined) rejectSourceAlias(input, storyboard);
  const updated = changed ? serialize(xml, doc) : undefined;
  const temporary: string[] = [];
  const prepared: PreparedExport[] = [];
  try {
    signal?.throwIfAborted();
    const renderInput = updated === undefined ? input : await stageDiagram(input, updated, temporary);
    const svg = await prepareExport(
      { input, format: "svg", output, pageIndex: opts.pageIndex, binary, signal }, renderInput,
      async (stage) => writeFile(stage, injectMotion(await readFile(stage, "utf8"), motion, native.flowEdgeIds), "utf8"),
    );
    prepared.push(svg);
    const frames = storyboard === undefined ? [] : sampleFrames(motion.frames);
    let board: PreparedExport | undefined;
    if (storyboard !== undefined) {
      const boardSource = await stageDiagram(input, buildStoryboard(model, frames), temporary);
      // Its source is the generated board, not the original diagram's preview owner.
      board = await prepareExport({ input: boardSource, format: "png", mode: "final", embed: false, output: storyboard, binary, signal }, boardSource);
      prepared.push(board);
      checkDistinctOutputs(svg, board, input);
    } else {
      // Recheck the SVG publication target before touching the source file.
      void svg.publicationDestination;
    }

    // No yield between the abort gate and publication. This is not a crash-atomic filesystem commit.
    signal?.throwIfAborted();
    if (updated !== undefined) saveMotion(input, updated);
    const boardExport = board?.commit(); // Install before retiring any preview at the same path.
    const exported = svg.commit();
    return {
      source: input, saved: changed, page: name, output: exported.output, steps: spec.steps.length, loop: motion.loop,
      sequenceMs: Math.round(motion.sequenceMs), durationMs: Math.round(motion.durationMs),
      animatedCells: motion.targetCellIds.length, drawnConnectors: motion.drawInEdgeIds.length,
      travellingDots: motion.dots.length, connectorFlows: native.flowEdgeIds.length,
      ...(boardExport && {
        storyboard: boardExport.output, storyboardSha256: boardExport.artifactSha256,
        storyboardFrames: frames.length, storyboardFramesTotal: motion.frames.length,
      }),
      binary: exported.binary, version: exported.version,
    };
  } finally {
    await Promise.all([...prepared.map((artifact) => artifact.dispose()), ...temporary.map((path) => rm(path, { force: true }))]);
  }
}

/** Validate and verify all requested artifacts before saving the selected page. */
export async function animateDiagram(opts: AnimateOptions): Promise<AnimateResult> {
  const stem = basename(opts.input, extname(opts.input));
  const defaultOutput = siblingPath(opts.input, `${stem}.animated.svg`);
  const output = opts.output ?? defaultOutput;
  const pageIndex = opts.pageIndex ?? 1;
  const storyboard = (opts.storyboard ?? true)
    ? pageIndex === 1 && output === defaultOutput
      ? siblingPath(opts.input, `${stem}.storyboard.png`)
      : `${output}.page-${pageIndex}.frames.png`
    : undefined;
  const paths = [opts.input, output];
  if (storyboard !== undefined) paths.push(storyboard);
  return withDiagramFiles(paths, opts.signal, () => animateReserved(opts, output, storyboard));
}
