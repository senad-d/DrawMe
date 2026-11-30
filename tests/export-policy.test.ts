import { sep } from "node:path";
import { describe, expect, it } from "vitest";
import { cappedScale, deriveOutput, MAX_FINAL_RASTER_PIXELS, planExport, type ExportOptions } from "../src/export-plan";

const input = "sample.drawio";

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
}

/** draw.io scales the content on the requested axis, adds its border, then resizes to the request. */
function plannedRaster(opts: Omit<ExportOptions, "input">, width: number, height: number) {
  const { args } = planExport({ input, ...opts }, "darwin", false, width, height);
  const byWidth = flag(args, "--width");
  const byHeight = flag(args, "--height");
  expect([byWidth, byHeight].filter(Boolean)).toHaveLength(1);
  expect(args).not.toContain("-s");
  const requested = Number(byWidth ?? byHeight);
  const padding = 2 * Number(flag(args, "-b"));
  const ratio = byWidth ? height / width : width / height;
  const other = Math.ceil(requested * (requested * ratio + padding) / (requested + padding));
  return byWidth ? { width: requested, height: other } : { width: other, height: requested };
}

describe("export policy", () => {
  it("retains derived names and preserves filesystem traversal in the parent directory", () => {
    const reached = ["linked directory", "..", "sample.drawio"].join(sep);
    expect(deriveOutput(reached, "png", true)).toBe(["linked directory", "..", "sample.drawio.png"].join(sep));
    expect(deriveOutput(input, "png", false, "preview")).toBe("sample.preview.png");
    expect(deriveOutput(input, "svg", true)).toBe("sample.svg");
  });

  it("requires matching explicit suffixes in either mode, allowing aliases and extensionless names", () => {
    expect(() => planExport({ input, output: "diagram.jpg" })).toThrow(/suffix|extension/i);
    expect(() => planExport({ input, output: "diagram.svg", mode: "preview" })).toThrow(/suffix|extension/i);
    expect(planExport({ input, output: "diagram.JPEG", format: "jpg" }).output).toBe("diagram.JPEG");
    expect(planExport({ input, output: "diagram" }).output).toBe("diagram");
  });

  it("refuses editable JPEG but leaves ordinary JPEG unembedded in the plan and argv", () => {
    expect(() => planExport({ input, format: "jpg", embed: true })).toThrow(/JPG|JPEG/i);
    const jpeg = planExport({ input, format: "jpg" });
    expect(jpeg.embed).toBe(false);
    expect(jpeg.args).not.toContain("-e");
  });

  it("never forwards conflicting preview embedding options", () => {
    const preview = planExport({ input, mode: "preview", embed: true });
    expect(preview.embed).toBe(false);
    expect(preview.args).not.toContain("-e");
  });

  it("requires a positive integer page and forwards valid one-based selections unchanged", () => {
    for (const pageIndex of [0, -1, 1.9, Infinity]) {
      expect(() => planExport({ input, pageIndex })).toThrow(/pageIndex.*positive integer/);
    }
    expect(flag(planExport({ input, pageIndex: 2 }).args, "--page-index")).toBe("2");
    expect(planExport({ input }).args).not.toContain("--page-index");
  });

  it("refuses planning a Linux root launch instead of disabling the sandbox", () => {
    expect(() => planExport({ input }, "linux", true)).toThrow(/unprivileged/);
    expect(planExport({ input }, "linux", false).linuxExtra).toEqual(["--disable-gpu"]);
  });

  it("uses SVG width before separately applied padding and leaves PDF at print size", () => {
    const svg = planExport({ input, format: "svg", width: 500, scale: 2, border: 40 }, "darwin", false, 3000, 4000);
    expect(flag(svg.args, "--width")).toBe("500");
    expect(flag(svg.args, "-b")).toBe("0");
    expect(svg.svgMargin).toBe(40);
    expect(svg.args).not.toContain("-s");
    const pdf = planExport({ input, format: "pdf", width: 500, height: 900, scale: 3 }, "darwin", false, 3000, 4000);
    expect(pdf.args).not.toContain("--width");
    expect(pdf.args).not.toContain("--height");
    expect(pdf.args).not.toContain("-s");
  });

  it("uses the long axis in default previews, fitting either orientation without distortion", () => {
    const tall = plannedRaster({ mode: "preview" }, 1000, 2500);
    expect(tall.height).toBe(2000);
    expect(tall.width).toBeGreaterThanOrEqual(800);
    expect(tall.width).toBeLessThan(900);
    const wide = plannedRaster({ mode: "preview" }, 2500, 1000);
    expect(wide).toEqual({ width: tall.height, height: tall.width });
  });

  it("constrains an explicit preview short side to fit the long-side budget", () => {
    const { width, height } = plannedRaster({ mode: "preview", width: 1200 }, 1000, 2500);
    expect(width).toBeLessThan(1200);
    expect(height).toBeGreaterThan(1900);
    expect(height).toBeLessThanOrEqual(2000);
  });

  it("keeps small raster scale and caps large default and scale-1 renders by total area", () => {
    const small = plannedRaster({}, 300, 240);
    expect(small.width).toBe(760);
    expect(cappedScale(2, 40, 300, 240)).toBe(2);
    for (const scale of [undefined, 1]) {
      const { width, height } = plannedRaster({ scale }, 4000, 3000);
      expect(width * height).toBeLessThanOrEqual(MAX_FINAL_RASTER_PIXELS);
      expect(width * height).toBeGreaterThan(0.95 * MAX_FINAL_RASTER_PIXELS);
    }
    expect(cappedScale(2, 40, 1e6, 1e6)).toBeGreaterThan(0);
  });

  it("bounds explicit raster sizing by area, including JPEG and the internal height axis", () => {
    const jpg = plannedRaster({ format: "jpg", width: 5000, scale: 2 }, 3000, 2000);
    expect(jpg.width * jpg.height).toBeLessThanOrEqual(MAX_FINAL_RASTER_PIXELS);
    expect(jpg.width * jpg.height).toBeGreaterThan(0.95 * MAX_FINAL_RASTER_PIXELS);
    const png = plannedRaster({ height: 5000 }, 2000, 3000);
    expect(png).toEqual({ width: jpg.height, height: jpg.width });
  });

  it("does not depend on a measured aspect to constrain the selected preview side", () => {
    const unknown = planExport({ input, mode: "preview", width: 5000 }, "darwin");
    expect(flag(unknown.args, "--width")).toBe("2000");
    expect(planExport({ input, width: 900 }, "darwin").args).toContain("900");
  });

  it("rejects unsafe or impossible sizing requests rather than emitting bad flags", () => {
    expect(() => planExport({ input, width: 1.5 })).toThrow(/width/);
    expect(() => planExport({ input, height: Infinity })).toThrow(/height/);
    expect(() => planExport({ input, scale: NaN })).toThrow(/scale/);
    expect(() => planExport({ input, border: -1 })).toThrow(/border/);
    expect(() => planExport({ input, mode: "preview", width: 80, border: 40 })).toThrow(/border/);
  });
});
