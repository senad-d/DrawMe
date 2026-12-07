/** Validate, stage, and publish DrawMe motion under a single diagram reservation. */
import { randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, fstatSync, ftruncateSync, openSync, statSync, writeFileSync, type BigIntStats } from "node:fs";
import { open, readFile, rm, writeFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { analyzeDrawioAnimation } from "./animation";
import { readDiagramXml, siblingPath, withDiagramFiles } from "./diagram-files";
import type { DomEl } from "./dom";
import { prepareExport, rejectSourceAlias, sameFile, type PreparedExport } from "./drawio";
import { compileMotion, injectMotion, motionCells, parseMotionSpec, readStoredMotion, selectPage, storeMotion, themeAccent } from "./motion";
import { generateMotionSteps } from "./motion-auto";
import {
  decodeStoredMotion, encodeMotionSpec, type AnimateRequest, type AnimateResult, type MotionOverrides, type MotionSpec,
  type MotionStep, type MotionVersion,
} from "./motion-contract";
import { applyHighlight } from "./motion-focus";
import { pacingWarnings } from "./motion-pacing";
import { applyReveal } from "./motion-reveal";
import { applyTravel, travelDots } from "./motion-travel";
import { pageRoles } from "./page-roles";
import { buildStoryboard, reviewFrames } from "./storyboard";

export type { AnimateResult } from "./motion-contract";

export interface AnimateOptions extends Omit<AnimateRequest, "steps"> {
  steps?: unknown[];
  binary?: string;
  signal?: AbortSignal;
}

const MOTION_LAYERS = [applyReveal, applyHighlight, applyTravel] as const;

interface ResolvedMotion {
  spec: MotionSpec;
  version: MotionVersion;
  changed: boolean;
}

function serialize(original: string, doc: unknown): string {
  let serialized = new XMLSerializer().serializeToString(doc as never);
  const declaration = /^<\?xml[^>]*\?>/.exec(original)?.[0];
  if (declaration && !serialized.startsWith("<?xml")) serialized = `${declaration}\n${serialized}`;
  if (original.endsWith("\n") && !serialized.endsWith("\n")) serialized += "\n";
  return serialized;
}

function readMotionJson(stored: string | null): unknown {
  if (!stored?.trim()) throw new Error("the page has no stored motion; set auto:true to generate steps or pass explicit steps");
  try {
    return JSON.parse(stored);
  } catch (error) {
    throw new Error(`stored motion contains malformed JSON: ${(error as Error).message}`, { cause: error });
  }
}

function requireSpec(raw: unknown, opts: MotionOverrides, generation?: MotionVersion): MotionSpec {
  const errors: string[] = [];
  const spec = parseMotionSpec(raw, errors, opts, generation);
  if (!spec || errors.length > 0) throw new Error(errors.join("; ") || "motion specification is invalid");
  return spec;
}

function resolveSpec(opts: AnimateOptions, model: DomEl, generated?: MotionStep[]): ResolvedMotion {
  const stored = readStoredMotion(model);
  const authored = generated ?? opts.steps;
  if (authored !== undefined) {
    const spec = requireSpec({ steps: authored }, opts, 2);
    return { spec, version: 2, changed: encodeMotionSpec(spec, 2) !== stored };
  }
  const raw = readMotionJson(stored);
  const spec = requireSpec(raw, opts);
  const version = decodeStoredMotion(raw)!.version; // A successful stored parse has decoded this envelope.
  if (version === 1 && opts.loopFade !== undefined) {
    // Upgrade the parsed legacy body, not its raw keys (old metadata may look like new options).
    return { spec: requireSpec(spec, opts, 2), version: 2, changed: true };
  }
  if (opts.loop === undefined && opts.hold === undefined && opts.loopFade === undefined) return { spec, version, changed: false };
  const errors: string[] = [];
  const previous = parseMotionSpec(raw, errors);
  const changed = errors.length > 0 || previous?.loop !== spec.loop || previous?.hold !== spec.hold || previous?.loopFade !== spec.loopFade;
  return { spec, version, changed };
}

function compilePageMotion(opts: AnimateOptions, model: DomEl) {
  const autoRoles = opts.auto === true ? pageRoles(model) : undefined;
  const generated = autoRoles && generateMotionSteps(model, autoRoles);
  const resolved = resolveSpec(opts, model, generated);
  const analysis = compileMotion(resolved.spec, motionCells(model), themeAccent(model), resolved.version);
  if (!analysis.compiled) throw new Error(analysis.errors.join("; "));
  const motion = analysis.compiled;
  const warnings = pacingWarnings(autoRoles ?? pageRoles(model), motion.timeline);
  const dots = resolved.version === 1 ? motion.dots.length : travelDots(motion.timeline).length;
  return { ...resolved, motion, warnings, dots };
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

function checkSource(input: string, original: BigIntStats, current: BigIntStats | undefined): void {
  if (!current?.isFile() || !sameFile(original, current) || original.size !== current.size ||
      original.mtimeNs !== current.mtimeNs || original.ctimeNs !== current.ctimeNs) {
    throw new Error(`diagram source changed during animation: ${input}`);
  }
}

function saveMotion(input: string, xml: string, original: BigIntStats): void {
  // Do not rename a new inode over an editable source: hard-linked paths must see the edit.
  const source = openSync(input, constants.O_RDWR | (constants.O_NONBLOCK ?? 0));
  try {
    checkSource(input, original, fstatSync(source, { bigint: true }));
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
  const original = statSync(input, { bigint: true, throwIfNoEntry: false });
  if (!original) throw new Error(`input file not found: ${input}`);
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
  const { spec, version, changed, motion, warnings, dots } = compilePageMotion(opts, model);
  if (changed) {
    accessSync(input, constants.W_OK);
    storeMotion(model, encodeMotionSpec(spec, version));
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
      async (stage) => writeFile(stage, injectMotion(await readFile(stage, "utf8"), motion, native.flowEdgeIds, { model, layers: MOTION_LAYERS }), "utf8"),
    );
    prepared.push(svg);
    const review = storyboard === undefined ? undefined : reviewFrames(model, motion);
    let board: PreparedExport | undefined;
    if (storyboard !== undefined && review) {
      const boardSource = await stageDiagram(input, buildStoryboard(model, review.frames), temporary);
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
    checkSource(input, original, statSync(input, { bigint: true, throwIfNoEntry: false }));
    if (updated !== undefined) saveMotion(input, updated, original);
    const boardExport = board?.commit(); // Install before retiring any preview at the same path.
    const exported = svg.commit();
    return {
      source: input, saved: changed, page: name, output: exported.output, steps: spec.steps.length, loop: motion.loop,
      sequenceMs: Math.round(motion.sequenceMs), durationMs: Math.round(motion.durationMs),
      animatedCells: motion.targetCellIds.length, drawnConnectors: motion.drawInEdgeIds.length,
      travellingDots: dots, connectorFlows: native.flowEdgeIds.length, pacingWarnings: warnings,
      ...(opts.auto === true && { generatedSteps: spec.steps }),
      ...(boardExport && review && {
        storyboard: boardExport.output, storyboardSha256: boardExport.artifactSha256,
        storyboardFrames: review.frames.length, storyboardFramesTotal: review.total,
      }),
      binary: exported.binary, version: exported.version,
    };
  } finally {
    await Promise.all([...prepared.map((artifact) => artifact.dispose()), ...temporary.map((path) => rm(path, { force: true }))]);
  }
}

/** Validate and verify all requested artifacts before saving the selected page. */
export async function animateDiagram(opts: AnimateOptions): Promise<AnimateResult> {
  if (opts.auto === true && opts.steps !== undefined) throw new Error("auto:true cannot be combined with explicit steps; choose one authoring path");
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
