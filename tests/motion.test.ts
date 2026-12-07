import { readFile } from "node:fs/promises";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import type { DomEl } from "../src/dom";
import {
  DEFAULT_ACCENT,
  DEFAULT_DARK_ACCENT,
  MOTION_ATTRIBUTE,
  analyzeStoredMotion,
  compileMotion,
  easedFraction,
  injectMotion,
  isDarkBackground,
  motionCells,
  opacityAt,
  parseMotionSpec,
  readStoredMotion,
  selectPage,
  storeMotion,
  themeAccent,
  type MotionSpec,
  type MotionStep,
} from "../src/motion";
import { MOTION_TAG, decodeStoredMotion, encodeMotionSpec, type EdgeParts, type MotionLayer, type MotionVersion } from "../src/motion-contract";
import { applyReveal } from "../src/motion-reveal";
import { applyTravel } from "../src/motion-travel";
import { buildStoryboard, sampleFrames, MAX_STORYBOARD_FRAMES } from "../src/storyboard";
import { validateXml } from "../src/validate";
import { walkElements } from "../src/svg-helpers";

const PAGE = `<mxfile><diagram name="Flow"><mxGraphModel pageWidth="400" pageHeight="200"><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="a" value="A" vertex="1" parent="1"><mxGeometry x="40" y="40" width="80" height="40" as="geometry"/></mxCell>
  <mxCell id="b" value="B" vertex="1" parent="1"><mxGeometry x="240" y="40" width="80" height="40" as="geometry"/></mxCell>
  <mxCell id="e" value="calls" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="180" y="60"/></Array></mxGeometry></mxCell>
  <mxCell id="d" style="dashed=1;" edge="1" parent="1" source="b" target="a"><mxGeometry relative="1" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>`;

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><defs/>
  <g data-cell-id="0"><g data-cell-id="1">
    <g data-cell-id="a"><g><rect x="40" y="40" width="80" height="40"/></g></g>
    <g data-cell-id="b"><g><rect x="240" y="40" width="80" height="40"/></g></g>
    <g data-cell-id="e"><g><path d="M 120 60 L 232 60" fill="none" stroke="#000"/><path d="M 240 60 L 232 64 L 232 56 Z" fill="#000"/></g><g><text>calls</text></g></g>
    <g data-cell-id="d"><g><path d="M 240 70 L 120 70" fill="none" stroke-dasharray="3 3" style="animation: flow 500ms linear infinite;"/></g></g>
  </g></g>
</svg>`;

function model(xml = PAGE): DomEl {
  const root = new DOMParser().parseFromString(xml, "text/xml").documentElement as unknown as DomEl;
  return selectPage(root).model;
}

function compile(spec: MotionSpec, version: MotionVersion = 1) {
  return compileMotion(spec, motionCells(model()), DEFAULT_ACCENT, version);
}

describe("motion spec parsing", () => {
  it("accepts a typed spec and rejects malformed fields", () => {
    const errors: string[] = [];
    const spec = parseMotionSpec(
      {
        loop: "yes",
        hold: -1,
        steps: [
          { effect: "spin", cells: ["a"] },
          { effect: "popIn", cells: "a" },
          { effect: "highlight", cells: ["a"], color: "red;}" },
          { effect: "slideIn", cells: ["a"], direction: "diagonal" },
        ],
      },
      errors,
    );
    expect(spec?.steps).toHaveLength(3);
    expect(errors).toContain("motion loop must be a boolean");
    expect(errors).toContain("motion hold must be between 0 and 60000 ms");
    expect(errors.some((error) => error.includes("unknown effect 'spin'"))).toBe(true);
    expect(errors).toContain("motion step 2 cells must be an array of cell ids");
    expect(errors).toContain("motion step 3 color must be a hex color such as #2563eb");
    expect(errors).toContain("motion step 4 direction must be one of up, down, left, right");
  });

  it("requires a non-empty steps array", () => {
    const errors: string[] = [];
    expect(parseMotionSpec({ steps: [] }, errors)).toBeNull();
    expect(errors).toEqual(["motion spec must contain a non-empty steps array"]);
  });
});

describe("motion compilation", () => {
  it("validates targets against the page and the timeline state", () => {
    const result = compile({
      steps: [
        { effect: "drawIn", cells: ["a", "d", "missing"] },
        { effect: "highlight", cells: ["b"] },
        { effect: "travel", cells: ["e"] },
        { effect: "wait" },
        { effect: "popIn", cells: ["b"], parallel: true, duration: 0 },
      ],
    });
    expect(result.compiled).toBeNull();
    expect(result.errors).toContain("motion step 1 (drawIn) needs a connector, but 'a' is a shape");
    expect(result.errors).toContain("motion step 1 (drawIn) cannot draw dashed connector 'd'; use fadeIn or make it solid");
    expect(result.errors).toContain("motion step 1 (drawIn) references missing cell 'missing'");
    expect(result.errors).toContain("motion step 4 (wait) needs a duration in ms");
    expect(result.errors).toContain("motion step 5 (popIn) duration must be between 1 and 60000 ms");
  });

  it("rejects entrances on visible cells and emphasis on hidden ones", () => {
    const result = compile({
      steps: [
        { effect: "highlight", cells: ["a"] },
        { effect: "popIn", cells: ["a"] },
        { effect: "popIn", cells: ["b"] },
        { effect: "fadeIn", cells: ["e"] },
        { effect: "fadeOut", cells: ["e"] },
        { effect: "travel", cells: ["e"] },
      ],
    });
    expect(result.errors).toContain(
      "motion step 2 (popIn) targets 'a', which is already visible; fade it out first or use highlight",
    );
    expect(result.errors).toContain("motion step 6 (travel) targets 'e', which is hidden at that point; reveal it first");
  });

  it("rejects the same cell twice in one parallel group", () => {
    const result = compile({
      steps: [
        { effect: "popIn", cells: ["a"] },
        { effect: "highlight", cells: ["a"], parallel: true },
      ],
    });
    expect(result.errors).toContain("motion step 2 (highlight) targets 'a' again in the same parallel group");
  });

  it("builds a staggered, looping timeline with frames per sequential batch", () => {
    const result = compile({
      hold: 1000,
      steps: [
        { effect: "popIn", cells: ["a", "b"], stagger: 100, duration: 500 },
        { effect: "drawIn", cells: ["e"], duration: 800 },
        { effect: "wait", duration: 200 },
        { effect: "travel", cells: ["e"], duration: 1000 },
        { effect: "highlight", cells: ["b"], parallel: true, duration: 600, color: "#f59e0b" },
        { effect: "dim", cells: ["a"], value: 0.3 },
      ],
    });
    expect(result.errors).toEqual([]);
    const motion = result.compiled!;
    expect(motion.sequenceMs).toBe(600 + 800 + 200 + 1000 + 500);
    expect(motion.durationMs).toBe(motion.sequenceMs + 1000);
    expect(motion.loop).toBe(true);
    expect(motion.drawInEdgeIds).toEqual(["e"]);
    expect(motion.dots).toEqual([{ cellId: "e", start: 1600, duration: 1000, color: "#2563eb" }]);
    expect(motion.frames.map((frame) => frame.label)).toEqual([
      "popIn a, b",
      "drawIn e",
      "travel e · highlight b",
      "dim a",
    ]);
    expect(motion.frames[0].opacity.get("e")).toBe(0);
    expect(motion.frames[1].opacity.get("e")).toBe(1);
    expect(motion.frames[2].accent.get("b")).toBe("#f59e0b");
    expect(motion.frames[3].opacity.get("a")).toBe(0.3);

    expect(motion.css).toContain('g[data-cell-id="a"] { animation: ');
    expect(motion.css).toContain("transform-box: fill-box; transform-origin: center;");
    expect(motion.css).toContain("transform: translate(0px, 0px) scale(0.6)");
    expect(motion.css).toContain("cubic-bezier(0.34, 1.56, 0.64, 1)");
    expect(motion.css).toContain('g[data-cell-id="e"] [data-drawme-line] { animation: ');
    expect(motion.css).toContain("stroke-dasharray: 1 1;");
    expect(motion.css).toContain("drop-shadow(0px 0px 12px #f59e0b)");
    expect(motion.css).toContain("infinite normal both");
    expect(motion.css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(motion.css).toContain("opacity: 0.3 !important;");
    expect(motion.css).toContain("[data-drawme-dot] { display: none !important; }");
  });

  it("uses authored and dynamic ancestor visibility at each event's actual start", () => {
    const group = `<mxCell id="group" vertex="1" parent="1"><mxGeometry width="200" height="100" as="geometry"/></mxCell>`;
    const nested = PAGE.replace('<mxCell id="a"', `${group}<mxCell id="a"`).replace('value="A" vertex="1" parent="1"', 'value="A" vertex="1" parent="group"');
    const cells = motionCells(model(nested));
    const reveal: MotionStep = { effect: "fadeIn", cells: ["group"], duration: 200 };
    const highlight: MotionStep = { effect: "highlight", cells: ["a"] };
    expect(compileMotion({ steps: [highlight, reveal] }, cells).errors).toContainEqual(expect.stringContaining("hidden by an ancestor"));
    expect(compileMotion({ steps: [reveal, { ...highlight, parallel: true }] }, cells).compiled).toBeNull();
    expect(compileMotion({ steps: [reveal, highlight] }, cells).compiled).not.toBeNull();
    // The later-listed ancestor reveal is already in progress when the stagger reaches a.
    const staggered = { ...highlight, cells: ["b", "a"], stagger: 100 };
    expect(compileMotion({ steps: [staggered, { ...reveal, parallel: true }] }, cells).compiled).not.toBeNull();
    const lateReveal = { ...reveal, cells: ["d", "group"], stagger: 200, parallel: true };
    expect(compileMotion({ steps: [staggered, lateReveal] }, cells).compiled).toBeNull();
    const hidden = motionCells(model(nested.replace('id="group" vertex=', 'id="group" visible="0" vertex=')));
    expect(compileMotion({ steps: [highlight] }, hidden).errors).toContainEqual(expect.stringContaining("hidden in the authored page"));
    const transparent = motionCells(model(nested.replace('id="group" vertex=', 'id="group" style="opacity=0;" vertex=')));
    expect(compileMotion({ steps: [highlight] }, transparent).errors).toContainEqual(expect.stringContaining("hidden by an ancestor"));
  });

  it("does not certify repeated fully visible entrances but permits a dim-to-fade transition", () => {
    const fade = { effect: "fadeIn" as const, cells: ["a"] };
    expect(compile({ steps: [fade, fade] }).errors).toContainEqual(expect.stringContaining("already visible"));
    const result = compile({ steps: [{ effect: "dim", cells: ["a"], value: 0.3 }, fade] });
    expect(result.compiled?.frames.map((frame) => frame.opacity.get("a"))).toEqual([0.3, 1]);
  });

  it("keeps sub-millisecond motion and zero-length waits without manufacturing frames", () => {
    const steps: MotionSpec["steps"] = [
      { effect: "fadeIn", cells: ["a"], duration: 0.5 },
      { effect: "wait", duration: 0 },
      { effect: "fadeOut", cells: ["a"], duration: 0.5 },
    ];
    const result = compile({ loop: false, steps });
    expect(result.compiled).toMatchObject({ durationMs: 1, sequenceMs: 1 });
    expect(result.compiled?.frames.map((frame) => frame.time)).toEqual([0.5, 1]);
    expect(result.compiled?.css).toContain("50.000000% { opacity: 1;");
    expect(compile({ steps: [{ ...steps[0], duration: 0 }] }).compiled).toBeNull();
  });

  it("bounds steps, stagger and pre-hold sequence duration without counting waits as frames", () => {
    const wait = { effect: "wait" as const, duration: 60_000 };
    const atStepLimit = Array.from({ length: 200 }, () => ({ ...wait, duration: 0 }));
    const errors: string[] = [];
    parseMotionSpec({ steps: atStepLimit }, errors);
    expect(errors).toEqual([]);
    parseMotionSpec({ steps: [...atStepLimit, wait] }, errors);
    expect(errors).toContainEqual(expect.stringContaining("maximum 200"));
    const entrance = { effect: "fadeIn" as const, duration: 60_000, stagger: 60_000, cells: ["a"] };
    const atTimeLimit = compile({ steps: [...Array.from({ length: 4 }, () => wait), entrance], hold: 60_000 });
    expect(atTimeLimit.compiled).toMatchObject({ sequenceMs: 300_000, durationMs: 360_000, frames: [expect.anything()] });
    expect(compile({ steps: [wait, ...Array.from({ length: 4 }, () => wait), entrance] }).errors).toContainEqual(expect.stringContaining("maximum 300000"));
    expect(compile({ steps: [{ ...entrance, duration: 60_001, stagger: 60_001 }] }).errors).toEqual([
      expect.stringContaining("duration must be"), expect.stringContaining("stagger must be"),
    ]);
  });

  it("plays once without a hold when loop is false", () => {
    const motion = compile({ loop: false, hold: 5000, steps: [{ effect: "fadeIn", cells: ["a"], duration: 400 }] }).compiled!;
    expect(motion.durationMs).toBe(400);
    expect(motion.css).toContain("400ms linear 0ms 1 normal both");
  });
});

describe("enhanced actual-time compilation", () => {
  it("overlaps sequential steps with a signed delay, clamps to zero, and leaves room for idle", () => {
    const motion = compile({ loop: false, steps: [
      { effect: "drawIn", cells: ["e"], duration: 800, delay: -10 },
      { effect: "fadeIn", cells: ["a"], duration: 500, delay: -200, ease: "linear" },
    ] }, 2).compiled!;
    expect(motion.timeline.steps).toMatchObject([
      { index: 1, batch: 1, start: 0, end: 800 },
      { index: 2, batch: 2, start: 600, end: 1100 },
    ]);
    expect(motion.sequenceMs).toBe(1100);
    expect(opacityAt(motion.timeline, "a", 599)).toBe(0);
    expect(opacityAt(motion.timeline, "a", 800)).toBeCloseTo(0.4);
    const idle = compile({ steps: [
      { effect: "wait", duration: 100 },
      { effect: "fadeIn", cells: ["a"], duration: 100, delay: 200 },
    ] }, 2).compiled!;
    expect(idle.timeline.steps[1]).toMatchObject({ start: 300, end: 400 });
    expect(idle.visualEnds).toEqual([{ time: 400, label: "fadeIn a" }]);
  });

  it("uses the previous parallel step's start and never shortens a running tail", () => {
    const motion = compile({ steps: [
      { effect: "fadeIn", cells: ["a", "b"], duration: 600, stagger: 400, ease: "linear" },
      { effect: "drawIn", cells: ["e"], parallel: true, delay: 200, duration: 100 },
      { effect: "drawIn", cells: ["d"], parallel: true, delay: -50, duration: 100 },
      { effect: "wait", duration: 25, delay: -100 },
      { effect: "fadeOut", cells: ["a"], duration: 100 },
    ] }, 2).compiled!;
    expect(motion.timeline.steps.map(({ index, start, end }) => [index, start, end])).toEqual([
      [1, 0, 1000], [3, 150, 250], [2, 200, 300], [4, 900, 925], [5, 1000, 1100],
    ]);
    expect(opacityAt(motion.timeline, "b", 400)).toBe(0);
    expect(opacityAt(motion.timeline, "b", 700)).toBeCloseTo(0.5);
  });

  it("rejects same-cell occupancy at the actual start, but permits touching across batches", () => {
    const enter = { effect: "fadeIn", cells: ["a"], duration: 100 } as const;
    const exit: MotionStep = { effect: "fadeOut", cells: ["a"], duration: 50 };
    const first: MotionStep = { ...enter, cells: [...enter.cells] };
    expect(compile({ steps: [first, { ...exit, delay: -0.5 }] }, 2).errors).toContainEqual(expect.stringContaining("overlaps another effect"));
    expect(compile({ steps: [first, exit] }, 2).compiled?.sequenceMs).toBe(150);
    expect(compile({ steps: [first, { ...exit, parallel: true, delay: 100 }] }, 2).errors).toContainEqual(expect.stringContaining("same parallel group"));
    expect(compile({ steps: [{ ...first, parallel: true }] }, 2).errors).toContainEqual(expect.stringContaining("no previous step"));
  });

  it("chooses starting state from the first actual event, not the first listed effect", () => {
    const result = compile({ steps: [
      { effect: "highlight", cells: ["a"], delay: 300, duration: 100 },
      { effect: "popIn", cells: ["a"], delay: -400, duration: 200 },
    ] }, 2);
    expect(result.errors).toEqual([]);
    expect(result.compiled?.timeline.steps.map(({ index }) => index)).toEqual([2, 1]);
    expect(opacityAt(result.compiled!.timeline, "a", 0)).toBe(0);
  });

  it("requires ancestors to be visible throughout an actual event and treats simultaneous starts as a tie", () => {
    const cells = motionCells(model());
    cells.get("a")!.parent = "b";
    const parent: MotionStep = { effect: "fadeIn", cells: ["b"], duration: 100 };
    const child: MotionStep = { effect: "popIn", cells: ["a"], duration: 200, parallel: true };
    function nested(steps: MotionStep[]) { return compileMotion({ steps }, cells, DEFAULT_ACCENT, 2); }
    expect(nested([parent, child]).errors).toContainEqual(expect.stringContaining("hidden by an ancestor"));
    expect(nested([parent, { ...child, delay: 20 }]).compiled?.sequenceMs).toBe(220);
    expect(nested([parent, { ...child, delay: 20 }, { effect: "fadeOut", cells: ["b"], delay: -100, duration: 30 }]).errors)
      .toContainEqual(expect.stringContaining("hidden by an ancestor"));
  });

  it("counts an erase completed at the exact start of a child effect as hidden", () => {
    const page = model(PAGE.replace("</root>", '<mxCell id="el" vertex="1" parent="e" style="text;"><mxGeometry relative="1" as="geometry"/></mxCell></root>'));
    const erase: MotionStep = { effect: "erase", cells: ["e"], duration: 900 };
    const focus: MotionStep = { effect: "highlight", cells: ["el"], duration: 300 };
    const spec = { steps: [erase, focus] };
    const make = (steps: MotionStep[]) => compileMotion({ steps }, motionCells(page), DEFAULT_ACCENT, 2);
    expect(make(spec.steps).errors).toContainEqual(expect.stringContaining("'el', hidden by an ancestor"));
    storeMotion(page, encodeMotionSpec(spec, 2));
    expect(analyzeStoredMotion(page)?.errors).toEqual(make(spec.steps).errors);
    expect(make([focus, erase]).errors).toEqual([]);
    expect(make([erase, { effect: "drawIn", cells: ["e"] }, focus]).errors).toEqual([]);
  });

  it("rejects effects below an opacity-zero layer only in enhanced motion", () => {
    const xml = PAGE.replace('<mxCell id="1" parent="0"/>', '<mxCell id="1" parent="0" style="opacity=0;"/><mxCell id="sub" parent="1"/>')
      .replace('value="A" vertex="1" parent="1"', 'value="A" vertex="1" parent="sub"');
    const page = model(xml);
    const spec: MotionSpec = { steps: [{ effect: "highlight", cells: ["a"] }] };
    const cells = motionCells(page);
    expect(compileMotion(spec, cells, DEFAULT_ACCENT, 2).errors).toContainEqual(expect.stringContaining("hidden by an ancestor"));
    storeMotion(page, encodeMotionSpec(spec, 2));
    expect(analyzeStoredMotion(page)?.errors).toContainEqual(expect.stringContaining("hidden by an ancestor"));
    expect(compileMotion(spec, cells).errors).toEqual([]);
    expect(compileMotion(spec, motionCells(model(xml.replace("opacity=0;", "opacity=100;"))), DEFAULT_ACCENT, 2).errors).toEqual([]);
  });

  it("restores authored opacity and samples the actual cubic-bezier curve", () => {
    const cells = motionCells(model());
    cells.get("a")!.style = "opacity=60;";
    cells.get("b")!.style = "opacity=70;";
    const motion = compileMotion({ steps: [
      { effect: "dim", cells: ["a"], duration: 100, value: 0.3 },
      { effect: "fadeIn", cells: ["a"], duration: 100, ease: "easeIn" },
    ] }, cells, DEFAULT_ACCENT, 2).compiled!;
    expect(opacityAt(motion.timeline, "a", 0)).toBe(0.6);
    expect(opacityAt(motion.timeline, "a", 100)).toBe(0.3);
    // CSS cubic-bezier(.55,0,1,.45) at x=.5 has y≈.13487, not y(.5)=.29375.
    expect(easedFraction("easeIn", 0.5)).toBeCloseTo(0.13487, 5);
    expect(opacityAt(motion.timeline, "a", 150)).toBeCloseTo(0.34046, 5);
    expect(opacityAt(motion.timeline, "a", 200)).toBe(0.6);
    expect(opacityAt(motion.timeline, "b", 200)).toBe(0.7);
  });

  it("blends the final hold back to the start without replacing the reduced state", () => {
    const steps: MotionStep[] = [
      { effect: "fadeIn", cells: ["a"], duration: 400 },
      { effect: "slideOut", cells: ["b"], duration: 100, parallel: true },
    ];
    const motion = compile({ steps, hold: 600, loopFade: 200 }, 2).compiled!;
    expect(motion.timeline).toMatchObject({ sequenceMs: 400, durationMs: 1000, fadeMs: 200 });
    expect(opacityAt(motion.timeline, "a", 800)).toBe(1);
    expect(opacityAt(motion.timeline, "a", 900)).toBeCloseTo(0.5);
    expect(opacityAt(motion.timeline, "a", 1000)).toBe(0);
    expect(opacityAt(motion.timeline, "b", 900)).toBeCloseTo(0.5);
    expect(opacityAt(motion.timeline, "b", 1000)).toBe(1);
    expect(motion.css).toContain("80% { opacity: 1; animation-timing-function: cubic-bezier(0.65, 0, 0.35, 1); }");
    expect(motion.css).toContain("100% { opacity: 0; }");
    expect(motion.css.split("@media (prefers-reduced-motion: reduce)")[1]).toContain('g[data-cell-id="a"] { animation: none !important; opacity: 1 !important; }');
    expect(motion.frames.at(-1)?.opacity.get("b")).toBe(0);
  });

  it("closes the enhanced tracks even when a draw and a pop start at time zero", () => {
    const motion = compile({ steps: [
      { effect: "drawIn", cells: ["e"], duration: 400 },
      { effect: "popIn", cells: ["a"], parallel: true, duration: 100 },
    ] }, 2).compiled!;
    const css = motion.css;
    expect(css).toContain("0% { opacity: 0; animation-timing-function: step-start; }");
    expect(css).toContain("100% { opacity: 0; }");
    expect(css).toContain("0% { transform: translate(0px, 0px) scale(0.6); animation-timing-function: cubic-bezier(0.34, 1.56, 0.64, 1); }");
    expect(css).toContain("100% { transform: translate(0px, 0px) scale(0.6); }");
    expect(opacityAt(motion.timeline, "e", motion.sequenceMs)).toBe(1);
    expect(opacityAt(motion.timeline, "e", motion.durationMs)).toBe(0);
  });

  it("adds no time for fading and disables it for zero fade, zero hold, and once", () => {
    const steps: MotionStep[] = [{ effect: "fadeIn", cells: ["a"], duration: 400 }];
    expect(compile({ steps, hold: 100 }, 2).compiled?.timeline).toMatchObject({ durationMs: 500, fadeMs: 100 });
    const disabled = compile({ steps, hold: 100, loopFade: 0 }, 2).compiled!;
    expect(disabled.timeline).toMatchObject({ durationMs: 500, fadeMs: 0 });
    expect(disabled.css).toContain("100% { opacity: 1; }");
    expect(compile({ steps, hold: 0 }, 2).compiled?.timeline).toMatchObject({ durationMs: 400, fadeMs: 0 });
    expect(compile({ steps, hold: 100, loop: false }, 2).compiled?.timeline).toMatchObject({ durationMs: 400, fadeMs: 0 });
  });

  it("mirrors exit transforms and allows clean re-entry using changed or default knobs", () => {
    const motion = compile({ loop: false, steps: [
      { effect: "popOut", cells: ["a"], scale: 0.4, ease: "linear", duration: 100 },
      { effect: "fadeIn", cells: ["a"], duration: 100 },
      { effect: "slideOut", cells: ["a"], direction: "right", distance: 64, duration: 100 },
      { effect: "slideIn", cells: ["a"], direction: "right", duration: 100 },
      { effect: "popOut", cells: ["a"] },
    ] }, 2).compiled!;
    expect(motion.css).toContain("transform: translate(0px, 0px) scale(0.4);");
    expect(motion.css).toContain("transform: translate(64px, 0px) scale(1);");
    expect(motion.css).toContain("transform: translate(-32px, 0px) scale(1);");
    expect(motion.css).toContain("transform: translate(0px, 0px) scale(0.6);");
    expect(motion.timeline.steps.at(-1)?.duration).toBe(550);
    expect(opacityAt(motion.timeline, "a", 70)).toBeCloseTo(0.5);
    expect(opacityAt(motion.timeline, "a", 100)).toBe(0);
    expect(opacityAt(motion.timeline, "a", 200)).toBe(1);
    expect(motion.css).toContain("opacity: 0 !important; transform: translate(0px, 0px) scale(1) !important;");
  });

  it("does not assign a hidden cell an exit or certify an unchanged timeline", () => {
    const exit: MotionStep = { effect: "popOut", cells: ["a"] };
    expect(compile({ steps: [exit, exit] }, 2).errors).toContainEqual(expect.stringContaining("hidden at that point"));
    expect(compile({ steps: [{ effect: "dim", cells: ["a"], value: 1 }] }, 2).errors).toContainEqual(expect.stringContaining("no effective visual change"));
  });

  it("checks field-specific options without imposing an integer duration minimum", () => {
    const fractional = compile({ loop: false, steps: [{ effect: "fadeIn", cells: ["a"], duration: 0.5, delay: -60_000 }] }, 2);
    expect(fractional.compiled?.durationMs).toBe(0.5);
    const bad = compile({ steps: [
      { effect: "popOut", cells: ["a"], scale: 0, distance: 32, duration: 60_001 },
      { effect: "slideIn", cells: ["b"], distance: 2049, delay: -60_001 },
      { effect: "highlight", cells: ["a"], repeat: 1.5, glowRadius: 65 },
      { effect: "wait", duration: 0, ease: "linear" },
    ] }, 2);
    expect(bad.errors).toEqual(expect.arrayContaining([
      "motion step 1 (popOut) duration must be greater than 0 and at most 60000 ms",
      "motion step 1 (popOut) scale must be greater than 0 and at most 1",
      "motion step 1 (popOut) does not accept distance",
      "motion step 2 (slideIn) distance must be between 0 and 2048",
      "motion step 2 (slideIn) delay must be between -60000 and 60000",
      "motion step 3 (highlight) repeat must be an integer between 1 and 16",
      "motion step 3 (highlight) glowRadius must be between 0 and 64",
      "motion step 4 (wait) ease is only valid for visual effects",
    ]));
    expect(compile({ loopFade: Infinity, steps: fractional.spec!.steps }, 2).errors).toContainEqual(expect.stringContaining("loopFade must be between"));
  });

  it("keeps existing step and pre-hold limits in the enhanced generation", () => {
    const wait: MotionStep = { effect: "wait", duration: 60_000 };
    const enter: MotionStep = { effect: "fadeIn", cells: ["a"], duration: 60_000 };
    const steps = [wait, wait, wait, wait, enter];
    expect(compile({ steps, hold: 60_000 }, 2).compiled?.timeline).toMatchObject({ sequenceMs: 300_000, durationMs: 360_000 });
    expect(compile({ steps: [wait, ...steps] }, 2).errors).toContainEqual(expect.stringContaining("maximum 300000"));
    const zeros = Array.from({ length: 199 }, () => ({ ...wait, duration: 0 }));
    expect(compile({ steps: [...zeros, enter] }, 2).compiled).not.toBeNull();
    expect(compile({ steps: [...zeros, enter, wait] }, 2).errors).toContainEqual(expect.stringContaining("maximum 200"));
  });

  it("validates held emphasis independently from other cells and travel", () => {
    const hold: MotionStep = { effect: "highlight", cells: ["e"], sustain: true, repeat: 16 };
    const trip: MotionStep = { effect: "travel", cells: ["e"] };
    const release: MotionStep = { effect: "release", cells: ["e"] };
    expect(compile({ steps: [hold, trip, release, { effect: "erase", cells: ["e"] }, { effect: "drawIn", cells: ["e"] }] }, 2).errors).toEqual([]);
    expect(compile({ steps: [hold, hold] }, 2).errors).toContainEqual(expect.stringContaining("still emphasized"));
    expect(compile({ steps: [hold, { effect: "erase", cells: ["e"] }] }, 2).errors).toContainEqual(expect.stringContaining("still emphasized"));
    expect(compile({ steps: [hold, { ...release, cells: ["d"] }] }, 2).errors).toContainEqual(expect.stringContaining("not held"));
  });

  it("requires a directed, contiguous chain and limits trains to one independent edge", () => {
    const chain: MotionStep = { effect: "travel", cells: ["e", "d"], route: "chain" };
    expect(compile({ steps: [chain] }, 2).compiled?.sequenceMs).toBe(1400);
    expect(compile({ steps: [{ ...chain, stagger: 1 }] }, 2).errors).toContainEqual(expect.stringContaining("cannot use stagger"));
    expect(compile({ steps: [{ ...chain, dots: 2 }] }, 2).errors).toContainEqual(expect.stringContaining("exactly one independent connector"));
    expect(compile({ steps: [{ effect: "travel", cells: ["d"], dots: 8 }] }, 2).errors).toEqual([]);
    const cells = motionCells(model());
    const second = cells.get("d")!;
    second.source = "a";
    second.target = "b";
    expect(compileMotion({ steps: [chain] }, cells, DEFAULT_ACCENT, 2).errors).toContainEqual(expect.stringContaining("'d' breaks the chain"));
    second.style = "startArrow=classic;endArrow=none;";
    expect(compileMotion({ steps: [chain] }, cells, DEFAULT_ACCENT, 2).errors).toEqual([]);
    second.style = "startArrow=classic;endArrow=classic;";
    expect(compileMotion({ steps: [chain] }, cells, DEFAULT_ACCENT, 2).errors).toContainEqual(expect.stringContaining("clear arrow direction"));
  });
});

describe("motion SVG injection", () => {
  it("marks connector parts, adds SMIL dots, and appends the stylesheet", () => {
    const motion = compile({
      steps: [
        { effect: "popIn", cells: ["a"] },
        { effect: "drawIn", cells: ["e"] },
        { effect: "travel", cells: ["e"], color: "#10b981" },
      ],
    }).compiled!;
    const svg = injectMotion(SVG, motion, ["d"]);
    expect(svg).toContain('pathLength="1" data-drawme-line="1"');
    expect(svg).toMatch(/<path d="M 240 60 L 232 64 L 232 56 Z" fill="#000" data-drawme-decor="1"\/>/);
    expect(svg).toContain('<g data-drawme-decor="1"><text>calls</text></g>');
    expect(svg).toContain('<circle r="5" fill="#10b981"');
    expect(svg).toContain('<animateMotion path="M 120 60 L 232 60"');
    expect(svg).toContain('keyPoints="0;0;1;1"');
    expect(svg).toContain('repeatCount="indefinite"');
    expect(svg).toContain('data-drawme-animation="motion"');
    expect(svg).toContain('g[data-cell-id="d"] * { animation: none !important; }');
  });

  it("shares original painted paths, arrow and edge labels before any enhanced overlay mutates the SVG", () => {
    // Shaft/marker/label markup from the bundled login-flow draw.io export, with
    // a transparent hit path and separately rendered edge label alongside it.
    const shaft = '<path d="M 180 349.7 L 270 349.7 Q 280 349.7 290 349.7 L 369.76 349.7" fill="none" stroke="#60a5fa" stroke-width="2" stroke-miterlimit="10" pointer-events="stroke" style="stroke: rgb(96, 165, 250);"/>';
    const mark = '<path d="M 379.76 349.7 L 369.76 353.03 L 369.76 346.37 Z" fill="#60a5fa" stroke="#60a5fa" pointer-events="all"/>';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><defs><g id="drawme-motion-part-1"/></defs>
      <g data-cell-id="e"><g>
        <path d="M 180 349.7 L 369.76 349.7" fill="none" stroke="transparent" pointer-events="all"/>
        ${shaft}${mark}</g><g><switch><text>POST /login</text></switch></g></g>
      <g data-cell-id="el"><g><text>separate label</text></g></g></svg>`;
    const page = model(PAGE.replace("</root>", '<mxCell id="el" vertex="1" parent="e" style="edgeLabel;"><mxGeometry relative="1" as="geometry"/></mxCell></root>'));
    const motion = compileMotion({ steps: [{ effect: "drawIn", cells: ["e"] }] }, motionCells(page), DEFAULT_ACCENT, 2).compiled!;
    let original: EdgeParts | undefined;
    const result = injectMotion(svg, motion, [], { model: page, layers: [
      (c) => {
        original = c.parts("e");
        expect(original.shafts.map((el) => el.getAttribute("d"))).toEqual(["M 180 349.7 L 270 349.7 Q 280 349.7 290 349.7 L 369.76 349.7"]);
        expect(original.sourceDecor).toEqual([]);
        expect(original.targetDecor).toHaveLength(1);
        expect(original.labels.map((el) => el.tagName)).toEqual(["g", "switch"]);
        const overlay = c.doc.createElementNS("http://www.w3.org/2000/svg", "path");
        overlay.setAttribute("id", c.freshId());
        overlay.setAttribute("fill", "none");
        overlay.setAttribute("stroke", "red");
        overlay.setAttribute("d", "M 0 0 L 10 0");
        (c.groups.get("e") as unknown as { appendChild(child: typeof overlay): void }).appendChild(overlay);
      },
      (c) => {
        expect(c.parts("e")).toBe(original);
        expect(c.parts("e").shafts).toHaveLength(1);
        c.addCss(`#${c.freshId()} { opacity: 0; }`);
      },
    ] });
    expect(result).toContain('id="drawme-motion-part-2"');
    expect(result).toContain("#drawme-motion-part-3 { opacity: 0; }");
  });

  it("reveal tracks a detached untagged label at its authored connector fraction", () => {
    const page = model(PAGE.replace("</root>", '<mxCell id="el" vertex="1" parent="e" style="text;html=1;"><mxGeometry relative="1" x="0.5" as="geometry"/></mxCell></root>'));
    const motion = compileMotion({ loop: false, steps: [
      { effect: "drawIn", cells: ["e"], ease: "linear" },
      { effect: "erase", cells: ["e"], ease: "linear" },
    ] }, motionCells(page), DEFAULT_ACCENT, 2).compiled!;
    const svg = SVG.replace("</svg>", '<g data-cell-id="el" id="label"><text>Separate label</text></g></svg>');
    const output = injectMotion(svg, motion, [], { model: page, layers: [applyReveal] });
    const label = new DOMParser().parseFromString(output, "image/svg+xml").getElementById("label")!;
    const progress = label.parentNode as typeof label;
    const alpha = progress.parentNode as typeof label;
    expect(progress.getAttribute("style")).toContain("- 0.65) * 5)");
    expect(output).toContain(`[data-drawme-reveal-track="${progress.getAttribute("data-drawme-reveal-track")}"] { --drawme-connector-reveal: 0; }`);
    expect(output).toContain(`[data-drawme-reveal-track="${alpha.getAttribute("data-drawme-reveal-track")}"] { --drawme-connector-label-alpha: 0; }`);
  });

  it("anchors an arrival pulse at the target arrow even when the source marker is an oval", () => {
    // Native draw.io coordinates: the shaft ends 14 px before the block tip.
    const page = model(PAGE.replace('value="calls" edge=', 'value="calls" style="startArrow=oval;endArrow=block;" edge='));
    const svg = SVG.replace('d="M 120 60 L 232 60"', 'd="M 128.5 102.5 L 591.53 102.5"')
      .replace('<path d="M 240 60 L 232 64 L 232 56 Z" fill="#000"/>',
        '<ellipse cx="125" cy="102.5" rx="3.5" ry="3.5" fill="#000" pointer-events="all"/><path d="M 605.53 102.5 L 591.53 109.5 L 591.53 95.5 Z" fill="#000"/>');
    const motion = compileMotion({ steps: [{ effect: "travel", cells: ["e"] }] }, motionCells(page), DEFAULT_ACCENT, 2).compiled!;
    const output = injectMotion(svg, motion, [], { model: page, layers: [applyTravel] });
    expect(output).toMatch(/<circle cx="605\.53" cy="102\.5"[^>]+data-drawme-arrival="1"/);
  });

  it("accepts split painted shafts, not missing or disconnected geometry", () => {
    const page = model();
    const motion = compile({ steps: [{ effect: "drawIn", cells: ["e"] }] }, 2).compiled!;
    const path = (d: string) => `<path d="${d}" fill="none" stroke="#000"/>`;
    const svg = (paths: string) => `<svg xmlns="http://www.w3.org/2000/svg"><g data-cell-id="e">${paths}</g></svg>`;
    const observeShafts: MotionLayer = (c) => expect(c.parts("e").shafts).toHaveLength(2);
    const enhanced = { model: page, layers: [observeShafts] };
    expect(injectMotion(svg(path("M 0 0 L 10 0") + path("M 10 0 Q 20 0 20 10")), motion, [], enhanced)).toContain("data-drawme-animation");
    expect(() => injectMotion(svg(path("M 0 0 L 10 0") + path("M 10 5 L 20 5")), motion, [], enhanced)).toThrow("ambiguous painted line paths");
    expect(() => injectMotion(svg('<path d="M 0 0 L 10 0" fill="none" stroke="transparent"/>'), motion, [], enhanced)).toThrow("no painted line path");
    expect(() => injectMotion(svg(path("M 0 0 L 10 0")), motion)).toThrow("needs SVG layers");
  });

  it("preserves dashed native flow for the reveal layer and reduces only the original moving path", () => {
    const page = model(PAGE.replace('style="dashed=1;"', 'style="dashed=1;flowAnimation=1;"'));
    const motion = compileMotion({ steps: [{ effect: "drawIn", cells: ["d"] }] }, motionCells(page), DEFAULT_ACCENT, 2).compiled!;
    const svg = injectMotion(SVG.replace('stroke-dasharray="3 3"', 'stroke="#000" stroke-dasharray="3 3"'), motion, ["d"], {
      model: page,
      layers: [(c) => expect(c.parts("d").shafts[0].getAttribute("stroke-dasharray")).toBe("3 3")],
    });
    expect(svg).toContain('style="animation: flow 500ms linear infinite;" data-drawme-native-flow="1"');
    expect(svg).toContain("[data-drawme-native-flow] { animation: none !important; }");
    expect(svg).not.toContain('g[data-cell-id="d"] *');
  });

  it("applies authored opacity only once to draw.io paint and keeps separate fill and stroke alpha", () => {
    const page = model(PAGE.replace('value="A" vertex=', 'value="A" style="opacity=60;fillOpacity=50;strokeOpacity=80;" vertex='));
    // draw.io pre-multiplies both opacity attributes by the authored cell opacity.
    const svg = SVG.replace('<rect x="40"', '<rect fill-opacity="0.3" stroke-opacity="0.48" x="40"');
    const cells = motionCells(page);
    const fade = compileMotion({ loop: false, steps: [{ effect: "fadeIn", cells: ["a"] }] }, cells, DEFAULT_ACCENT, 2).compiled!;
    const result = injectMotion(svg, fade);
    expect(result).toContain('fill-opacity="0.3" stroke-opacity="0.48"');
    expect(result).toContain('animation: none !important; opacity: 1 !important;');
    const brighten = compileMotion({ steps: [{ effect: "dim", cells: ["a"], value: 0.8 }] }, cells, DEFAULT_ACCENT, 2).compiled!;
    expect(opacityAt(brighten.timeline, "a", brighten.sequenceMs)).toBe(0.8);
    const altered = new DOMParser().parseFromString(injectMotion(svg, brighten), "image/svg+xml").getElementsByTagName("rect")[0];
    expect(Number(altered.getAttribute("fill-opacity"))).toBeCloseTo(0.4);
    expect(Number(altered.getAttribute("stroke-opacity"))).toBeCloseTo(0.64);
  });

  it("centers enhanced pop on the rendered paint, leaving viewport-size labels out of the scale box", () => {
    // Native draw.io wraps the painted rect and HTML label separately. The
    // label's foreignObject spans the viewport even though its text does not.
    const svg = SVG.replace('<g data-cell-id="a"><g><rect x="40" y="40" width="80" height="40"/></g></g>', `
      <g data-cell-id="a"><g transform="translate(0.5,0.5)">
        <rect id="paint" x="40" y="40" width="80" height="40"/>
      </g><g><switch id="label"><foreignObject width="100%" height="100%"/>
        <text x="80" y="60">A</text></switch></g></g>`);
    const steps: MotionStep[] = [
      { effect: "popOut", cells: ["a"], ease: "linear" },
      { effect: "slideIn", cells: ["a"] },
    ];
    const enhanced = compile({ loop: false, steps }, 2).compiled!;
    const rendered = injectMotion(svg, enhanced);
    const doc = new DOMParser().parseFromString(rendered, "image/svg+xml");
    const paint = doc.getElementById("paint")!;
    const pivot = paint.parentNode?.parentNode;
    const label = doc.getElementById("label")!;
    expect(pivot).toMatchObject({ nodeType: 1 });
    expect(walkElements(pivot as unknown as DomEl).map((el) => el.tagName)).toEqual(["g", "g", "rect"]);
    expect(pivot).toHaveProperty("parentNode", label.parentNode?.parentNode);
    expect(rendered).toMatch(/g\[data-drawme-pop-for="a"\] \{ animation: [^;]+; transform-box: fill-box; transform-origin: center; \}/);
    expect(rendered).toMatch(/g\[data-cell-id="a"\] \{ animation: [^;]+; \}/);
    const original = compile({ steps: [{ effect: "popIn", cells: ["a"] }] }).compiled!;
    expect(injectMotion(svg, original)).not.toContain("data-drawme-pop-for");
  });

  it("scales HTML glyphs on a text-only cell instead of its transparent hit rectangle", () => {
    const svg = SVG.replace('<g data-cell-id="a"><g><rect x="40" y="40" width="80" height="40"/></g></g>', `
      <g data-cell-id="a"><g><rect x="40" y="40" width="120" height="40" fill="none" stroke="none" pointer-events="all"/></g>
      <g><switch><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="display: flex; width: 120px;">
        <div id="glyphs"><div style="display: inline-block;">Title</div></div></div></foreignObject>
        <image id="fallback" x="42" y="50" width="50" height="20"/></switch></g></g>`);
    const motion = compile({ loop: false, steps: [
      { effect: "popOut", cells: ["a"], scale: 0.4 }, { effect: "popIn", cells: ["a"], scale: 0.4 },
    ] }, 2).compiled!;
    const output = injectMotion(svg, motion);
    const doc = new DOMParser().parseFromString(output, "image/svg+xml");
    const glyphs = doc.getElementById("glyphs")!;
    expect(glyphs.getAttribute("data-drawme-pop-for")).toBe("a");
    expect(doc.getElementById("fallback")?.parentNode).toHaveProperty("tagName", "g");
    expect(output).toMatch(/div\[data-drawme-pop-for="a"\] \{ animation: [^;]+; transform-box: border-box; transform-origin: center; \}/);
    expect(output).toContain('div[data-drawme-pop-for="a"] { animation: none !important; transform: translate(0px, 0px) scale(1) !important; }');
  });

  it("refuses an SVG that lacks an animated cell", () => {
    const motion = compile({ steps: [{ effect: "fadeIn", cells: ["a"] }] }).compiled!;
    expect(() => injectMotion(SVG.replace('data-cell-id="a"', 'data-cell-id="z"'), motion)).toThrow(
      "SVG is missing animated cell group(s): a",
    );
  });
});

describe("shared SVG helpers", () => {
  it("keeps document preorder and escapes quoted IDs in stored-motion selectors", () => {
    const id = 'a"b\\c';
    const cell = motionCells(model()).get("a")!;
    const motion = compileMotion({ steps: [{ effect: "fadeIn", cells: [id] }] }, new Map([[id, cell]])).compiled!;
    expect(motion.css).toContain('g[data-cell-id="a\\"b\\\\c"]');
    const document = new DOMParser().parseFromString('<svg><!-- ignored --><g id="a">text<g id="b"/></g><g id="c"/></svg>', "image/svg+xml");
    expect(walkElements(document.documentElement as unknown as DomEl).map((el) => el.getAttribute("id"))).toEqual([null, "a", "b", "c"]);
  });

  it("has one SVG escape and traversal implementation and no per-cell wait case", async () => {
    const files = ["animation.ts", "motion.ts", "svgexport.ts", "svg-helpers.ts"];
    const sources = await Promise.all(files.map(async (name) =>
      ts.createSourceFile(name, await readFile(new URL(`../src/${name}`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true)));
    const helpers: string[] = [];
    let perCellWait = false;
    for (const source of sources) {
      function visit(node: ts.Node) {
        if (ts.isFunctionDeclaration(node) && /^(?:cssString|walk|walkElements)$/.test(node.name?.text ?? "")) {
          helpers.push(`${source.fileName}:${node.name!.text}`);
        }
        if (source.fileName === "motion.ts" && ts.isCaseClause(node) && ts.isStringLiteral(node.expression) && node.expression.text === "wait") {
          perCellWait = true;
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    expect(helpers.sort()).toEqual(["svg-helpers.ts:cssString", "svg-helpers.ts:walkElements"]);
    expect(perCellWait).toBe(false);
  });
});

describe("motion storage", () => {
  it("only selects enhanced defaults with the exact tuple; legacy objects ignore version-like metadata", () => {
    const steps: MotionStep[] = [
      { effect: "drawIn", cells: ["e"], duration: 800 },
      { effect: "travel", cells: ["e"], duration: 700 },
    ];
    const baseline = compile({ steps }).compiled!;
    const baselineSvg = injectMotion(SVG, baseline);
    for (const version of [1, 2]) {
      const body = { version, loopFade: 80, steps: steps.map((step) => ({ ...step, delay: -5, ease: "linear" })) };
      for (const object of [body, { version, loopFade: 40, motion: body, steps: [] }]) {
        const page = model();
        const wire = JSON.stringify(object);
        storeMotion(page, wire);
        const motion = analyzeStoredMotion(page)?.compiled;
        expect(motion?.timeline).toMatchObject({ version: 1, durationMs: 3100, fadeMs: 0 });
        expect(injectMotion(SVG, motion!)).toBe(baselineSvg);
        expect(readStoredMotion(page)).toBe(wire);
      }
    }
    const page = model();
    const tagged = encodeMotionSpec({ steps }, 2);
    storeMotion(page, tagged);
    expect(decodeStoredMotion(JSON.parse(tagged))).toEqual({ version: 2, body: { steps } });
    expect(parseMotionSpec(JSON.parse(tagged), [])).toEqual({ steps });
    expect(analyzeStoredMotion(page)?.compiled?.timeline).toMatchObject({ version: 2, durationMs: 3100, fadeMs: 320 });
    expect(readStoredMotion(page)).toBe(tagged);
  });

  it("rejects malformed tagged input instead of guessing its generation", () => {
    const page = model();
    storeMotion(page, JSON.stringify([MOTION_TAG, { steps: [] }, "extra"]));
    expect(analyzeStoredMotion(page)?.errors).toContainEqual(expect.stringContaining("malformed enhanced tuple"));
  });
  it("wraps a plain root cell in a UserObject and reads the spec back", () => {
    const page = model();
    storeMotion(page, JSON.stringify({ steps: [{ effect: "fadeIn", cells: ["a"] }] }));
    const root = page as unknown as { getElementsByTagName(tag: string): { length: number; item(i: number): DomEl } };
    const wrapper = root.getElementsByTagName("UserObject").item(0);
    expect(wrapper.getAttribute("id")).toBe("0");
    expect(root.getElementsByTagName("UserObject")).toHaveLength(1);
    expect(readStoredMotion(page)).toContain('"fadeIn"');
    expect(analyzeStoredMotion(page)?.compiled?.targetCellIds).toEqual(["a"]);
  });

  it("reports stored-motion errors and timeline conflicts through drawio_validate", () => {
    const stored = JSON.stringify({ steps: [{ effect: "popIn", cells: ["ghost"] }] }).replaceAll('"', "&quot;");
    const xml = PAGE.replace('<mxCell id="0"/>', `<UserObject label="" ${MOTION_ATTRIBUTE}="${stored}" id="0"><mxCell/></UserObject>`);
    expect(validateXml(xml).errors).toContain("page 'Flow': motion step 1 (popIn) references missing cell 'ghost'");

    const good = JSON.stringify({ steps: [{ effect: "popIn", cells: ["a"] }] }).replaceAll('"', "&quot;");
    const native = JSON.stringify({ animation: { steps: [{ fadeIn: { cells: ["a"] } }] } }).replaceAll('"', "&quot;");
    const both = PAGE.replace(
      '<mxCell id="0"/>',
      `<UserObject label="" ${MOTION_ATTRIBUTE}="${good}" animation="${native}" id="0"><mxCell/></UserObject>`,
    );
    const result = validateXml(both);
    expect(result.errors).toContain(
      "page 'Flow': page has both stored motion and an enabled native page animation; keep only one timeline",
    );
    expect(result.observations.some((line) => line.includes("stored motion has 1 step(s)"))).toBe(true);
  });

  it("stops stored-motion error production at the document diagnostic cap", () => {
    const ids = ["missing-first", "missing-second", "missing-further"];
    const stored = JSON.stringify({ steps: ids.map((id) => ({ effect: "fadeIn", cells: [id] })) }).replaceAll('"', "&quot;");
    const xml = `<mxfile><diagram name="Flow"><mxGraphModel><root>
      <mxCell id="0" ${MOTION_ATTRIBUTE}="${stored}"/><mxCell id="1" parent="0"/>
      <mxCell id="a" vertex="1" parent="1"><mxGeometry x="-20" y="0" width="80" height="40" as="geometry"/></mxCell>
      </root></mxGraphModel></diagram></mxfile>`;
    const complete = validateXml(xml);
    expect(complete.complete).toBe(true);
    expect(complete.errors).toEqual(ids.map((id, i) => `page 'Flow': motion step ${i + 1} (fadeIn) references missing cell '${id}'`));

    const get = Map.prototype.get;
    let lateLookups = 0;
    const limited = (() => {
      Map.prototype.get = function (key: unknown) {
        if (key === ids[2]) lateLookups++;
        return get.call(this, key);
      };
      try {
        return validateXml(xml, { maxDiagnostics: 3 });
      } finally {
        Map.prototype.get = get;
      }
    })();
    expect(limited).toMatchObject({
      complete: false,
      limit: "diagnostics",
      errors: [complete.errors[0], expect.stringContaining("diagnostic limit of 3 reached")],
      warnings: [expect.stringContaining("vertex 'a' negative position")],
      observations: [],
    });
    expect(lateLookups).toBe(1); // Admission only; the compiler must never reach this ID.
  });

  it.each([
    ["{", "malformed JSON"],
    [JSON.stringify({ hold: -1, steps: [{ effect: "fadeIn", cells: ["a"] }] }), "motion hold"],
    [JSON.stringify({ steps: [{ effect: "fadeIn", cells: ["a"] }, { effect: "fadeIn", cells: ["a"] }] }), "already visible"],
  ])("streams errors once and preserves the invalid-motion result (%s)", (raw, message) => {
    const page = model();
    storeMotion(page, raw);
    const emitted: string[] = [];
    const standalone = analyzeStoredMotion(page);
    const streamed = analyzeStoredMotion(page, (severity: string, render: () => string) => {
      expect(severity).toBe("errors");
      emitted.push(render());
    });
    expect(standalone?.errors.join("\n")).toContain(message);
    expect(emitted).toEqual(standalone?.errors);
    expect(streamed).toEqual({ spec: standalone?.spec, compiled: null, errors: [] });
  });

  it("detects dark page backgrounds and picks the matching default accent", () => {
    expect(isDarkBackground("#0B1220")).toBe(true);
    expect(isDarkBackground("#FFFFFF")).toBe(false);
    expect(isDarkBackground(null)).toBe(false);
    const dark = model(PAGE.replace("<mxGraphModel ", '<mxGraphModel background="#0B1220" '));
    expect(themeAccent(dark)).toBe(DEFAULT_DARK_ACCENT);
    expect(themeAccent(model())).toBe(DEFAULT_ACCENT);
    const motion = compileMotion({ steps: [{ effect: "travel", cells: ["e"] }] }, motionCells(dark), themeAccent(dark));
    expect(motion.compiled!.dots[0].color).toBe(DEFAULT_DARK_ACCENT);
  });
});

describe("storyboard", () => {
  it("lays out one prefixed, shifted copy of the page per frame", () => {
    const motion = compile({
      steps: [
        { effect: "popIn", cells: ["a"] },
        { effect: "drawIn", cells: ["e"] },
        { effect: "highlight", cells: ["a"], color: "#ef4444" },
      ],
    }).compiled!;
    const xml = buildStoryboard(model(), motion.frames);
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    const cells = Array.from(doc.getElementsByTagName("mxCell"));
    const byId = new Map(cells.map((cell) => [cell.getAttribute("id"), cell]));

    expect(byId.has("f1-a")).toBe(true);
    expect(byId.has("f3-e")).toBe(true);
    expect(byId.get("f2-e")!.getAttribute("source")).toBe("f2-a");
    expect(byId.get("f1-e")!.getAttribute("style")).toContain("opacity=0;textOpacity=0;");
    expect(byId.get("f1-b")!.getAttribute("style")).toBeNull();
    expect(byId.get("f3-a")!.getAttribute("style")).toContain("strokeColor=#ef4444;strokeWidth=3;");
    expect(byId.get("f1-caption")!.getAttribute("value")).toBe("1 · 0.6s · popIn a");
    // Second frame sits one tile to the right: page width 400 + 80 gap, plus the 80 outer gap.
    const geometry = byId.get("f2-a")!.getElementsByTagName("mxGeometry")[0];
    expect(geometry.getAttribute("x")).toBe(String(80 + 480 + 40));
    const waypoint = byId.get("f2-e")!.getElementsByTagName("mxPoint")[0];
    expect(waypoint.getAttribute("x")).toBe(String(80 + 480 + 180));
  });

  it("omits hidden layers and descendants and binds decorative and source IDs without collisions", () => {
    const xml = PAGE.replace('<mxCell id="0"/>', `<mxCell id="0"/>
      <mxCell id="hiddenLayer" parent="0" visible="0"/>
      <mxCell id="hiddenGroup" vertex="1" parent="hiddenLayer"/>
      <mxCell id="draft" value="Never in a tile" vertex="1" parent="hiddenGroup"/>
      <mxCell id="frame-1" value="Reserved by the source" vertex="1" parent="1"/>`)
      .replace('id="a"', 'id="frame"').replace('id="b"', 'id="caption"')
      .replaceAll('source="a"', 'source="frame"').replaceAll('target="a"', 'target="frame"')
      .replaceAll('source="b"', 'source="caption"').replaceAll('target="b"', 'target="caption"');
    const pageModel = model(xml);
    const motion = compileMotion({ steps: [{ effect: "highlight", cells: ["frame"] }] }, motionCells(pageModel)).compiled!;
    const board = buildStoryboard(pageModel, motion.frames);
    expect(board).not.toMatch(/hiddenLayer|hiddenGroup|Never in a tile/);
    const doc = new DOMParser().parseFromString(board, "text/xml");
    const cells = Array.from(doc.getElementsByTagName("mxCell"));
    const byId = new Map(cells.map((cell) => [cell.getAttribute("id"), cell]));
    expect(byId.size).toBe(cells.length);
    const edge = byId.get("f1-e")!;
    expect(byId.get(edge.getAttribute("source"))?.getAttribute("value")).toBe("A");
    expect(byId.get(edge.getAttribute("target"))?.getAttribute("value")).toBe("B");
  });

  it("retains the indexed array API and materializes only the selected legacy end states", () => {
    const steps: MotionStep[] = Array.from({ length: 15 }, (_, i) => ({ effect: i % 2 ? "fadeOut" : "fadeIn", cells: ["a"], duration: 50 }));
    const inserts = vi.spyOn(Map.prototype, "set");
    try {
      const motion = compile({ steps }).compiled!;
      const statesMade = () => inserts.mock.calls.filter(([id, value]) => id === "a" && typeof value === "number").length;
      expect(motion.visualEnds).toHaveLength(15);
      expect(motion.frames).toHaveLength(15);
      expect(statesMade()).toBe(0);
      const sampled = sampleFrames(motion.frames);
      expect(sampled.map(({ time }) => time)).toEqual([50, 100, 200, 250, 300, 350, 450, 500, 550, 600, 700, 750]);
      expect(statesMade()).toBe(12);
      expect(motion.frames[0]).toBe(sampled[0]);
      expect(motion.frames.at(-1)).toBe(sampled.at(-1));
      expect(motion.frames.map(({ time }) => time)).toEqual([...motion.frames].map(({ time }) => time));
      expect(statesMade()).toBe(15);
    } finally {
      inserts.mockRestore();
    }
  });

  it("samples the previous legacy batch before a next-batch jump at the same timestamp", () => {
    const motion = compile({ steps: [
      { effect: "fadeIn", cells: ["a"], duration: 100 },
      { effect: "drawIn", cells: ["e"], duration: 100 },
    ] }).compiled!;
    expect(motion.frames[0].time).toBe(motion.timeline.steps[1].start);
    expect(motion.frames[0].opacity.get("e")).toBe(0);
    expect(opacityAt(motion.timeline, "e", 100)).toBe(1);
  });

  it("samples long timelines down to the frame limit, keeping the ends", () => {
    const frames = Array.from({ length: 30 }, (_, index) => ({
      time: index,
      label: `step ${index}`,
      opacity: new Map<string, number>(),
      accent: new Map<string, string>(),
    }));
    const sampled = sampleFrames(frames);
    expect(sampled).toHaveLength(MAX_STORYBOARD_FRAMES);
    expect(sampled[0].label).toBe("step 0");
    expect(sampled.at(-1)!.label).toBe("step 29");
  });
});
