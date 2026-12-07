import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cellReduced, cellTrack, cssText, elements, parseXml, reducedCss, storedMotion } from "./motion-artifacts";
import { boardTiles, cellByLabel, geometry, point, styleValue } from "./registered-board";
import { assertImage, boardInputs, digest, journeyPage, register, session, text } from "./registered-fixture";

// Pre-change fixture: the shaft consumes 80% of 800ms, the arrow/label start
// at 70%, then the old dot takes 800ms. These are golden playback milestones,
// not values computed by analyzeStoredMotion or a regenerated diagram.
const legacy = { loop: true, hold: 400, steps: [
  { effect: "drawIn", cells: ["hop1"], duration: 800 },
  { effect: "travel", cells: ["hop1"], duration: 800 },
] };
const input = "legacy.drawio";

async function replayLegacy(stored: unknown, { storyboard = false, ...overrides }: { storyboard?: boolean; loop?: boolean; hold?: number } = {}) {
  const file = join(session, input), source = Buffer.from(journeyPage(stored));
  await writeFile(file, source);
  const pi = await register();
  const result = await pi.call("drawio_animate", { input, storyboard, ...overrides });
  expect(text(result)).toMatch(/^Animated /);
  const svg = parseXml(await readFile(join(session, "legacy.animated.svg"), "utf8"));
  return { file, source, result, svg, pi };
}

function checkLegacyPlayback(svg: ReturnType<typeof parseXml>, durationMs: number, loop: boolean) {
  const css = cssText(svg);
  const shaft = cellTrack(css, "hop1", "stroke-dashoffset", " [data-drawme-line]");
  const decor = cellTrack(css, "hop1", "opacity", " [data-drawme-decor]");
  expect(shaft).toMatchObject({ ms: durationMs, infinite: loop });
  expect(decor).toMatchObject({ ms: durationMs, infinite: loop });
  expect(shaft.points).toEqual([
    { ms: 0, value: "1", ease: "cubic-bezier(0.65, 0, 0.35, 1)" },
    { ms: 640, value: "0", ease: undefined }, { ms: durationMs, value: "0", ease: undefined },
  ]);
  expect(decor.points).toEqual([
    { ms: 0, value: "0", ease: undefined }, { ms: 560, value: "0", ease: "cubic-bezier(0.22, 1, 0.36, 1)" },
    { ms: 800, value: "1", ease: undefined }, { ms: durationMs, value: "1", ease: undefined },
  ]);
  expect(cellReduced(css, "hop1", "stroke-dashoffset", " [data-drawme-line]")).toBe("0 !important");
  expect(cellReduced(css, "hop1", "opacity", " [data-drawme-decor]")).toBe("1 !important");
  expect(reducedCss(css)).toMatch(/\[data-drawme-dot\]\s*\{\s*display:\s*none\s*!important/);

  const circles = elements(svg, "circle"), motion = elements(svg, "animateMotion");
  expect(circles).toHaveLength(1);
  expect(circles[0].getAttribute("r")).toBe("5");
  expect(circles[0].getAttribute("stroke")).toBe("#ffffff");
  expect(circles[0].getAttribute("stroke-width")).toBe("1.5");
  expect(motion).toHaveLength(1);
  expect(motion[0].getAttribute("path")).toBe("M 100 120 L 240 120");
  expect(motion[0].getAttribute("calcMode")).toBe("linear");
  expect(motion[0].getAttribute("fill")).toBe("freeze");
  expect(motion[0].getAttribute("repeatCount")).toBe(loop ? "indefinite" : "1");
  expect(motion[0].getAttribute("dur")).toBe(`${durationMs}ms`);
  expect(motion[0].getAttribute("keyPoints")).toBe("0;0;1;1");
  const times = motion[0].getAttribute("keyTimes")!.split(";").map(Number);
  expect(times).toHaveLength(4);
  for (const [i, expectedMs] of [0, 800, 1600, durationMs].entries()) {
    expect(Math.abs(times[i] * durationMs - expectedMs)).toBeLessThan(0.11);
  }
  const alpha = elements(circles[0], "animate")[0];
  expect(alpha.getAttribute("attributeName")).toBe("opacity");
  expect(alpha.getAttribute("values")).toBe("0;0;1;1;0;0");
}

function checkLegacyBoard(source: string) {
  const tiles = boardTiles(source);
  const drawing = tiles.find((tile) => tile.ms === 400);
  const travelling = tiles.find((tile) => tile.ms === 1000);
  if (!drawing || !travelling) throw new Error(`Missing the legacy 400ms/1000ms milestones: ${tiles.map(({ caption }) => caption).join(" | ")}`);
  const from = cellByLabel(drawing.cells, "Browser");
  const start = point(geometry(from)).x + 60;
  const shaftLength = 140;
  const edge = drawing.cells.find((cell) => cell.getAttribute("edge") === "1" && styleValue(cell, "opacity") !== "0" && (
    cell.getAttribute("source") === from.getAttribute("id") ||
    elements(cell, "mxPoint").some((p) => p.getAttribute("as") === "sourcePoint" && Math.abs(point(p).x - start) < 0.01)
  ));
  expect(edge, "400ms tile has a visible shaft on the first route").toBeDefined();
  const tip = elements(edge!, "mxPoint").find((p) => p.getAttribute("as") === "targetPoint");
  expect(tip, "400ms shaft ends at a clipped point, not at the target cell").toBeDefined();
  const length = point(tip!).x - start;
  expect(length).toBeGreaterThan(0);
  expect(length).toBeLessThan(shaftLength);

  const origin = point(geometry(cellByLabel(travelling.cells, "Browser")));
  const marker = travelling.cells.find((cell) => cell.getAttribute("vertex") === "1" && /(?:^|;)(?:shape=)?ellipse(?:;|$)/.test(cell.getAttribute("style") ?? ""));
  expect(marker, "1.0s tile renders an in-flight dot, not just an accented connector").toBeDefined();
  const markerGeometry = geometry(marker!), center = point(markerGeometry);
  expect(center.x + Number(markerGeometry.getAttribute("width")) / 2 - origin.x).toBeCloseTo(95, 1); // 60 + 0.25 × 140
  expect(center.y + Number(markerGeometry.getAttribute("height")) / 2 - origin.y).toBeCloseTo(20, 1);
  return tiles.map(({ ms }) => ms);
}

describe("registered legacy motion replay", () => {
  it("keeps no-edit playback and bytes while reviewing a partial 400ms shaft and a quarter-route dot at 1.0s", async () => {
    const { file, source, result, svg } = await replayLegacy(legacy, { storyboard: true });
    expect(await readFile(file)).toEqual(source);
    checkLegacyPlayback(svg, 2000, true);
    const board = join(session, "legacy.storyboard.png");
    const bytes = await readFile(board);
    assertImage(result, bytes);
    expect(result.details).toMatchObject({ saved: false, sequenceMs: 1600, durationMs: 2000, storyboard: board, storyboardSha256: digest(bytes) });
    expect(boardInputs).toHaveLength(1);
    const times = checkLegacyBoard(boardInputs[0]);
    expect(times).toEqual([0, 400, 800, 1000, 1200, 1600]);
    expect(result.details).toMatchObject({ storyboardFrames: times.length, storyboardFramesTotal: times.length });
  });

  it.each([ [1, false], [2, false], [1, true], [2, true] ] as const)("ignores metadata version %s on a legacy object (wrapped: %s)", async (version, wrapped) => {
    const taggedObject = { ...legacy, version, loopFade: 200 };
    const stored = wrapped ? { version, steps: [{ effect: "not-an-effect" }], motion: taggedObject } : taggedObject;
    const { file, source, result, svg, pi } = await replayLegacy(stored);
    expect(result.details).toMatchObject({ saved: false, steps: 2, sequenceMs: 1600, durationMs: 2000, version: "32.4.1" });
    checkLegacyPlayback(svg, 2000, true);
    expect((await pi.call("drawio_validate", { input })).details).toMatchObject({ complete: true, errors: [] });
    expect(await readFile(file)).toEqual(source);
    expect(boardInputs).toHaveLength(0);
  });

  it("replays a tagged tuple with enhanced travel defaults instead of the legacy white 5px dot", async () => {
    const { file, source, result, svg, pi } = await replayLegacy(["drawmeMotion/2", legacy]);
    expect(result.details).toMatchObject({ saved: false, steps: 2, sequenceMs: 1600, durationMs: 2000, travellingDots: 1 });
    const dots = elements(svg, "circle").filter((cell) => elements(cell, "animateMotion").length > 0);
    expect(dots).toHaveLength(1);
    expect(Number(dots[0].getAttribute("r"))).toBe(4);
    expect(dots[0].getAttribute("stroke")?.toLowerCase()).toBe("#0b1220");
    expect(elements(dots[0], "animateMotion")[0].getAttribute("calcMode")).toBe("spline");
    expect((await pi.call("drawio_validate", { input })).details).toMatchObject({ complete: true, errors: [] });
    expect(await readFile(file)).toEqual(source);
  });

  it("keeps the original playback generation when only loop and hold are edited", async () => {
    const { file, result, svg, pi } = await replayLegacy(legacy, { loop: false, hold: 2500 });
    expect(result.details).toMatchObject({ saved: true, loop: false, sequenceMs: 1600, durationMs: 1600 });
    checkLegacyPlayback(svg, 1600, false);
    const after = await readFile(file);
    expect(Array.isArray(storedMotion(parseXml(after.toString("utf8"))))).toBe(false);
    expect((await pi.call("drawio_animate", { input, storyboard: false })).details).toMatchObject({ saved: false, loop: false, durationMs: 1600 });
    expect(await readFile(file)).toEqual(after);
  });
});
