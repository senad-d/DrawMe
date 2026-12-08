import { DOMParser } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";
import { attr, elemChildren, type DomEl } from "../src/dom";
import { compileMotion, easedFraction, injectMotion, motionCells, themeAccent } from "../src/motion";
import { applyTravel, travelDots } from "../src/motion-travel";
import type { MotionSpec, MotionStep, MotionVersion } from "../src/motion-contract";
import { assertStandaloneImages, walkElements } from "../src/svg-helpers";

function xml(svg: string): DomEl {
  return new DOMParser().parseFromString(svg, "application/xml").documentElement as unknown as DomEl;
}

function model(background = "#0b1220", grouped = false): DomEl {
  const parent = grouped ? "moving" : "1";
  return xml(`<mxGraphModel background="${background}"><root>
    <mxCell id="0"/><mxCell id="1" parent="0"/>
    ${grouped ? '<mxCell id="moving" vertex="1" parent="1" style="group;"/>' : ""}
    <mxCell id="a" vertex="1" parent="${parent}"/>
    <mxCell id="b" vertex="1" parent="${parent}"/>
    <mxCell id="c" vertex="1" parent="${parent}"/>
    <mxCell id="d" vertex="1" parent="${parent}"/>
    <mxCell id="ab" edge="1" parent="${parent}" source="a" target="b"/>
    <mxCell id="cb" edge="1" parent="${parent}" source="c" target="b" style="startArrow=classic;endArrow=none;"/>
    <mxCell id="cd" edge="1" parent="${parent}" source="c" target="d"/>
  </root></mxGraphModel>`);
}

// Draw.io's line, transparent hit path, marker and label layout, with explicit
// nested transforms on the three shafts to make different port spaces observable.
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 200"><defs/>
  <g transform="translate(40 40)">
    <g data-cell-id="a"><rect width="10" height="10"/></g>
    <g data-cell-id="b"><rect x="55" y="23" width="75" height="30"/></g>
    <g data-cell-id="c" transform="translate(150 90)"><rect width="50" height="20"/></g>
    <g data-cell-id="d"><rect x="230" y="94" width="30" height="20"/></g>
    <g data-cell-id="ab"><g transform="translate(2 -3)" stroke="#60a5fa" stroke-width="2">
      <path d="M 10 20 L 50 30" fill="none" stroke="transparent" pointer-events="all"/>
      <path d="M 10 20 L 30 20 Q 40 20 40 30 L 50 30" fill="none" pointer-events="stroke"/>
      <path d="M 58 30 L 50 33 L 50 27 Z" fill="#60a5fa" pointer-events="all"/>
    </g><g><switch><text>POST /login</text></switch></g></g>
    <g data-cell-id="cb" transform="translate(130 50)">
      <g transform="scale(2 2)" style="stroke-width:3px;stroke:#60a5fa;">
        <path d="M 24 20 L 20 17 L 20 23 Z" fill="#60a5fa" pointer-events="all"/>
        <path d="M 20 20 C 9 10 6 8 0 0" fill="none" pointer-events="stroke"/>
      </g>
    </g>
    <g data-cell-id="cd" stroke="#60a5fa" stroke-width="0.6"><g transform="translate(210 90)">
      <path d="M 0 0 L 10 0" fill="none" pointer-events="stroke"/>
      <path d="M 10 0 Q 20 0 20 10" fill="none" pointer-events="stroke"/>
    </g></g>
  </g></svg>`;
const chain: MotionStep = { effect: "travel", cells: ["ab", "cb", "cd"], route: "chain", duration: 1000 };
const groupedSvg = SVG.replace('<g transform="translate(40 40)">', '<g transform="translate(40 40)"><g data-cell-id="moving">')
  .replace("</svg>", "</g></svg>");
const slide: MotionStep = { effect: "slideOut", cells: ["moving"], duration: 4500, direction: "down", distance: 80, ease: "linear" };

function compile(spec: MotionSpec, page = model(), version: MotionVersion = 2) {
  return compileMotion(spec, motionCells(page), themeAccent(page), version);
}

function render(spec: MotionSpec, page = model(), svg = SVG) {
  const { compiled, errors } = compile(spec, page);
  expect(errors).toEqual([]);
  const output = injectMotion(svg, compiled!, [], { model: page, layers: [applyTravel] });
  return { output, compiled: compiled!, elements: walkElements(xml(output)) };
}

function marked(elements: DomEl[], mark: string): DomEl[] {
  return elements.filter((element) => attr(element, `data-drawme-${mark}`) === "1");
}

function animation(element: DomEl, name: string): DomEl {
  return elemChildren(element).find((child) => attr(child, "attributeName") === name)!;
}

function series(element: DomEl, name: string): number[] {
  return (attr(element, name) ?? "").split(";").map(Number);
}

function valueAt(track: DomEl, time: number): number {
  const times = series(track, "keyTimes"), values = series(track, "values");
  const i = times.findIndex((t) => t > time) - 1;
  if (i < 0) return values.at(-1)!;
  const u = (time - times[i]) / (times[i + 1] - times[i]);
  return values[i] + u * (values[i + 1] - values[i]);
}

describe("enhanced travel samples", () => {
  it("allocates equal chain slots, bridges internal ports and samples a start-arrow connector in reverse", () => {
    const spec = { loop: false, steps: [{ effect: "wait", duration: 100 } as const, chain] };
    const [dot] = travelDots(compile(spec).compiled!.timeline);
    expect(dot.legs.map(({ edgeId, nextEdgeId, reversed, ease }) => [edgeId, nextEdgeId, reversed, ease])).toEqual([
      ["ab", "cb", false, "easeInOut"], ["cb", "cd", true, "easeInOut"], ["cd", null, false, "easeInOut"],
    ]);
    expect(dot.legs.map(({ start }) => start)).toEqual([100, dot.legs[0].bridgeEnd, dot.legs[1].bridgeEnd]);
    expect(dot.legs[0].arrival).toBeCloseTo(364, 8);
    expect(dot.legs[0].bridgeEnd).toBeCloseTo(100 + 880 / 3, 8);
    expect(dot.legs[0].pulseEnd).toBeCloseTo(484, 8);
    expect(dot.legs[2]).toMatchObject({ arrival: 980, bridgeEnd: 980, pulseEnd: 1100 });
  });

  it("fits equally long train trips inside their step, reserving at most 150 ms for the last pulse", () => {
    const spec: MotionSpec = { steps: [{ effect: "travel", cells: ["ab"], dots: 3, duration: 2000, delay: 50 }] };
    const legs = travelDots(compile(spec).compiled!.timeline).map((dot) => dot.legs[0]);
    expect(legs.map(({ start }) => start)).toEqual([50, 327.5, 605]);
    expect(legs.map(({ arrival, start }) => arrival - start)).toEqual([1295, 1295, 1295]);
    expect(legs.map(({ pulseEnd }) => pulseEnd)).toEqual([1495, 1772.5, 2050]);
  });

  it("uses stagger for independent connectors but retains the original full linear trip in a legacy timeline", () => {
    const steps: MotionStep[] = [{ effect: "travel", cells: ["ab", "cb"], stagger: 123, duration: 1000 }];
    const enhanced = travelDots(compile({ steps }).compiled!.timeline).map((dot) => dot.legs[0]);
    const legacy = travelDots(compile({ steps }, model(), 1).compiled!.timeline).map((dot) => dot.legs[0]);
    expect(enhanced[1]).toMatchObject({ edgeId: "cb", reversed: true, start: 123, arrival: 1003, pulseEnd: 1123 });
    expect(legacy[1]).toMatchObject({ edgeId: "cb", reversed: false, start: 123, arrival: 1123, pulseEnd: 1123, ease: "linear" });
  });
});

describe("enhanced SVG travel layer", () => {
  it("projects actual painted curves and both internal bridges into one continuous physical dot", () => {
    const { elements, output, compiled } = render({ loop: false, steps: [chain] });
    const dots = marked(elements, "dot");
    expect(dots).toHaveLength(1);
    const [dot] = dots;
    expect([attr(dot, "cx"), attr(dot, "cy"), attr(dot, "r"), attr(dot, "stroke")]).toEqual(["52", "57", "4", "#0b1220"]);
    const moves = elemChildren(dot).filter((child) => child.tagName === "animateMotion");
    expect(moves.map((move) => attr(move, "path"))).toEqual([
      "M 0 0 L 20 0 Q 30 0 30 10 L 40 10", "M 0 0 L 78 23", "M 40 40 C 18 20 12 16 0 0",
      "M 0 0 L 40 0", "M 0 0 L 10 0 L 10 0 Q 20 0 20 10",
    ]);
    const leg = travelDots(compiled.timeline)[0].legs[0];
    expect(series(moves[0], "keyTimes")).toEqual([0, leg.arrival / 1000, 1]);
    expect(series(moves[1], "keyTimes")).toEqual([0, leg.arrival / 1000, leg.bridgeEnd / 1000, 1]);
    expect(series(moves[2], "keyPoints")).toEqual([1, 1, 0, 0]);
    expect(moves.map((move) => attr(move, "additive"))).toEqual(Array(5).fill("sum"));
    expect(moves.every((move) => attr(move, "repeatCount") === "1")).toBe(true);
    const opacity = animation(dot, "opacity");
    expect(valueAt(opacity, leg.arrival / 1000)).toBe(1);
    expect(valueAt(opacity, leg.bridgeEnd / 1000)).toBe(1);
    expect(valueAt(opacity, 0.88)).toBe(0);
    const radius = animation(dot, "r");
    expect(valueAt(radius, leg.arrival / 1000)).toBe(4);
    expect(valueAt(radius, leg.bridgeEnd / 1000)).toBe(10);
    expect(series(radius, "values").at(-1)).toBe(2);
    expect(() => assertStandaloneImages(output)).not.toThrow();
  });

  it("places independent dots in the shaft's moving cell space without applying parent offsets twice", () => {
    const { elements } = render({ loop: false, steps: [
      slide, { effect: "travel", cells: ["ab"], duration: 2500, delay: -4000, ease: "linear" },
    ] }, model(undefined, true), groupedSvg);
    const [dot] = marked(elements, "dot");
    const parent = elements.find((el) => attr(el, "data-cell-id") === "moving")!;
    const edge = elemChildren(parent).find((el) => attr(el, "data-cell-id") === "ab")!;
    expect(walkElements(edge)).toContain(dot);
    expect([attr(dot, "cx"), attr(dot, "cy")]).toEqual(["12", "17"]);
    expect(attr(elemChildren(dot)[0], "path")).toBe("M 0 0 L 20 0 Q 30 0 30 10 L 40 10");
  });

  it("rejects chains through a moving group during travel but accepts a chain after that group has settled", () => {
    const page = model(undefined, true);
    const spec = { loop: false, steps: [slide, { ...chain, delay: -4000 }] };
    const { compiled, errors } = compile(spec, page);
    expect(errors).toEqual([]);
    expect(() => injectMotion(groupedSvg, compiled!, [], { model: page, layers: [applyTravel] }))
      .toThrow("connector 'ab' cannot carry a travel chain through moving cell 'moving'");

    const settled = render({ loop: false, steps: [{ ...slide, effect: "slideIn" }, chain] }, page, groupedSvg);
    const [dot] = marked(settled.elements, "dot");
    expect([attr(dot, "cx"), attr(dot, "cy")]).toEqual(["52", "57"]);
  });

  it("rejects root-space chains when a group animation overrides an authored port transform", () => {
    const page = model(undefined, true);
    const svg = groupedSvg.replace('data-cell-id="moving"', 'data-cell-id="moving" transform="translate(7 5)"');
    const { compiled } = compile({ loop: false, steps: [{ ...slide, effect: "slideIn" }, chain] }, page);
    expect(() => injectMotion(svg, compiled!, [], { model: page, layers: [applyTravel] }))
      .toThrow("use independent travel or keep that group's coordinate space stationary");
  });

  it("keeps arc geometry and reverses the arc sweep under a reflected transform", () => {
    const svg = SVG.replace("translate(2 -3)", "translate(2 -3) scale(-1 2)")
      .replace("M 10 20 L 30 20 Q 40 20 40 30 L 50 30", "m 10 20 h 10 v 8 a 5 8 0 0 1 15 6");
    const { elements } = render({ steps: [{ effect: "travel", cells: ["ab"] }] }, model(), svg);
    expect(attr(elements.find((el) => el.tagName === "animateMotion")!, "path"))
      .toBe("M 0 0 L -10 0 L -10 16 A 16 5 90 0 0 -25 28");
  });

  it("changes progress with the requested curve without moving the timeline endpoints", () => {
    const step: MotionStep = { effect: "travel", cells: ["ab"], duration: 800, ease: "easeIn" };
    const motion = (spec: MotionStep) => render({ steps: [spec] }).elements.find((el) => el.tagName === "animateMotion")!;
    const eased = motion(step), linear = motion({ ...step, ease: "linear" });
    for (const attrName of ["path", "dur", "keyTimes", "keyPoints"]) expect(attr(eased, attrName)).toBe(attr(linear, attrName));
    expect(attr(eased, "keySplines")?.split(";")[0]).toBe("0.55 0 1 0.45");
    expect(attr(linear, "keySplines")?.split(";")[0]).toBe("0 0 1 1");
    expect(easedFraction("easeIn", 0.5)).toBeLessThan(easedFraction("linear", 0.5));
  });

  it("renders a simultaneously spaced looping train and merges overlapping arrival cues by maximum opacity", () => {
    const { elements, output, compiled } = render({ loop: true, hold: 300, steps: [{ effect: "travel", cells: ["cb"], dots: 8, duration: 800 }] }, model("#fafafa"));
    const dots = marked(elements, "dot");
    const halos = marked(elements, "arrival");
    const legs = travelDots(compiled.timeline).map((dot) => dot.legs[0]);
    expect(dots).toHaveLength(8);
    expect(new Set(dots.map((dot) => attr(dot, "stroke")))).toEqual(new Set(["#fafafa"]));
    expect(dots.every((dot) => valueAt(animation(dot, "opacity"), 330 / 1100) === 1)).toBe(true);
    const launches = dots.map((dot) => series(elemChildren(dot)[0], "keyTimes")[1]);
    expect(launches.slice(1)).toEqual(legs.slice(1).map(({ start }) => start / 1100));
    expect(halos).toHaveLength(1);
    const target = elements.find((element) => attr(element, "data-cell-id") === "c")!;
    expect(elemChildren(target)).toContain(halos[0]);
    const pulse = animation(halos[0], "opacity");
    expect(attr(pulse, "repeatCount")).toBe("indefinite");
    expect(Math.max(...series(pulse, "values"))).toBeCloseTo(0.85, 10);
    const time = legs[1].arrival + 20;
    const triangle = ({ arrival, pulseEnd }: typeof legs[number]) => {
      const u = (time - arrival) / (pulseEnd - arrival);
      return 0.85 * Math.max(0, Math.min(u / 0.35, (1 - u) / 0.65));
    };
    expect(valueAt(pulse, time / 1100)).toBeCloseTo(Math.max(...legs.map(triangle)), 9);
    expect(valueAt(pulse, 0.82)).toBe(0);
    expect(output).toContain("@media (prefers-reduced-motion: reduce) { [data-drawme-dot], [data-drawme-arrival] { display: none !important; } }");
  });

  it("omits hidden-receiver pulses and never adds a transform animation to a receiver", () => {
    const { elements, compiled } = render({ loop: false, steps: [
      { effect: "highlight", cells: ["b"], sustain: true },
      { effect: "fadeOut", cells: ["c"], duration: 100 },
      chain, { effect: "release", cells: ["b"] },
    ] });
    expect(marked(elements, "dot")).toHaveLength(1);
    const hiddenArrival = travelDots(compiled.timeline)[0].legs[1];
    expect(hiddenArrival.pulseEnd).toBe(hiddenArrival.arrival);
    const arrivals = elements.filter((el) => attr(el, "data-cell-id") !== null && marked(elemChildren(el), "arrival").length > 0);
    expect(arrivals.map((el) => attr(el, "data-cell-id"))).toEqual(["b", "d"]);
    expect(marked(elements, "arrival").every((el) => attr(el, "transform") === null && attr(el, "aria-hidden") === "true")).toBe(true);
  });

  it("coalesces exact keyTimes ties without discarding distinct sub-millisecond offsets", () => {
    const { elements, compiled } = render({ loop: false, steps: [{ ...chain, duration: 0.004 }, { effect: "wait", duration: 60_000 }] });
    const dot = marked(elements, "dot")[0];
    for (const track of elemChildren(dot)) {
      const times = series(track, "keyTimes");
      expect(times[0]).toBe(0);
      expect(times.at(-1)).toBe(1);
      expect(times.slice(1).every((time, i) => time > times[i])).toBe(true);
      if (attr(track, "calcMode") === "spline") expect(attr(track, "keySplines")?.split(";")).toHaveLength(times.length - 1);
    }
    const start = elemChildren(dot)[0];
    expect(series(start, "keyTimes")[1]).toBe(travelDots(compiled.timeline)[0].legs[0].arrival / compiled.durationMs);
  });

  it("uses a white ring only when the page does not supply a supported opaque color", () => {
    const spec: MotionSpec = { steps: [{ effect: "travel", cells: ["ab"] }] };
    const outline = (background: string) => attr(marked(render(spec, model(background)).elements, "dot")[0], "stroke");
    expect(outline("#abcF")).toBe("#abc");
    expect(outline("#13bc7077")).toBe("#ffffff");
    expect(outline("none")).toBe("#ffffff");
  });

  it("refuses an invalid chain or an unrenderable shaft with the connector id", () => {
    const result = compile({ steps: [{ ...chain, cells: ["ab", "cd"] }] });
    expect(result.errors).toContainEqual(expect.stringContaining("'cd' breaks the chain"));
    expect(result.compiled).toBeNull();
    const invalid = SVG.replace("M 10 20 L 30 20 Q 40 20 40 30 L 50 30", "M 0 0 L 10 0 M 20 0 L 30 0");
    const compiled = compile({ steps: [chain] }).compiled!;
    expect(() => injectMotion(invalid, compiled, [], { model: model(), layers: [applyTravel] })).toThrow("connector 'ab' cannot carry a travelling dot");
  });
});
