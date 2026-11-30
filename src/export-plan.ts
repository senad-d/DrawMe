import { platform } from "node:os";
import { basename, extname } from "node:path";
import { siblingPath } from "./diagram-files";
import { DEFAULT_FIT_MARGIN } from "./fitcanvas";
import { assertRendererUser } from "./renderer";

export type ExportFormat = "png" | "svg" | "pdf" | "jpg";
export type ExportMode = "preview" | "final";

export interface ExportOptions {
  input: string;
  format?: ExportFormat;
  mode?: ExportMode;
  output?: string;
  scale?: number;
  width?: number;
  height?: number;
  transparent?: boolean;
  border?: number;
  pageIndex?: number;
  embed?: boolean;
  /** Require and verify animation in a final SVG, compiling portable page sequences when present. */
  animated?: boolean;
  binary?: string;
  signal?: AbortSignal;
}

export interface ExportPlan {
  format: ExportFormat;
  mode: ExportMode;
  embed: boolean;
  animated: boolean;
  output: string;
  /** Export flags ending with `-o <output>`. The input path is appended after these. */
  args: string[];
  input: string;
  /** Flags that must go AFTER the input path on Linux (draw.io argument-parsing quirk). */
  linuxExtra: string[];
  /** SVG only: outer margin DrawMe adds after export (draw.io's own SVG border is uneven). */
  svgMargin: number;
}

export const MAX_FINAL_RASTER_PIXELS = 6_000_000;
export const MAX_REVIEW_SIDE = 2_000;

/** Derive a sibling without normalizing symlink/.. in its parent path. */
export function deriveOutput(input: string, format: ExportFormat, embed: boolean, mode: ExportMode = "final"): string {
  const name = basename(input);
  const ext = extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  const suffix = mode === "preview" ? `preview.${format}` : format === "png" && embed ? "drawio.png" : format;
  return siblingPath(input, `${stem}.${suffix}`);
}

function requirePositiveInteger(name: string, value: number | undefined): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) {
    throw new Error(`${name} must be a positive integer`);
  }
}

function isPositiveFinite(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0;
}

/** The requested scale, lowered so the bordered raster stays within MAX_FINAL_RASTER_PIXELS. */
export function cappedScale(scale: number, margin: number, contentWidth?: number, contentHeight?: number): number {
  if (!isPositiveFinite(contentWidth) || !isPositiveFinite(contentHeight)) return scale;
  const max = Math.sqrt(MAX_FINAL_RASTER_PIXELS) / Math.sqrt(contentWidth + 2 * margin) / Math.sqrt(contentHeight + 2 * margin);
  if (scale <= max) return scale;
  // Leave rounding room at ordinary scales, without rounding very small scales to zero.
  return Math.floor(max * 100) / 100 || max;
}

type Sizing = { flag: "--width" | "--height" | "-s"; value: number; border: number };

/** Find the largest fitting request on one axis. The other axis is only an estimate. */
function boundedSide(request: number, border: number, sideLimit: number, ratio?: number): number {
  const padding = 2 * border;
  const hi = Math.min(request, sideLimit);
  const lo = Math.floor(padding) + 1;
  if (hi < lo) throw new Error("raster size is too small for the border; reduce border or change the requested size");
  // With unmeasurable bounds a single axis does not guarantee the actual area.
  if (ratio === undefined) return hi;

  const fits = (side: number) => {
    // draw.io fits the content to the given axis, adds padding, then resizes the
    // bordered image to enforce the final dimension. Reserve room for rounding on the other axis.
    const estimated = Math.ceil(side * ((side * ratio + padding) / (side + padding))) + 2;
    const other = ratio <= 1 ? Math.min(side, estimated) : estimated;
    return other <= sideLimit && side * other <= MAX_FINAL_RASTER_PIXELS;
  };
  let low = lo;
  let high = hi;
  while (low <= high) {
    const side = Math.floor((low + high) / 2);
    if (fits(side)) low = side + 1;
    else high = side - 1;
  }
  if (high < lo) throw new Error("raster aspect and border cannot fit the pixel budget; use a smaller border or split the diagram");
  return high;
}

function rasterSize(opts: ExportOptions, mode: ExportMode, margin: number, width?: number, height?: number): Sizing {
  const explicit = opts.width ?? opts.height;
  const byHeight = explicit !== undefined ? opts.width === undefined : isPositiveFinite(height) && (!isPositiveFinite(width) || height > width);
  const primary = byHeight ? height : width;
  const secondary = byHeight ? width : height;
  const ratio = isPositiveFinite(primary) && isPositiveFinite(secondary) ? secondary / primary : undefined;
  const sideLimit = mode === "preview" ? MAX_REVIEW_SIDE : MAX_FINAL_RASTER_PIXELS;
  const flag = byHeight ? "--height" : "--width";
  if (explicit !== undefined || mode === "preview") {
    return { flag, value: boundedSide(explicit ?? MAX_REVIEW_SIDE, margin, sideLimit, ratio), border: margin };
  }

  const scale = cappedScale(opts.scale ?? 2, margin, width, height);
  if (!isPositiveFinite(primary)) return { flag: "-s", value: scale, border: margin };
  // With an explicit axis the border is in output pixels, on all sides. Size
  // the diagram and border together so scale applies evenly to both.
  const border = Math.floor(margin * scale);
  const side = Math.max(1, Math.round(primary * scale)) + 2 * border;
  return { flag, value: boundedSide(side, border, sideLimit, ratio), border };
}

/** Build export arguments without touching either the input or destination. */
export function planExport(
  opts: ExportOptions,
  plat: string = platform(),
  isRoot = false,
  contentWidth?: number,
  contentHeight?: number,
): ExportPlan {
  const animated = opts.animated ?? false;
  const format = opts.format ?? (animated ? "svg" : "png");
  const mode = opts.mode ?? "final";
  if (animated && format !== "svg") throw new Error("animated export requires format='svg'");
  if (animated && mode !== "final") throw new Error("animated export requires mode='final'; use a PNG preview for review");
  if (format === "jpg" && opts.embed === true) throw new Error("JPEG (JPG) cannot embed an editable diagram");
  const embed = mode === "final" && (opts.embed ?? format !== "jpg");
  const output = opts.output ?? deriveOutput(opts.input, format, embed, mode);
  const ext = extname(output).toLowerCase();
  if (opts.output !== undefined && ext && ext !== `.${format}` && !(format === "jpg" && ext === ".jpeg")) {
    throw new Error(`output suffix ${ext} does not match export format ${format}`);
  }

  requirePositiveInteger("pageIndex", opts.pageIndex);
  requirePositiveInteger("width", opts.width);
  requirePositiveInteger("height", opts.height);
  if (opts.scale !== undefined && !isPositiveFinite(opts.scale)) throw new Error("scale must be finite and positive");
  const margin = opts.border ?? DEFAULT_FIT_MARGIN;
  if (!Number.isFinite(margin) || margin < 0) throw new Error("border must be finite and nonnegative");
  assertRendererUser(plat, isRoot);

  const args: string[] = ["-x", "-f", format];
  if (embed) args.push("-e");
  let border = margin;
  if (format === "png" || format === "jpg") {
    const size = rasterSize(opts, mode, margin, contentWidth, contentHeight);
    args.push(size.flag, String(size.value));
    border = size.border;
  } else if (format === "svg") {
    if (opts.width !== undefined) args.push("--width", String(opts.width));
    else if (opts.height !== undefined) args.push("--height", String(opts.height));
    border = 0;
  }
  // PDF retains authored print-page sizing; width/height would switch to a content crop.
  args.push("-b", String(border));
  if (opts.transparent && format === "png") args.push("-t");
  if (opts.pageIndex !== undefined) args.push("--page-index", String(opts.pageIndex));
  args.push("-o", output);
  return {
    format, mode, embed, animated, output, args, input: opts.input,
    linuxExtra: plat === "linux" ? ["--disable-gpu"] : [],
    svgMargin: format === "svg" ? margin : 0,
  };
}
