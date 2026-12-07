import { DOMParser, type Element } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";
import type { DomEl } from "../src/dom";
import { compileMotion, injectMotion, motionCells, opacityAt } from "../src/motion";
import type { MotionSpec, MotionVersion } from "../src/motion-contract";
import { applyReveal, revealAt } from "../src/motion-reveal";
import { assertStandaloneImages } from "../src/svg-helpers";

const PAGE = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="flow" edge="1" parent="1" style="startArrow=oval;dashed=1;flowAnimation=1;">
    <mxGeometry relative="1" x="-0.18" as="geometry"/>
  </mxCell>
  <mxCell id="vertical" edge="1" parent="1"><mxGeometry relative="1" as="geometry"/></mxCell>
  <mxCell id="extra-label" vertex="1" parent="flow" style="edgeLabel;"><mxGeometry relative="1" x="0.5" as="geometry"/></mxCell>
</root></mxGraphModel>`;
const FLOW_D = "M 128.5 102.5 L 591.53 102.5";
const FLOW_STYLE = "stroke: light-dark(rgb(29, 78, 216), rgb(129, 171, 255)); animation: 3400ms linear infinite ge-flow; stroke-dashoffset: 68;";

// Paint, oval marker and plain-text background rect are real draw.io export markup.
// A transparent hit target, separately grouped label and solid vertical shaft exercise the parts seam.
const NATIVE = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="300">
  <defs><g id="drawme-motion-part-1"/><style>@keyframes ge-flow { to { stroke-dashoffset: 0; } }</style></defs>
  <g transform="translate(10 5)">
    <g data-cell-id="flow"><g transform="scale(1.05)">
      <path id="hit" d="${FLOW_D}" fill="none" stroke="transparent" stroke-width="18" pointer-events="all"/>
      <path id="flow-shaft" d="${FLOW_D}" fill="none" stroke="#1d4ed8" stroke-width="4" stroke-miterlimit="10" stroke-dasharray="44 24" pointer-events="stroke" style="${FLOW_STYLE}"/>
      <ellipse id="source" cx="125" cy="102.5" rx="3.5" ry="3.5" fill="#1d4ed8" stroke="#1d4ed8" stroke-width="4" pointer-events="all"/>
      <path id="target" d="M 605.53 102.5 L 591.53 109.5 L 591.53 95.5 Z" fill="#1d4ed8" stroke="#1d4ed8" stroke-width="4" stroke-miterlimit="10" pointer-events="all"/>
    </g><g><g id="label" fill="#172554" text-anchor="middle" font-size="15px">
      <rect id="label-bg" fill="#f8fafc" stroke="none" x="279" y="79" width="91" height="19" stroke-width="0"/>
      <text x="324" y="94">Debit request</text>
    </g></g></g>
    <g data-cell-id="extra-label" id="extra"><g><text>Separate label</text></g></g>
    <g data-cell-id="vertical"><g><path id="vertical-shaft" d="M 0 0 L 0 100" fill="none" stroke="#111" transform="translate(25 16)"/></g></g>
  </g>
</svg>`;

function compile(spec: MotionSpec, version: MotionVersion = 2, page = PAGE) {
  const model = new DOMParser().parseFromString(page, "text/xml").documentElement as unknown as DomEl;
  const { compiled, errors } = compileMotion(spec, motionCells(model), undefined, version);
  expect(errors).toEqual([]);
  return { compiled: compiled!, model };
}

function render(spec: MotionSpec, svg = NATIVE, page = PAGE) {
  const { compiled, model } = compile(spec, 2, page);
  const animated = injectMotion(svg, compiled, ["flow"], { model, layers: [applyReveal] });
  assertStandaloneImages(animated);
  return new DOMParser().parseFromString(animated, "image/svg+xml");
}

const draw = { effect: "drawIn", cells: ["flow", "vertical"], duration: 1000, ease: "linear" } as const;
const erase = { effect: "erase", duration: 500, ease: "linear" } as const;
const drawBoth = { ...draw, cells: [...draw.cells] };

function maskOf(shaft: Element): string | undefined { return shaft.getAttribute("mask")?.match(/^url\(#([^)]+)\)$/)?.[1]; }
function stylesOf(svg: ReturnType<typeof render>): string {
  return Array.from(svg.getElementsByTagName("style"), (style) => style.textContent).join("\n");
}

function opacityStyle(part: Element): string | null { return (part.parentNode as Element).getAttribute("style"); }

describe("enhanced connector masks", () => {
  it("masks only the painted shafts, preserving dash and flow paint in local nondegenerate regions", () => {
    const svg = render({ loop: false, steps: [drawBoth] });
    const horizontal = svg.getElementById("flow-shaft")!;
    const vertical = svg.getElementById("vertical-shaft")!;
    const horizontalMask = svg.getElementById(maskOf(horizontal)!)!;
    const verticalMask = svg.getElementById(maskOf(vertical)!)!;
    expect(svg.getElementById("hit")?.hasAttribute("mask")).toBe(false);
    expect(horizontal.getAttribute("stroke-dasharray")).toBe("44 24");
    expect(horizontal.getAttribute("style")).toBe(FLOW_STYLE);
    expect(horizontal.hasAttribute("pathLength")).toBe(false);
    expect(vertical.getAttribute("transform")).toBe("translate(25 16)");
    expect(horizontalMask.getAttribute("id")).not.toBe(verticalMask.getAttribute("id"));
    for (const [mask, shaft] of [[horizontalMask, horizontal], [verticalMask, vertical]]) {
      expect(mask.getAttribute("maskUnits")).toBe("userSpaceOnUse");
      expect(mask.getAttribute("maskContentUnits")).toBe("userSpaceOnUse");
      expect(Number(mask.getAttribute("height"))).toBeGreaterThan(0);
      expect(Number(mask.getAttribute("width"))).toBeGreaterThan(0);
      const brush = mask.getElementsByTagName("path")[0];
      expect(brush.getAttribute("d")).toBe(shaft.getAttribute("d"));
      expect(brush.getAttribute("pathLength")).toBe("1");
    }
    expect(svg.getElementById("drawme-motion-part-1")?.tagName).toBe("g");
  });

  it("uses cumulative routed length for split shafts", () => {
    // The second span doubles back in x; endpoint distance alone would get 10:10 rather than 10:30.
    const split = NATIVE.replace('d="M 0 0 L 0 100" fill="none" stroke="#111" transform="translate(25 16)"/>',
      'd="M 0 0 L 10 0" fill="none" stroke="#111"/><path id="bend" d="M 10 0 L 20 0 L 20 10 L 10 10" fill="none" stroke="#111"/>');
    const svg = render({ steps: [drawBoth] }, split);
    const first = svg.getElementById(maskOf(svg.getElementById("vertical-shaft")!)!)!.firstChild as Element;
    const second = svg.getElementById(maskOf(svg.getElementById("bend")!)!)!.firstChild as Element;
    expect(first.getAttribute("style")).toContain("- 0) * 4)");
    expect(second.getAttribute("style")).toContain("- 0.25) * 1.3333333333333333)");
    expect(first.getAttribute("data-drawme-reveal-track")).toBe(second.getAttribute("data-drawme-reveal-track"));
  });

  it("times both markers and the complete background-and-text labels by route progress", () => {
    const svg = render({ steps: [drawBoth, { ...erase, cells: ["flow"] }] });
    expect(opacityStyle(svg.getElementById("source")!)).toContain("- 0) * 20)");
    expect(opacityStyle(svg.getElementById("target")!)).toContain("- 0.9) * 10)");
    const label = svg.getElementById("label")!;
    expect(svg.getElementById("label-bg")?.parentNode).toBe(label);
    const threshold = opacityStyle(label)?.match(/ - ([\d.]+)\) \* 5\)/)?.[1];
    expect(Number(threshold)).toBeCloseTo(0.31);
    expect(opacityStyle(svg.getElementById("extra")!)).toContain("- 0.65) * 5)");
  });

  it("gives the crosshair and ellipse of each SysML containment marker the same terminal reveal", () => {
    const page = PAGE.replace("startArrow=oval;", "startArrow=sysMLPackCont;endArrow=sysMLPackCont;");
    // Native draw.io paints each SysML containment marker as a path followed by an ellipse.
    const paint = 'fill="none" stroke="#1d4ed8" stroke-width="4" pointer-events="all"';
    const svg = NATIVE.replace(/<ellipse id="source"[^>]+\/>\s*<path id="target"[^>]+\/>/, `
      <path id="source-cross" d="M 140 20 L 140 40" ${paint}/><ellipse id="source-ring" cx="140" cy="30" rx="7.5" ry="7.5" ${paint}/>
      <path id="target-cross" d="M 620 40 L 620 20" ${paint}/><ellipse id="target-ring" cx="620" cy="30" rx="7.5" ry="7.5" ${paint}/>`);
    const animated = render({ loop: false, steps: [drawTo("flow"), { ...erase, cells: ["flow"] }] }, svg, page);
    const brush = animated.getElementsByTagName("mask")[0].getElementsByTagName("path")[0];
    const track = brush.getAttribute("data-drawme-reveal-track");
    for (const [terminal, ramp] of [["source", "- 0) * 20)"], ["target", "- 0.9) * 10)"]]) {
      for (const part of ["cross", "ring"]) {
        const marker = animated.getElementById(`${terminal}-${part}`)!;
        expect(opacityStyle(marker)).toContain(ramp);
        expect((marker.parentNode as Element).getAttribute("data-drawme-reveal-track")).toBe(track);
      }
    }
  });

  it("hides a detached label when a later opacity exit hides its connector", () => {
    const svg = render({ loop: false, steps: [drawBoth, { effect: "fadeOut", cells: ["flow"], duration: 500 }] });
    const labelProgress = svg.getElementById("extra")?.parentNode as Element;
    const alpha = labelProgress.parentNode as Element;
    expect(alpha.getAttribute("style")).toBe("opacity: var(--drawme-connector-label-alpha);");
    const id = alpha.getAttribute("data-drawme-reveal-track");
    expect(stylesOf(svg)).toContain(`[data-drawme-reveal-track="${id}"] { --drawme-connector-label-alpha: 0; }`);
  });

  it("keeps static final masks and decorations under reduced motion, stopping only native flow", () => {
    const svg = render({ steps: [drawBoth, { ...erase, cells: ["flow"] }] });
    const css = stylesOf(svg);
    const brush = (id: string) => svg.getElementById(maskOf(svg.getElementById(id)!)!)!.getElementsByTagName("path")[0];
    const track = (id: string) => `[data-drawme-reveal-track="${brush(id).getAttribute("data-drawme-reveal-track")}"]`;
    expect(css).toContain(`${track("flow-shaft")} { --drawme-connector-reveal: 0; }`);
    expect(css).toContain(`${track("vertical-shaft")} { --drawme-connector-reveal: 1; }`);
    expect(css).toContain(`@media (prefers-reduced-motion: no-preference) {\n  ${track("flow-shaft")} { animation:`);
    expect(css).toContain("[data-drawme-native-flow] { animation: none !important; }");
    expect(css).not.toContain('g[data-cell-id="flow"] *');
  });

  it("fails a missing or degenerate painted route instead of fading unsupported geometry", () => {
    expect(() => render({ steps: [drawBoth] }, NATIVE.replace('id="vertical-shaft" d="M 0 0 L 0 100" fill="none" stroke="#111"',
      'id="vertical-shaft" d="M 0 0 L 0 100" fill="none" stroke="transparent"'))).toThrow("connector 'vertical' has no painted line path");
    expect(() => render({ steps: [drawBoth] }, NATIVE.replace("M 0 0 L 0 100", "M 0 0 L 0 0")))
      .toThrow("connector 'vertical' has no measurable painted shaft");
  });

  it("keeps only one mask per shaft across draw, erase and shared-boundary redraw", () => {
    const svg = render({ loop: false, steps: [drawBoth, { ...erase, cells: ["flow"] }, drawTo("flow")] });
    expect(svg.getElementsByTagName("mask")).toHaveLength(2);
    const css = stylesOf(svg);
    expect(css.match(/60% \{ --drawme-connector-reveal: 0; animation-timing-function: linear; \}/g)).toHaveLength(1);
  });
});

function drawTo(id: string) { return { ...draw, cells: [id] }; }

describe("connector progress sampling", () => {
  it("uses staggered starts and the named browser curve over the full enhanced window", () => {
    const { compiled: { timeline } } = compile({ loop: false, steps: [{ ...drawBoth, stagger: 250, ease: "easeIn" }] });
    expect(revealAt(timeline, "vertical", 200)).toBe(0);
    expect(revealAt(timeline, "vertical", 750)).toBeCloseTo(0.13487, 5);
    expect(revealAt(timeline, "vertical", 1250)).toBe(1);
    expect(revealAt(timeline, "untouched", 1250)).toBe(1);
  });

  it("retracts across the same route, can stay erased, and restores a regular re-entry", () => {
    const { compiled: { timeline } } = compile({ loop: false, steps: [
      { ...erase, cells: ["flow"] }, { effect: "wait", duration: 250 }, { effect: "fadeIn", cells: ["flow"], duration: 500 },
    ] });
    expect(revealAt(timeline, "flow", 0)).toBe(1);
    expect(revealAt(timeline, "flow", 250)).toBe(0.5);
    expect(revealAt(timeline, "flow", 700)).toBe(0);
    expect(revealAt(timeline, "flow", 750)).toBe(1);
  });

  it("re-arms the mask while the edge is hidden, so the loop reset only fades visible paint", () => {
    const spec = { hold: 800, loopFade: 200, steps: [drawTo("vertical")] };
    const { compiled: { timeline } } = compile(spec);
    expect(revealAt(timeline, "vertical", 1600)).toBe(1);
    expect(opacityAt(timeline, "vertical", 1700)).toBeCloseTo(0.5);
    expect(revealAt(timeline, "vertical", 1700)).toBe(1);
    expect(revealAt(timeline, "vertical", 1800)).toBe(0);
    const erased = compile({ ...spec, steps: [{ ...erase, cells: ["vertical"] }] }).compiled.timeline;
    expect(revealAt(erased, "vertical", 1099)).toBe(0);
    expect(revealAt(erased, "vertical", 1100)).toBe(1);
    expect(opacityAt(erased, "vertical", 1200)).toBeCloseTo(0.5);
    const immediateFade = compile({ hold: 200, loopFade: 200, steps: [{ ...erase, cells: ["vertical"] }] }).compiled.timeline;
    expect(revealAt(immediateFade, "vertical", immediateFade.sequenceMs)).toBe(0);
    const disabled = compile({ ...spec, loopFade: 0 }).compiled.timeline;
    expect(revealAt(disabled, "vertical", 1800)).toBe(1);
  });

  it("samples the original 80% legacy draw window without applying enhanced masks", () => {
    const { compiled, model } = compile({ loop: false, steps: [{ effect: "drawIn", cells: ["vertical"], duration: 1000 }] }, 1);
    expect(revealAt(compiled.timeline, "vertical", 400)).toBeCloseTo(0.5);
    expect(revealAt(compiled.timeline, "vertical", 800)).toBe(1);
    const legacy = injectMotion(NATIVE, compiled, [], { model, layers: [applyReveal] });
    expect(legacy).toContain('pathLength="1" data-drawme-line="1"');
    expect(legacy).toBe(injectMotion(NATIVE, compiled));
  });
});
