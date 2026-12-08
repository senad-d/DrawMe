/** Public draw.io facade and verified export publication boundary. */
import { createHash } from "node:crypto";
import {
  type BigIntStats, accessSync, chmodSync, chownSync, constants, existsSync, lstatSync, readlinkSync,
  realpathSync, renameSync, statSync, unlinkSync,
} from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { DOMParser } from "@xmldom/xmldom";
import { enhanceAnimatedSvg, type AnimatedSvgSummary } from "./animation";
import { readDiagramXml, sessionPath, withDiagramFiles } from "./diagram-files";
import { type DomEl, childrenByTag, firstByTag, graphModel } from "./dom";
import {
  type ExportFormat, type ExportMode, type ExportOptions, type ExportPlan,
  MAX_FINAL_RASTER_PIXELS, MAX_REVIEW_SIDE, planExport,
} from "./export-plan";
import { collectCellsWithIds, contentBounds } from "./geometry";
import { inspectPng, repairPng } from "./png";
import { INDEX_MIN, invokeRenderer, rendererUnavailable, resolveBinary, supportsPageIndex } from "./renderer";
import { assertStandaloneImages } from "./svg-helpers";
import { finishSvgFile } from "./svgexport";

export * from "./editable-import";
export * from "./export-plan";
export * from "./renderer";

export interface ExportResult {
  output: string;
  format: ExportFormat;
  mode: ExportMode;
  embed: boolean;
  /** True only when native animated SVG export was explicitly requested and verified. */
  animated: boolean;
  animation?: AnimatedSvgSummary;
  binary: string;
  version?: string;
  /** True if the truncated `-e` PNG IEND chunk was repaired after export. */
  repaired: boolean;
  /** Exact verified bytes of an unembedded PNG, whether or not it is a preview. */
  artifactSha256?: string;
  /** True when a preview replaced an earlier tracked preview of the same source. */
  replacedPreview: boolean;
  /** Superseded preview artifacts removed after this successful preview or final export. */
  removedPreviews: string[];
  /** Best-effort preview cleanup failures; the export itself still succeeded. */
  previewCleanupWarnings: string[];
  command: string;
}

export interface PreparedExport {
  readonly publicationDestination: string;
  commit(): ExportResult;
  dispose(): Promise<void>;
}

interface TrackedPreview {
  displayPath: string;
  /** Never unlink the target of a user-supplied output symlink. */
  removable: boolean;
  file: BigIntStats;
}

/** Preview ownership snapshots, grouped by canonical source and destination. */
const previewOutputs = new Map<string, Map<string, TrackedPreview>>();

interface PreviewCleanup {
  removed: string[];
  warnings: string[];
  /** A tracked preview for the same source existed before this export (even at the same path). */
  replaced: boolean;
}

function fileAt(path: string): BigIntStats | undefined {
  return lstatSync(path, { bigint: true, throwIfNoEntry: false });
}

export function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

function stillOwned(current: BigIntStats | undefined, tracked: TrackedPreview): boolean {
  return current?.isFile() === true && sameFile(current, tracked.file) && current.ctimeNs === tracked.file.ctimeNs &&
    current.mtimeNs === tracked.file.mtimeNs && current.size === tracked.file.size;
}

/** Check and unlink without yielding to another export between those operations. */
function retirePreviews(key: string, destination: string, latest: TrackedPreview | undefined): PreviewCleanup {
  const removed: string[] = [];
  const warnings: string[] = [];
  const retained = new Map<string, TrackedPreview>();
  let replaced = false;
  if (latest) retained.set(destination, latest);
  for (const [path, preview] of previewOutputs.get(key) ?? []) {
    if (path === destination) continue;
    try {
      const current = fileAt(path);
      if (current && !current.isFile()) {
        warnings.push(`${preview.displayPath}: no longer a regular file; left in place`);
      } else if (stillOwned(current, preview)) {
        replaced = true;
        if (preview.removable) {
          unlinkSync(path);
          removed.push(preview.displayPath);
        }
      }
    } catch (error) {
      retained.set(path, preview);
      warnings.push(`${preview.displayPath}: ${(error as Error).message}`);
    }
  }
  if (retained.size > 0) previewOutputs.set(key, retained);
  else previewOutputs.delete(key);
  return { removed, warnings, replaced: latest !== undefined && replaced };
}

function diagramPages(xml: string): DomEl[] {
  const root = new DOMParser({ onError(level) {
    if (level !== "warning") throw new Error("invalid diagram XML");
  } }).parseFromString(xml, "text/xml").documentElement as unknown as DomEl | null;
  if (!root) return [];
  return root.tagName === "mxGraphModel" || root.tagName === "diagram" ? [root] : childrenByTag(root, "diagram");
}

function measurePage(page: DomEl | undefined): { width: number; height: number } | undefined {
  const model = page && graphModel(page);
  if (!model) return undefined;
  const { cells, ids } = collectCellsWithIds(firstByTag(model, "root"));
  const bounds = contentBounds(cells, ids);
  return bounds ? { width: bounds.maxX - bounds.minX, height: bounds.maxY - bounds.minY } : undefined;
}

/** Size of visible page content, or undefined for a missing or unmeasurable page. */
export async function pageContentSize(input: string, pageIndex: number): Promise<{ width: number; height: number } | undefined> {
  return measurePage(diagramPages(await readDiagramXml(input))[pageIndex - 1]);
}

/** Internal alias guard also used for a storyboard generated from a diagram. */
export function rejectSourceAlias(input: string, output: string): void {
  const source = statSync(input, { bigint: true });
  const destination = statSync(output, { bigint: true, throwIfNoEntry: false });
  if (destination && sameFile(source, destination)) throw new Error(`output aliases the input file: ${output}`);
}

function publicationPath(output: string): string {
  let path = output;
  const seen = new Set<string>();
  for (;;) {
    if (path.endsWith("/") || path.endsWith(sep)) throw new Error(`export destination must name a file: ${output}`);
    const parent = realpathSync.native(dirname(path));
    const entry = join(parent, basename(path));
    if (!fileAt(entry)?.isSymbolicLink()) return entry;
    if (seen.has(entry)) throw new Error(`export destination has a symlink loop: ${output}`);
    seen.add(entry);
    path = sessionPath(parent, readlinkSync(entry));
  }
}

function checkDestination(destination: string): BigIntStats | undefined {
  const existing = fileAt(destination);
  if (existing && !existing.isFile()) throw new Error(`export destination is not a regular file: ${destination}`);
  accessSync(dirname(destination), constants.W_OK | constants.X_OK);
  if (existing) accessSync(destination, constants.W_OK);
  return existing;
}

/** Renaming over a file must not broaden access to its contents. */
function preserveFileAccess(existing: BigIntStats, staged: string): void {
  const rendered = statSync(staged, { bigint: true });
  if (existing.uid !== rendered.uid || existing.gid !== rendered.gid) {
    chownSync(staged, Number(existing.uid), Number(existing.gid));
  }
  chmodSync(staged, Number(existing.mode & 0o777n));
}

function checkPublication(
  plan: ExportPlan, key: string, destination: string, implicitPreview: boolean,
) {
  if (publicationPath(plan.output) !== destination) throw new Error(`export destination changed: ${plan.output}`);
  rejectSourceAlias(plan.input, destination);
  const existing = checkDestination(destination);
  const linked = fileAt(plan.output)?.isSymbolicLink() === true;
  const previous = plan.mode === "preview" ? previewOutputs.get(key)?.get(destination) : undefined;
  const replaced = previous !== undefined && stillOwned(existing, previous);
  if (implicitPreview && (linked || (existing && !(replaced && previous?.removable)))) {
    throw new Error(`preview destination is already in use: ${plan.output}; choose an explicit output`);
  }
  return { existing, linked, replaced };
}

function requireRenderedFile(plan: ExportPlan, staged: string): BigIntStats {
  const file = fileAt(staged);
  if (!file) throw new Error(`draw.io reported no error but the output was not created: ${plan.output}`);
  if (!file.isFile()) throw new Error(`draw.io output is not a regular file: ${plan.output}`);
  return file;
}

interface RasterSize { width: number; height: number }

/** Read the SOF dimensions, skipping length-prefixed JPEG marker segments, not searching compressed data. */
function jpegSize(data: Buffer): RasterSize | undefined {
  if (data.length < 4 || data.readUInt16BE(0) !== 0xffd8 || data.readUInt16BE(data.length - 2) !== 0xffd9) return;
  let offset = 2;
  let size: RasterSize | undefined;
  while (offset + 3 < data.length && data[offset++] === 0xff) {
    while (data[offset] === 0xff) offset++;
    const marker = data[offset++];
    if (offset + 2 > data.length || marker === 0 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) return;
    const length = data.readUInt16BE(offset);
    if (length < 2 || offset + length > data.length - 2) return;
    if (marker === 0xda) return length >= 6 && offset + length < data.length - 2 ? size : undefined;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (size || length < 11 || length !== 8 + 3 * data[offset + 7]) return;
      const height = data.readUInt16BE(offset + 3);
      const width = data.readUInt16BE(offset + 5);
      if (!width || !height) return;
      size = { width, height };
    }
    offset += length;
  }
}

function exceedsReview(plan: ExportPlan, size: RasterSize): boolean {
  return plan.mode === "preview" && Math.max(size.width, size.height) > MAX_REVIEW_SIDE;
}

async function verifyRenderedFile(plan: ExportPlan, staged: string): Promise<{
  repaired: boolean; artifactSha256?: string; oversized?: RasterSize;
}> {
  requireRenderedFile(plan, staged);
  if (plan.format === "png") {
    if (plan.embed) return { repaired: await repairPng(staged, true) };
    const data = await readFile(staged);
    const png = inspectPng(data);
    if (png.editable) throw new Error("draw.io returned editable metadata in an unembedded PNG");
    if (exceedsReview(plan, png)) return { repaired: false, oversized: png };
    return { repaired: false, artifactSha256: createHash("sha256").update(data).digest("hex") };
  }
  if (plan.format === "svg") {
    try {
      await finishSvgFile(staged, plan.svgMargin);
    } catch (error) {
      throw new Error(`SVG post-processing failed: ${(error as Error).message}`, { cause: error });
    }
  } else {
    const data = await readFile(staged);
    if (plan.format === "jpg") {
      const size = jpegSize(data);
      if (!size) throw new Error(`draw.io output is not a complete JPG: ${plan.output}`);
      if (size.width * size.height > MAX_FINAL_RASTER_PIXELS) {
        throw new Error(`draw.io output exceeds the ${MAX_FINAL_RASTER_PIXELS}-pixel JPG limit`);
      }
      if (exceedsReview(plan, size)) return { repaired: false, oversized: size };
    } else if (data.subarray(0, 5).toString("ascii") !== "%PDF-" || !data.subarray(-32).toString("ascii").trimEnd().endsWith("%%EOF")) {
      throw new Error(`draw.io output is not a complete PDF: ${plan.output}`);
    }
  }
  return { repaired: false };
}

async function invokeExport(binary: string, args: string[], signal: AbortSignal | undefined): Promise<string> {
  try {
    return await invokeRenderer(binary, args, signal);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    // Runtime supplies only a safe launch/exit/timeout error; child exceptions and output are not its cause.
    throw new Error(`draw.io export failed: ${(error as Error).message}`, { cause: error });
  }
}

async function renderVerified(plan: ExportPlan, staged: string, input: string, binary: string, signal?: AbortSignal) {
  // draw.io selects the encoder from the staged suffix even when -f is given.
  const args = [...plan.args.slice(0, -1), staged, input, ...plan.linuxExtra];
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const command = await invokeExport(binary, args, signal);
    signal?.throwIfAborted();
    const { oversized, ...verified } = await verifyRenderedFile(plan, staged);
    if (!oversized) return { ...verified, command };
    // Correct for the actual aspect of unmeasurable content (e.g. compressed pages).
    // An uncooperative renderer gets at most one retry, and must create fresh output.
    const axis = args.findIndex((arg) => arg === "--width" || arg === "--height");
    const border = Number(args[args.indexOf("-b") + 1]);
    const requested = Number(args[axis + 1]);
    const smaller = Math.floor(requested * (MAX_REVIEW_SIDE - 2) / Math.max(oversized.width, oversized.height));
    if (attempt || axis < 0 || smaller <= 2 * border || smaller >= requested) {
      throw new Error(`draw.io preview exceeds the ${MAX_REVIEW_SIDE}px review side limit`);
    }
    args[axis + 1] = String(smaller);
    unlinkSync(staged);
  }
}

async function finalizeAnimatedSvg(
  plan: ExportPlan, input: string, staged: string, pageIndex: number | undefined, finishStagedSvg?: (path: string) => Promise<void>,
): Promise<AnimatedSvgSummary | undefined> {
  if (plan.format !== "svg" || !(plan.animated || finishStagedSvg)) return;
  try {
    const animation = plan.animated ? await enhanceAnimatedSvg(input, staged, pageIndex) : undefined;
    await finishStagedSvg?.(staged);
    requireRenderedFile(plan, staged);
    assertStandaloneImages(await readFile(staged, "utf8"));
    return animation;
  } catch (error) {
    throw new Error(`animated SVG verification failed: ${(error as Error).message}`, { cause: error });
  }
}

/** Render and verify privately. Callers must already hold the needed diagram reservations. */
export async function prepareExport(
  opts: ExportOptions, renderInput: string, finishStagedSvg?: (path: string) => Promise<void>,
): Promise<PreparedExport> {
  const { signal } = opts;
  signal?.throwIfAborted();
  const cwd = process.cwd();
  const source = sessionPath(cwd, opts.input);
  const renderPath = sessionPath(cwd, renderInput);
  const explicit = opts.output === undefined ? undefined : sessionPath(cwd, opts.output);
  if (explicit !== undefined) {
    // Preserve alias rejection even if the request also has a conflicting suffix.
    rejectSourceAlias(source, explicit);
    checkDestination(publicationPath(explicit));
  }
  if (opts.pageIndex !== undefined && (!Number.isSafeInteger(opts.pageIndex) || opts.pageIndex <= 0)) {
    throw new Error("pageIndex must be a positive integer");
  }
  const pages = diagramPages(await readDiagramXml(renderPath));
  if (opts.pageIndex !== undefined && opts.pageIndex > pages.length) {
    throw new Error(`pageIndex ${opts.pageIndex} is out of range (${pages.length} pages)`);
  }
  const content = measurePage(pages[(opts.pageIndex ?? 1) - 1]);
  // Keep the caller's spelling in receipts; only filesystem/CLI operands are anchored.
  const plan = planExport(opts, undefined, false, content?.width, content?.height);
  const output = plan.output;
  plan.input = source;
  plan.output = sessionPath(cwd, output);
  const destination = publicationPath(plan.output);
  const key = realpathSync.native(source);
  const implicitPreview = plan.mode === "preview" && explicit === undefined;
  checkPublication(plan, key, destination, implicitPreview);

  const info = await resolveBinary(opts.binary, signal);
  const { binary } = info;
  if (!info.available || !binary) throw new Error(rendererUnavailable(info));
  if (opts.pageIndex !== undefined && !supportsPageIndex(info.version)) {
    throw new Error(`explicit pageIndex requires draw.io ${INDEX_MIN} or later (found ${info.version ?? "unknown version"})`);
  }

  signal?.throwIfAborted();
  const stageDir = await mkdtemp(join(dirname(destination), ".drawme-export-"));
  const staged = join(stageDir, `artifact.${plan.format}`);
  const dispose = () => rm(stageDir, { recursive: true, force: true });
  try {
    const verified = await renderVerified(plan, staged, renderPath, binary, signal);
    const animation = await finalizeAnimatedSvg(plan, renderPath, staged, opts.pageIndex, finishStagedSvg);
    const stagedFile = requireRenderedFile(plan, staged);
    const check = () => {
      signal?.throwIfAborted();
      const currentStage = requireRenderedFile(plan, staged);
      if (!sameFile(stagedFile, currentStage) || stagedFile.size !== currentStage.size || stagedFile.mtimeNs !== currentStage.mtimeNs) {
        throw new Error(`verified draw.io output changed before publication: ${output}`);
      }
      const current = checkPublication(plan, key, destination, implicitPreview);
      if (current.existing) preserveFileAccess(current.existing, staged);
      return current;
    };
    check();
    return {
      get publicationDestination() {
        // Paired callers can recheck both targets before touching either public file.
        check();
        return destination;
      },
      commit() {
        const { linked, replaced } = check();
        signal?.throwIfAborted();
        renameSync(staged, destination);
        const published = plan.mode === "preview" ? fileAt(destination) : undefined;
        const latest = published && sameFile(published, stagedFile)
          ? { displayPath: output, removable: !linked, file: published }
          : undefined;
        const cleanup = retirePreviews(key, destination, latest);
        return {
          ...verified, output, format: plan.format, mode: plan.mode, embed: plan.embed, animated: plan.animated,
          animation, binary, version: info.version, replacedPreview: replaced || cleanup.replaced,
          removedPreviews: cleanup.removed, previewCleanupWarnings: cleanup.warnings,
        };
      },
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

/** Reserve the source once and commit matched, verified bytes before retiring previews. */
export async function exportDiagram(opts: ExportOptions, finishStagedSvg?: (path: string) => Promise<void>): Promise<ExportResult> {
  opts.signal?.throwIfAborted();
  if (!existsSync(opts.input)) throw new Error(`input file not found: ${opts.input}`);
  return withDiagramFiles([opts.input], opts.signal, async () => {
    const prepared = await prepareExport(opts, opts.input, finishStagedSvg);
    try {
      return prepared.commit();
    } finally {
      await prepared.dispose();
    }
  });
}
