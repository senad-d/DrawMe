import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { describe, expect, it, vi } from "vitest";
import { type DomEl } from "../src/dom";
import { analyzeStoredMotion, compileMotion, easedFraction, motionCells, storeMotion } from "../src/motion";
import { generateMotionSteps } from "../src/motion-auto";
import { type MotionSpec, type MotionVersion, type PacingWarning, encodeMotionSpec } from "../src/motion-contract";
import { pacingWarnings } from "../src/motion-pacing";
import { pageRoles } from "../src/page-roles";
import { buildStoryboard, reviewFrames } from "../src/storyboard";

const parse = (xml: string) => new DOMParser().parseFromString(xml, "text/xml");
const model = (cells: string[]) => parse(`<mxGraphModel pageWidth="480" pageHeight="320" background="#f1f5f9"><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join("")}</root></mxGraphModel>`).documentElement as unknown as DomEl;
const xml = (node: DomEl) => new XMLSerializer().serializeToString(node as never);

function vertex(id: string, [x, y, w = 60, h = 40]: [number, number, number?, number?], style = "", parent = "1"): string {
  return `<mxCell id="${id}" vertex="1" parent="${parent}" value="${id}" style="${style}"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`;
}

const PINS = "exitX=1;exitY=0.5;entryX=0;entryY=0.5;";
const WAYPOINT = '<Array as="points"><mxPoint x="166" y="130"/></Array>';
function edge(id: string, [source, target]: [string, string], style = PINS, options: { parent?: string; points?: string } = {}): string {
  return `<mxCell id="${id}" edge="1" parent="${options.parent ?? "1"}" source="${source}" target="${target}" value="${id}" style="${style}"><mxGeometry relative="1" as="geometry">${options.points ?? ""}</mxGeometry></mxCell>`;
}

function compile(page: DomEl, spec: MotionSpec, version: MotionVersion = 2) {
  const result = compileMotion(spec, motionCells(page), undefined, version);
  expect(result.errors).toEqual([]);
  return result.compiled!;
}

function boardCells(board: string, tile: number) {
  const prefix = `f${tile}-`;
  return new Map(Array.from(parse(board).getElementsByTagName("mxCell")).flatMap((cell) => {
    const id = cell.getAttribute("id");
    return id?.startsWith(prefix) ? [[id.slice(prefix.length), cell] as const] : [];
  }));
}

function synthetic(cells: ReturnType<typeof boardCells>, kind: string) {
  return [...cells].filter(([id]) => id.startsWith(`${kind}-`)).map(([, cell]) => cell);
}

function centerX(cells: ReturnType<typeof boardCells>, kind: string): number[] {
  const origin = Number(cells.get("frame")!.getElementsByTagName("mxGeometry")[0].getAttribute("x"));
  return synthetic(cells, kind).map((cell) => {
    const g = cell.getElementsByTagName("mxGeometry")[0];
    return Number(g.getAttribute("x")) + Number(g.getAttribute("width")) / 2 - origin;
  });
}

const STRAIGHT = model([vertex("a", [20, 70]), vertex("b", [280, 70]), edge("e", ["a", "b"])]);
const warningsOf = (page: DomEl, spec: MotionSpec, version?: MotionVersion) => pacingWarnings(pageRoles(page), compile(page, spec, version).timeline);
const warningValues = (warnings: PacingWarning[]) => warnings.map(({ code, step, actualMs }) => [code, step, actualMs]);

describe("actual-time storyboard review", () => {
  it("counts 69 distinct stagger and overlap timestamps but materializes only 12 states", () => {
    const ids = Array.from({ length: 32 }, (_, i) => `peer-${i}`);
    const page = model(ids.map((id, i) => vertex(id, [i * 80, 10])));
    const inserts = vi.spyOn(Map.prototype, "set");
    try {
      for (const version of [1, 2] as const) {
        inserts.mockClear();
        const motion = compile(page, { steps: [{ effect: "popIn", cells: ids, duration: 400, stagger: 100 }] }, version);
        const materialized = () => inserts.mock.calls.filter(([id, value]) => id === ids[0] && typeof value === "number").length;
        expect(materialized()).toBe(0);
        Object.defineProperty(motion, "frames", { get() { throw new Error("legacy batch states must not be read"); } });
        const { frames, total } = reviewFrames(page, motion);
        expect(total).toBe(69);
        expect(frames).toHaveLength(12);
        expect(materialized()).toBe(12);
        expect(frames[0].time).toBe(0);
        expect(frames.at(-1)?.time).toBe(3500);
        expect(frames.some(({ time, kinds }) => time === 150 && kinds?.includes("overlap"))).toBe(true);
        expect(frames.map(({ time }) => time)).toEqual(frames.map(({ time }) => time).sort((a, b) => a - b));
      }
    } finally {
      inserts.mockRestore();
    }
  });

  it("samples a stored legacy shaft at 400ms and renders the protected linear quarter at 1.0s without changing playback or source", () => {
    const page = model([vertex("a", [20, 70]), vertex("b", [280, 70]), edge("e", ["a", "b"], "")]);
    storeMotion(page, JSON.stringify({ version: 2, motion: { version: 2, loop: false, steps: [
      { effect: "drawIn", cells: ["e"], duration: 800 }, { effect: "travel", cells: ["e"], duration: 800 },
    ] } }));
    const source = xml(page);
    const motion = analyzeStoredMotion(page)!.compiled!;
    const { frames, total } = reviewFrames(page, motion);
    expect(total).toBe(6);
    const mid = frames.findIndex(({ time }) => time === 400);
    const quarter = frames.findIndex(({ time }) => time === 1000);
    expect(frames[mid].drawProgress?.get("e")).toBeCloseTo(easedFraction("easeInOut", 400 / 640), 10);
    expect(frames[quarter].markers).toMatchObject([{ edgeId: "e", bridge: false, fraction: 0.25 }]);
    const board = buildStoryboard(page, frames);
    const draw = boardCells(board, mid + 1);
    expect(synthetic(draw, "shaft")).toHaveLength(1);
    expect(draw.get("e")?.getAttribute("style")).toContain("strokeColor=none");
    expect(draw.get("e")?.getAttribute("style")).toContain("textOpacity=0");
    expect(synthetic(draw, "arrow")).toHaveLength(0);
    const travel = boardCells(board, quarter + 1);
    expect(travel.get("caption")!.getAttribute("value")).toMatch(/1\.0s · Step 2 travel · in flight/);
    expect(centerX(travel, "dot")).toEqual([130]);
    const replay = analyzeStoredMotion(page)!.compiled!;
    expect(replay.css).toBe(motion.css);
    expect(replay.dots).toEqual(motion.dots);
    expect(xml(page)).toBe(source);
  });

  it("protects a representable draw and legacy quarter-travel sample when the board is capped", () => {
    const peers = Array.from({ length: 20 }, (_, i) => `peer-${i}`);
    const page = model([
      vertex("a", [20, 70]), vertex("b", [280, 70]), edge("curve", ["a", "b"], `${PINS}curved=1;`), edge("line", ["a", "b"]),
      ...peers.map((id, i) => vertex(id, [i * 80, 175])),
    ]);
    const { frames, total } = reviewFrames(page, compile(page, { steps: [
      { effect: "drawIn", cells: ["curve"], duration: 800 },
      { effect: "drawIn", cells: ["line"], duration: 800 },
      { effect: "travel", cells: ["line"], duration: 800 },
      { effect: "popIn", cells: peers, duration: 400, stagger: 100 },
    ] }, 1));
    expect(total).toBeGreaterThan(12);
    expect(frames).toHaveLength(12);
    expect(frames.find(({ time }) => time === 1200)?.kinds).toContain("draw");
    expect(frames.find(({ time }) => time === 1800)?.markers).toMatchObject([{ edgeId: "line", fraction: 0.25 }]);
  });

  it("uses legacy decor timing after the legacy shaft reaches full length", () => {
    const { frames } = reviewFrames(STRAIGHT, compile(STRAIGHT, { loop: false, steps: [
      { effect: "drawIn", cells: ["e"], duration: 800 },
      { effect: "highlight", cells: ["a"], parallel: true, duration: 1400 },
    ] }, 1));
    const i = frames.findIndex(({ time }) => time === 700);
    expect(frames[i].drawProgress?.get("e")).toBe(1);
    const cells = boardCells(buildStoryboard(STRAIGHT, frames), i + 1);
    const alpha = Math.round(100 * easedFraction("easeOut", (700 - 560) / 240));
    expect(cells.get("e")?.getAttribute("style")).toContain(`textOpacity=${alpha};`);
    expect(synthetic(cells, "arrow")[0].getAttribute("style")).toContain(`opacity=${alpha};`);
  });

  it("clips the reconstructed orthogonal route in its nested coordinate space and shows the overlapping entrance", () => {
    const page = model([
      vertex("g", [90, 50, 350, 240], "group"), vertex("a", [20, 30], "", "g"), vertex("b", [236, 30], "", "g"),
      edge("e", ["a", "b"], "edgeStyle=orthogonalEdgeStyle;exitX=0.5;exitY=1;entryX=0;entryY=0.5;dashed=1;flowAnimation=1;", { parent: "g", points: WAYPOINT }),
      '<mxCell id="edge-label" vertex="1" parent="e" value="Label" style="edgeLabel;"><mxGeometry x="0.92" relative="1" as="geometry"/></mxCell>',
    ]);
    const motion = compile(page, { loop: false, steps: [
      { effect: "drawIn", cells: ["e"], duration: 800, ease: "linear" },
      { effect: "popIn", cells: ["b"], duration: 500, delay: -240 },
      { effect: "travel", cells: ["e"], duration: 800, ease: "linear" },
    ] });
    const { frames } = reviewFrames(page, motion);
    const at = (time: number) => frames.findIndex((f) => f.time === time);
    const board = buildStoryboard(page, frames);
    const overlap = at(680);
    expect(frames[overlap].label).toMatch(/Steps 1 drawIn \+ 2 popIn · overlap · partial shaft/);
    expect(frames[overlap].opacity.get("b")).toBeGreaterThan(0);
    expect(frames[overlap].opacity.get("b")).toBeLessThan(1);
    const draw = boardCells(board, at(400) + 1);
    const shaft = synthetic(draw, "shaft")[0];
    expect(shaft.getAttribute("parent")).toBe(`f${at(400) + 1}-g`);
    const coords = Array.from(shaft.getElementsByTagName("mxPoint"), (point) => [Number(point.getAttribute("x")), Number(point.getAttribute("y"))]);
    expect(coords[0]).toEqual([50, 70]);
    expect(coords[1]).toEqual([153, 130]);
    expect(coords[2]).toEqual([50, 130]);
    expect(shaft.getAttribute("style")).toContain("dashed=1;flowAnimation=0;");
    expect(draw.get("edge-label")?.getAttribute("style")).toContain("textOpacity=0");
    const travel = frames.findIndex(({ markers }) => markers?.[0]?.fraction === 0.5);
    expect(centerX(boardCells(board, travel + 1), "dot")).toEqual([243]);
    const final = boardCells(board, frames.length);
    expect(final.get("e")?.getAttribute("target")).toBe(`f${frames.length}-b`);
    expect(final.get("edge-label")?.getAttribute("style")).toBe("edgeLabel;");
  });

  it("labels curved or unresolved positions as playback-only without putting fake paths on the board", () => {
    const page = model([
      vertex("a", [20, 70]), vertex("b", [280, 130]),
      edge("curve", ["a", "b"], `${PINS}curved=1;`), edge("auto-bend", ["a", "b"], `${PINS}edgeStyle=orthogonalEdgeStyle;`),
    ]);
    const { frames } = reviewFrames(page, compile(page, { loop: false, steps: [
      { effect: "drawIn", cells: ["curve", "auto-bend"], duration: 800 }, { effect: "travel", cells: ["curve", "auto-bend"], duration: 800 },
    ] }));
    const board = buildStoryboard(page, frames);
    const inDraw = boardCells(board, frames.findIndex(({ time }) => time === 400) + 1);
    const inTravel = boardCells(board, frames.findIndex(({ markers }) => markers?.length === 2) + 1);
    for (const tile of [inDraw, inTravel]) expect(tile.get("caption")?.getAttribute("value")).toContain("playback-only route");
    expect(synthetic(inDraw, "shaft")).toHaveLength(0);
    expect(inDraw.get("curve")?.getAttribute("style")).toContain("strokeColor=none");
    expect(inDraw.get("auto-bend")?.getAttribute("style")).toContain("strokeColor=none");
    expect(synthetic(inTravel, "dot")).toHaveLength(0);
    expect(boardCells(board, frames.length).get("curve")?.getAttribute("style")).not.toContain("strokeColor=none");
  });

  it("does not estimate a nonrectangular terminal projection but permits an explicitly unprojected pin", () => {
    const page = model([
      vertex("a", [20, 70]), vertex("b", [280, 70], "shape=ellipse;perimeter=ellipsePerimeter;"),
      edge("projected", ["a", "b"], "exitX=1;exitY=0.5;entryX=0;entryY=0;"),
      edge("fixed", ["a", "b"], "exitX=1;exitY=0.5;entryX=0;entryY=0;entryPerimeter=0;"),
    ]);
    const { frames } = reviewFrames(page, compile(page, { steps: [
      { effect: "drawIn", cells: ["projected", "fixed"], duration: 800, ease: "linear" },
    ] }));
    const tile = boardCells(buildStoryboard(page, frames), frames.findIndex(({ time }) => time === 400) + 1);
    expect(tile.get("caption")?.getAttribute("value")).toContain("playback-only route");
    expect(synthetic(tile, "shaft")).toHaveLength(1);
    expect(tile.get("projected")?.getAttribute("style")).toContain("strokeColor=none");
  });

  it("bridges a chain across the shared vertex's actual ports and reverses the next authored leg", () => {
    const page = model([
      vertex("a", [20, 70]), vertex("b", [140, 70]), vertex("c", [260, 70]), edge("in", ["a", "b"]),
      edge("out", ["c", "b"], "exitX=0;exitY=0.5;entryX=1;entryY=0.5;startArrow=classic;endArrow=none;"),
    ]);
    const { frames } = reviewFrames(page, compile(page, { loop: false, steps: [
      { effect: "travel", cells: ["in", "out"], route: "chain", duration: 1000, ease: "linear" },
    ] }));
    const board = buildStoryboard(page, frames);
    const bridge = frames.findIndex(({ markers }) => markers?.some((marker) => marker.bridge));
    expect(frames[bridge].label).toContain("junction");
    expect(centerX(boardCells(board, bridge + 1), "dot")).toEqual([170]);
    const next = frames.findIndex(({ markers }) => markers?.some(({ edgeId, fraction }) => edgeId === "out" && fraction === 0.5));
    expect(centerX(boardCells(board, next + 1), "dot")).toEqual([230]);
  });

  it("places separate eased train dots and keeps the final tile free of transient marks", () => {
    const { frames } = reviewFrames(STRAIGHT, compile(STRAIGHT, { hold: 1600, loopFade: 320, steps: [
      { effect: "travel", cells: ["e"], dots: 3, duration: 1000, ease: "easeIn" },
      { effect: "wait", duration: 8000 },
    ] }));
    const at = frames.findIndex(({ time }) => time === 500);
    const markers = frames[at].markers!;
    expect(markers).toHaveLength(3);
    expect(markers[0].fraction).toBeCloseTo(easedFraction("easeIn", 500 / (880 * 0.7)), 10);
    const board = buildStoryboard(STRAIGHT, frames);
    const dots = centerX(boardCells(board, at + 1), "dot");
    expect(dots[0]).toBeGreaterThan(dots[1]);
    expect(dots[1]).toBeGreaterThan(dots[2]);
    expect(frames.at(-1)?.time).toBe(1000);
    expect(synthetic(boardCells(board, frames.length), "dot")).toHaveLength(0);
  });

  it("keeps a root-space enhanced dot bright on a dim connector while a legacy dot inherits the dim", () => {
    const spec = { loop: false, steps: [
      { effect: "dim", cells: ["e"], value: 0.001, duration: 800 },
      { effect: "travel", cells: ["e"], duration: 800 },
    ] } satisfies MotionSpec;
    for (const [version, time, opacity] of [[2, 1152, "100"], [1, 1000, "0.1"]] as const) {
      const { frames } = reviewFrames(STRAIGHT, compile(STRAIGHT, spec, version));
      const tile = boardCells(buildStoryboard(STRAIGHT, frames), frames.findIndex((frame) => frame.time === time) + 1);
      expect(tile.get("caption")?.getAttribute("value")).toContain("in flight");
      expect(synthetic(tile, "dot")[0]?.getAttribute("style")).toContain(`opacity=${opacity};`);
    }
  });

  it("makes an enhanced dot in a transforming edge's group inherit edge and ancestor opacity", () => {
    const page = model([
      vertex("g", [40, 30, 390, 240], "group", "1"),
      vertex("a", [20, 70], "", "g"), vertex("b", [280, 70], "", "g"), edge("e", ["a", "b"], PINS, { parent: "g" }),
    ]);
    const { frames } = reviewFrames(page, compile(page, { loop: false, steps: [
      { effect: "popIn", cells: ["g"], duration: 500 },
      { effect: "dim", cells: ["g"], value: 0.5, duration: 500 },
      { effect: "dim", cells: ["e"], value: 0.25, duration: 500, parallel: true },
      { effect: "travel", cells: ["e"], duration: 800 },
    ] }));
    const tile = boardCells(buildStoryboard(page, frames), frames.findIndex((frame) => frame.time === 1352) + 1);
    expect(synthetic(tile, "dot")[0]?.getAttribute("style")).toContain("opacity=12.5;");
  });

  it("does not inherit authored paint alpha on an edge-local enhanced dot", () => {
    const page = model([
      vertex("g", [40, 30, 390, 240], "group;opacity=50;"),
      vertex("a", [20, 70], "", "g"), vertex("b", [280, 70], "", "g"),
      edge("e", ["a", "b"], `${PINS}opacity=25;`, { parent: "g" }),
    ]);
    const entrance = { effect: "popIn", cells: ["g"], duration: 500 } satisfies MotionSpec["steps"][number];
    const travel = { effect: "travel", cells: ["e"], duration: 800, ease: "linear" } satisfies MotionSpec["steps"][number];
    const boardAt = (steps: MotionSpec["steps"], time: number) => {
      const { frames } = reviewFrames(page, compile(page, { loop: false, steps }));
      return boardCells(buildStoryboard(page, frames), frames.findIndex((frame) => frame.time === time) + 1);
    };
    const settled = boardAt([entrance, travel], 852);
    expect(settled.get("caption")?.getAttribute("value")).toContain("0.852s · Step 2 travel · in flight");
    expect(synthetic(settled, "dot")[0]?.getAttribute("style")).toContain("opacity=100;");
    // A brighter later dim sets the SVG paint base for the entire timeline.
    const rebased = boardAt([entrance, travel, { effect: "dim", cells: ["e"], duration: 500, value: 0.5 }], 852);
    expect(synthetic(rebased, "dot")[0]?.getAttribute("style")).toContain("opacity=50;");
  });

  it("shows focus during later steps and leaves the released, erased final state before loop reset", () => {
    const { frames } = reviewFrames(STRAIGHT, compile(STRAIGHT, { steps: [
      { effect: "highlight", cells: ["e"], sustain: true, color: "#15803d", duration: 400 },
      { effect: "dim", cells: ["a"], duration: 500 },
      { effect: "release", cells: ["e"], duration: 400, ease: "linear" },
      { effect: "erase", cells: ["e"], duration: 800 },
    ] }));
    const board = buildStoryboard(STRAIGHT, frames);
    const holding = frames.findIndex(({ time }) => time === 650);
    const releasing = frames.findIndex(({ time }) => time === 1100);
    expect(boardCells(board, holding + 1).get("e")?.getAttribute("style")).toContain("strokeColor=#15803d;strokeWidth=3;");
    expect(boardCells(board, releasing + 1).get("e")?.getAttribute("style")).toContain("strokeWidth=2;");
    const final = frames.at(-1)!;
    expect(final.time).toBe(2100);
    expect(final.accent.has("e")).toBe(false);
    expect(final.drawProgress?.get("e")).toBe(0);
    expect(boardCells(board, frames.length).get("e")?.getAttribute("style")).toContain("strokeColor=none;");
  });
});

describe("pacing advice", () => {
  it("includes the hold in the strict loop limit and checks hold separately, only when looping", () => {
    const spec = { hold: 1500, steps: [{ effect: "highlight", cells: ["a"], duration: 13500 }] } satisfies MotionSpec;
    expect(warningsOf(STRAIGHT, spec)).toEqual([]);
    expect(warningValues(warningsOf(STRAIGHT, { ...spec, hold: 1501 }))).toEqual([["loop-long", null, 15001]]);
    expect(warningsOf(STRAIGHT, { ...spec, hold: 2500 }).map(({ code }) => code)).toEqual(["loop-long"]);
    expect(warningValues(warningsOf(STRAIGHT, { ...spec, hold: 1499 }))).toEqual([["loop-hold", null, 1499]]);
    expect(warningsOf(STRAIGHT, { ...spec, hold: 500, loop: false })).toEqual([]);
  });

  it("uses inclusive entrance/draw/stagger ranges for both generations and reports authored step numbers", () => {
    const page = model([vertex("a", [20, 70]), vertex("b", [280, 70]), vertex("c", [20, 150]), vertex("d", [280, 150]),
      edge("ab", ["a", "b"]), edge("cd", ["c", "d"])]);
    const spec = { loop: false, steps: [
      { effect: "fadeIn", cells: ["a", "b"], duration: 400, stagger: 80 }, { effect: "drawIn", cells: ["ab"], duration: 600 },
      { effect: "popIn", cells: ["c", "d"], duration: 700, stagger: 150 }, { effect: "drawIn", cells: ["cd"], duration: 1000 },
    ] } satisfies MotionSpec;
    for (const version of [1, 2] as const) {
      expect(warningsOf(page, spec, version)).toEqual([]);
      expect(warningValues(warningsOf(page, { ...spec, steps: spec.steps.map((step, i) => ({
        ...step, duration: [399, 599, 701, 1001][i], stagger: i === 0 ? 79 : i === 2 ? 151 : 0,
      })) }, version))).toEqual([
        ["entrance-duration", 1, 399], ["peer-stagger", 1, 79], ["draw-duration", 2, 599],
        ["entrance-duration", 3, 701], ["peer-stagger", 3, 151], ["draw-duration", 4, 1001],
      ]);
    }
  });

  it("uses the contiguous visual gap, not an overlapping wait, and treats an explicit wait as a group delimiter", () => {
    const before = { effect: "drawIn", cells: ["e"], duration: 800 } as const;
    const after = { effect: "travel", cells: ["e"], duration: 800 } as const;
    const diagnose = (distance: number) => warningsOf(STRAIGHT, { loop: false, steps: [{ ...before, cells: ["e"] }, { ...after, cells: ["e"], delay: distance }] });
    for (const gap of [0, 299, 601]) expect(warningValues(diagnose(gap))).toEqual([["group-pause", 1, gap]]);
    for (const gap of [300, 600]) expect(diagnose(gap)).toEqual([]);
    const overlap = warningsOf(STRAIGHT, { loop: false, steps: [
      { effect: "fadeIn", cells: ["a"], duration: 700 }, { effect: "wait", parallel: true, duration: 400 },
      { effect: "dim", cells: ["b"], duration: 500, delay: -200 },
    ] });
    expect(warningValues(overlap)).toEqual([["group-pause", 1, 0]]);
    const samePhase = warningsOf(STRAIGHT, { loop: false, steps: [
      { effect: "fadeIn", cells: ["a"], duration: 500 }, { effect: "wait", duration: 350 }, { effect: "fadeIn", cells: ["b"], duration: 500 },
    ] });
    expect(samePhase).toEqual([]);
  });

  it("measures only the idle interval immediately before a group begins during a stagger cascade", () => {
    const page = model([vertex("a", [20, 70]), vertex("b", [120, 70]), vertex("c", [220, 70]), vertex("focus", [320, 70])]);
    const diagnose = (delay: number) => warningValues(warningsOf(page, { loop: false, steps: [
      { effect: "fadeIn", cells: ["a", "b", "c"], duration: 400, stagger: 1000 },
      { effect: "dim", cells: ["focus"], duration: 100, delay },
    ] }));
    // The second peer ends at 1400ms; the third starts at 2000ms.
    expect(diagnose(-800)).toEqual([["group-pause", 1, 200], ["peer-stagger", 1, 1000]]);
    expect(diagnose(-600)).toEqual([["peer-stagger", 1, 1000]]);
    expect(diagnose(-400)).toEqual([["group-pause", 1, 0], ["peer-stagger", 1, 1000]]);
  });

  it("uses the first authored phase for concurrent parallel work even when another batch starts between its steps", () => {
    const page = model([vertex("a", [20, 70]), vertex("b", [280, 70]), edge("ab", ["a", "b"]), edge("ba", ["b", "a"])]);
    const warnings = warningsOf(page, { loop: false, steps: [
      { effect: "drawIn", cells: ["ab"], duration: 800 },
      { effect: "travel", cells: ["ba"], parallel: true, delay: 550, duration: 500 },
      { effect: "fadeIn", cells: ["b"], duration: 500, delay: -650 },
    ] });
    expect(warnings).toEqual([]);
  });

  it("shares role inference with generation and keeps valid pauses clean on stored replay", () => {
    const page = model([
      vertex("lane", [20, 20, 280, 220]), vertex("a", [40, 60]), vertex("b", [210, 60]),
      vertex("container", [350, 20, 180, 160], "container=1"),
      `<UserObject id="wrapped" label="Wrapped">${vertex("inner", [10, 20], "", "container").replace('id="inner" ', "")}</UserObject>`,
      vertex("note", [560, 20], "shape=note"), edge("ab", ["a", "b"]),
    ]);
    const roles = pageRoles(page);
    expect(roles.get("a")?.containerId).toBe("lane");
    expect(roles.get("wrapped")?.containerId).toBe("container");
    expect(roles.get("note")?.kind).toBe("annotation");
    const steps = generateMotionSteps(page, roles);
    expect(steps.some(({ effect }) => effect === "wait")).toBe(true);
    storeMotion(page, encodeMotionSpec({ steps }, 2));
    const replay = analyzeStoredMotion(page)!.compiled!;
    expect(pacingWarnings(pageRoles(page), replay.timeline)).toEqual([]);
    const disjoint = warningsOf(page, { loop: false, steps: [
      { effect: "popIn", cells: ["a", "b"], duration: 500, stagger: 100 },
      { effect: "popIn", cells: ["wrapped"], duration: 500, delay: 150 },
    ] });
    expect(warningValues(disjoint)).toEqual([["group-pause", 1, 150]]);
  });
});
