import { DOMParser } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";
import { type DomEl, attr, elemChildren } from "../src/dom";
import { compileMotion, injectMotion, motionCells, svgPresentation } from "../src/motion";
import { type MotionLayer, type MotionSpec, type MotionVersion } from "../src/motion-contract";
import { applyHighlight, focusAt } from "../src/motion-focus";
import { assertStandaloneImages, walkElements } from "../src/svg-helpers";

const parser = new DOMParser();
const model = parser.parseFromString(`<mxGraphModel><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="a" vertex="1" parent="1"/>
  <mxCell id="child" vertex="1" parent="a"/>
  <mxCell id="b" vertex="1" parent="1"/>
  <mxCell id="e" edge="1" parent="1" source="a" target="b" style="strokeWidth=1;dashed=1;flowAnimation=1;"/>
</root></mxGraphModel>`, "text/xml").documentElement as unknown as DomEl;

// Shaft/decor markup from a draw.io Desktop 32.8.0 export, with unrelated export metadata and label HTML omitted.
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="220">
  <defs><style>@keyframes ge-flow-animation { to { stroke-dashoffset: 0; } }</style></defs>
  <g data-cell-id="a"><g transform="translate(0.5,0.5)">
    <rect x="20" y="105" width="130" height="72"/>
    <g data-cell-id="child"><rect x="30" y="115" width="20" height="10"/></g>
    <text>Client</text>
  </g></g>
  <g data-cell-id="b"><rect x="370" y="105" width="130" height="72"/>
    <g><switch><foreignObject width="100%" height="100%"/><text>Service</text></switch></g>
  </g>
  <g data-cell-id="e"><g transform="translate(0.5,0.5)">
    <path d="M 152 151 L 363.88 151" fill="none" stroke="#475569" stroke-miterlimit="10" stroke-dasharray="6 6" pointer-events="stroke" style="stroke: light-dark(rgb(71, 85, 105), rgb(155, 167, 184)); animation: 750ms linear 0s infinite normal none running ge-flow-animation; stroke-dashoffset: 12;"/>
    <path d="M 370.88 151 L 363.88 154.5 L 363.88 147.5 Z" fill="#475569" stroke="#475569" stroke-miterlimit="10" pointer-events="all"/>
  </g><g><text>send request</text></g></g>
</svg>`;

function compile(spec: MotionSpec, generation: MotionVersion = 2) {
  const { compiled, errors } = compileMotion(spec, motionCells(model), undefined, generation);
  expect(errors).toEqual([]);
  return compiled!;
}

function render(spec: MotionSpec, layers: MotionLayer[] = [applyHighlight]) {
  return injectMotion(SVG, compile(spec), ["e"], { model, layers });
}

const GREEN = "#15803d";
const BLUE = "#1554ac";

describe("focus strength samples", () => {
  it("fits repeated pulses inside the staggered window, rising to peak at 40% of each pulse", () => {
    const { timeline } = compile({ loop: false, steps: [
      { effect: "highlight", cells: ["a", "b"], delay: 100, duration: 1000, stagger: 100, repeat: 2, ease: "linear", color: GREEN },
    ] });
    expect(focusAt(timeline, "b", 199)).toBeNull();
    expect(focusAt(timeline, "a", 200)).toEqual({ strength: 0.5, color: GREEN });
    expect(focusAt(timeline, "b", 400)).toEqual({ strength: 1, color: GREEN });
    expect(focusAt(timeline, "b", 550)).toEqual({ strength: 0.5, color: GREEN });
    expect(focusAt(timeline, "b", 700)).toBeNull();
    expect(focusAt(timeline, "b", 900)).toEqual({ strength: 1, color: GREEN });
    expect(focusAt(timeline, "b", 1200)).toBeNull();
  });

  it("keeps independent holds through travel and unwinds only the released id", () => {
    const { timeline } = compile({ loop: false, steps: [
      { effect: "highlight", cells: ["e"], duration: 1000, repeat: 2, sustain: true, color: GREEN },
      { effect: "highlight", cells: ["b"], duration: 1000, sustain: true, color: BLUE },
      { effect: "travel", cells: ["e"], duration: 1000 },
      { effect: "release", cells: ["e"], duration: 300, ease: "linear" },
    ] });
    expect(focusAt(timeline, "e", 500)).toBeNull();
    expect(focusAt(timeline, "e", 701)).toEqual({ strength: 1, color: GREEN });
    expect(focusAt(timeline, "e", 2500)).toEqual({ strength: 1, color: GREEN });
    expect(focusAt(timeline, "e", 3150)).toEqual({ strength: 0.5, color: GREEN });
    expect(focusAt(timeline, "e", timeline.sequenceMs)).toBeNull();
    expect(focusAt(timeline, "b", timeline.sequenceMs)).toEqual({ strength: 1, color: BLUE });
  });

  it("hands off to a new color without residual focus when a release touches the next pulse", () => {
    const { timeline } = compile({ loop: false, steps: [
      { effect: "highlight", cells: ["e"], duration: 1000, sustain: true, color: GREEN },
      { effect: "release", cells: ["e"], duration: 300 },
      { effect: "highlight", cells: ["e"], duration: 500, color: BLUE },
    ] });
    expect(focusAt(timeline, "e", 1299)?.color).toBe(GREEN);
    expect(focusAt(timeline, "e", 1300)).toBeNull();
    expect(focusAt(timeline, "e", 1301)?.color).toBe(BLUE);
  });

  it("keeps semantic final focus separate from the loop tail, and only fades when enabled", () => {
    const steps: MotionSpec["steps"] = [{ effect: "highlight", cells: ["e"], duration: 1000, sustain: true, color: GREEN }];
    const { timeline } = compile({ steps, hold: 800, loopFade: 200 });
    expect(focusAt(timeline, "e", 0)).toBeNull();
    expect(focusAt(timeline, "e", timeline.sequenceMs)).toEqual({ strength: 1, color: GREEN });
    expect(focusAt(timeline, "e", 1600)).toEqual({ strength: 1, color: GREEN });
    expect(focusAt(timeline, "e", 1700)?.strength).toBeCloseTo(0.5);
    expect(focusAt(timeline, "e", timeline.durationMs)).toBeNull();
    const disabled = compile({ steps, hold: 800, loopFade: 0 }).timeline;
    expect(focusAt(disabled, "e", disabled.durationMs)).toEqual({ strength: 1, color: GREEN });
  });

  it("samples legacy highlight with the existing ease and leaves legacy SVG injection untouched", () => {
    const motion = compile({ loop: false, steps: [{ effect: "highlight", cells: ["a"], color: BLUE }] }, 1);
    expect(focusAt(motion.timeline, "a", 200)?.strength).toBeGreaterThan(0.5);
    expect(focusAt(motion.timeline, "a", 400)).toEqual({ strength: 1, color: BLUE });
    expect(focusAt(motion.timeline, "a", 1000)).toBeNull();
    expect(injectMotion(SVG, motion, [], { model, layers: [applyHighlight] })).toBe(injectMotion(SVG, motion));
  });
});

describe("focus SVG layer", () => {
  it("adds a 3px accent for the one-pixel shaft inside a reveal mask, retaining native flow and decor", () => {
    // Simulate the layer-order contract: reveal owns the mask and may move the original
    // shaft, while parts() still returns that same painted node.
    const masked: MotionLayer = (c) => {
      const wrapper = c.doc.createElementNS("http://www.w3.org/2000/svg", "g");
      wrapper.setAttribute("mask", "url(#reveal-mask)");
      const original = c.parts("e").shafts[0] as unknown as NonNullable<typeof c.doc.documentElement>;
      original.parentNode!.insertBefore(wrapper, original);
      wrapper.appendChild(original);
    };
    const svg = render({ loop: false, steps: [{ effect: "highlight", cells: ["e"], color: GREEN }] }, [masked, applyHighlight]);
    assertStandaloneImages(svg);
    const root = parser.parseFromString(svg, "image/svg+xml").documentElement as unknown as DomEl;
    const nodes = walkElements(root);
    const maskedPaths = elemChildren(nodes.find((node) => attr(node, "mask") === "url(#reveal-mask)")!);
    const [original, focus] = maskedPaths;
    expect(focus.hasAttribute("data-drawme-focus")).toBe(true);
    expect(focus.getAttribute("pointer-events")).toBe("none");
    const overlay = elemChildren(focus)[0];
    expect(original.getAttribute("stroke")).toBe("#475569");
    expect(overlay.getAttribute("d")).toBe(original.getAttribute("d"));
    expect(overlay.getAttribute("stroke-dasharray")).toBe("6 6");
    expect(svgPresentation(overlay, "stroke-dashoffset")).toBe("12");
    expect(svgPresentation(overlay, "animation")).toBe(svgPresentation(original, "animation"));
    expect(overlay.hasAttribute("data-drawme-native-flow")).toBe(true);
    expect(svg).toContain('d="M 370.88 151 L 363.88 154.5 L 363.88 147.5 Z" fill="#475569"');
    expect(svg).toContain("<text>send request</text>");
    expect(svg).toContain(`40% { stroke: ${GREEN}; stroke-width: 3; filter: drop-shadow(0px 0px 12px ${GREEN});`);
    expect(svg).toContain("100% { stroke: transparent; stroke-width: 1; filter: none; }");
  });

  it("applies centered scale and the requested glow/ease to the vertex's own paint, without reparenting nested cells", () => {
    const svg = render({ loop: false, steps: [{ effect: "highlight", cells: ["a"], duration: 1000, glowRadius: 4, ease: "linear", sustain: true, color: BLUE }] });
    const root = parser.parseFromString(svg, "image/svg+xml").documentElement as unknown as DomEl;
    const cell = walkElements(root).find((node) => attr(node, "data-cell-id") === "a")!;
    const translated = elemChildren(cell)[0];
    expect(translated.getAttribute("transform")).toBe("translate(0.5,0.5)");
    const [shape, nested, label] = elemChildren(translated);
    expect(nested.getAttribute("data-cell-id")).toBe("child");
    const scaling = elemChildren(shape)[0];
    expect(elemChildren(scaling)[0].tagName).toBe("rect");
    expect(elemChildren(elemChildren(label)[0])[0].tagName).toBe("text");
    expect(shape.getAttribute("data-drawme-focus")).toBe(label.getAttribute("data-drawme-focus"));
    expect(svgPresentation(scaling, "transform-box")).toBe("fill-box");
    expect(svgPresentation(scaling, "transform-origin")).toBe("center");
    expect(svg).toContain("0% { transform: scale(1); animation-timing-function: linear; }");
    expect(svg).toContain("40% { transform: scale(1.04); }");
    expect(svg).toContain(`40% { filter: drop-shadow(0px 0px 4px ${BLUE}); }`);
  });

  it("keeps viewport-sized foreignObject labels and their fallbacks out of the shape's scale box", () => {
    const svg = render({ loop: false, steps: [{ effect: "highlight", cells: ["b"] }] });
    const root = parser.parseFromString(svg, "image/svg+xml").documentElement as unknown as DomEl;
    const nodes = walkElements(root);
    const scaling = nodes.find((node) => svgPresentation(node, "transform-box") === "fill-box")!;
    expect(elemChildren(scaling).map((child) => child.tagName)).toEqual(["rect"]);
    const label = nodes.find((node) => node.tagName === "switch")!;
    expect(elemChildren(label).map((child) => child.tagName)).toEqual(["foreignObject", "text"]);
  });

  it("defaults to static final styling, with no remaining stroke or shadow on the released cell", () => {
    const output = render({ hold: 400, loopFade: 200, steps: [
      { effect: "highlight", cells: ["e", "b"], duration: 1000, sustain: true, glowRadius: 0, color: BLUE },
      { effect: "release", cells: ["e"], duration: 300 },
    ] });
    expect(output).toMatch(/\[data-drawme-focus="[\w-]+"\] \{ stroke: transparent; stroke-width: 1; filter: none; \}\n@media \(prefers-reduced-motion: no-preference\)/);
    expect(output).toMatch(/\[data-drawme-focus="[\w-]+"\] \{ transform: scale\(1\.04\); \}\n@media \(prefers-reduced-motion: no-preference\)/);
    expect(output).not.toContain("drop-shadow(");
    expect(output).toContain("100% { transform: scale(1); }");
  });
});
