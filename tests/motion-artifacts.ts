import { DOMParser, type Element } from "@xmldom/xmldom";
import { expect } from "vitest";

export const parseXml = (source: string) => new DOMParser().parseFromString(source, "text/xml");
export const elements = (node: Element | ReturnType<typeof parseXml>, tag: string) =>
  Array.from(node.getElementsByTagName(tag));

export function storedMotion(doc: ReturnType<typeof parseXml>): unknown {
  const owner = elements(doc, "*").find((element) => element.hasAttribute("drawmeMotion"));
  if (!owner) throw new Error("Document has no drawmeMotion property");
  return JSON.parse(owner.getAttribute("drawmeMotion")!);
}

export function cssText(doc: ReturnType<typeof parseXml>): string {
  return elements(doc, "style").map((style) => style.textContent).join("\n");
}

const reducedQuery = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g;
const normalMotionQuery = /@media\s*\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g;
export const reducedCss = (css: string) => [...css.matchAll(reducedQuery)].map((match) => match[1]).join("\n");

function rules(css: string) {
  return Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g), ([, selector, body]) => ({ selector: selector.trim(), body: body.trim() }));
}

function property(body: string, name: string) {
  return body.split(";").map((decl) => decl.trim()).find((decl) => decl.startsWith(`${name}:`))?.slice(name.length + 1).trim();
}

function readTrack(css: string, selectors: string[], name: string, bindings = css) {
  const rule = rules(bindings).find(({ selector, body }) => selectors.includes(selector) && property(body, "animation"));
  const animations = property(rule?.body ?? "", "animation") ?? "";
  for (const [, track, body] of css.matchAll(/@keyframes\s+([^\s{]+)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
    const animation = animations.split(",").find((candidate) => candidate.trim().split(/\s+/).includes(track));
    if (!animation) continue;
    const duration = /(?:^|\s)([\d.]+)(ms|s)(?=\s|$)/.exec(animation);
    if (!duration) continue;
    const ms = Number(duration[1]) * (duration[2] === "s" ? 1000 : 1);
    const points = rules(body).flatMap(({ selector, body: frame }) => {
      const value = property(frame, name);
      if (value === undefined) return [];
      return selector.split(",").map((token) => {
        const pct = token.trim() === "from" ? 0 : token.trim() === "to" ? 100 : Number.parseFloat(token);
        return { ms: Math.round(ms * pct) / 100, value, ease: property(frame, "animation-timing-function") };
      });
    });
    if (points.length) return { points, ms, infinite: /\binfinite\b/.test(animation) };
  }
  throw new Error(`Missing SVG ${name} animation for ${selectors.join(" or ")}`);
}

/** Read emitted CSS keyframes, not the DrawMe schedule that generated them. */
export function cellTrack(css: string, cell: string, name: string, descendant = "") {
  const selectors = [`g[data-cell-id="${cell}"]${descendant}`, `g[data-cell-id='${cell}']${descendant}`];
  return readTrack(css.replace(reducedQuery, ""), selectors, name);
}

export function shaftRevealTracks(svg: ReturnType<typeof parseXml>, css: string, connector: string) {
  const group = elements(svg, "g").find((el) => el.getAttribute("data-cell-id") === connector);
  if (!group) throw new Error(`Missing rendered connector ${connector}`);
  const shafts = elements(group, "path").filter((path) =>
    path.getAttribute("fill") === "none" && path.hasAttribute("stroke") && path.getAttribute("stroke") !== "none");
  expect(shafts.length, `${connector} has a painted shaft`).toBeGreaterThan(0);
  const normal = [...css.matchAll(normalMotionQuery)].map((match) => match[1]).join("\n");
  return shafts.map((shaft) => {
    const maskId = /^url\(#([^\s)]+)\)$/.exec(shaft.getAttribute("mask") ?? "")?.[1];
    const mask = elements(svg, "mask").find((el) => el.getAttribute("id") === maskId);
    if (!mask) throw new Error(`Missing reveal mask for ${connector}'s painted shaft`);
    const brush = elements(mask, "path").find((el) => el.hasAttribute("data-drawme-reveal-track"));
    const selector = `[data-drawme-reveal-track="${brush?.getAttribute("data-drawme-reveal-track")}"]`;
    const progress = "--drawme-connector-reveal";
    expect(brush?.getAttribute("style"), `${connector} mask uses the reveal progress`).toContain(`var(${progress})`);
    const reduced = rules(css.replace(normalMotionQuery, "")).filter((rule) => rule.selector === selector);
    const fallback = reduced.map(({ body }) => property(body, progress)).filter((value) => value !== undefined).at(-1);
    const reducedAnimation = reduced.map(({ body }) => property(body, "animation")).filter((value) => value !== undefined).at(-1);
    return { ...readTrack(css, [selector], progress, normal), fallback, reducedAnimation };
  });
}

export function cellReduced(css: string, cell: string, name: string, descendant = "") {
  const selectors = [`g[data-cell-id="${cell}"]${descendant}`, `g[data-cell-id='${cell}']${descendant}`];
  const rule = rules(reducedCss(css)).find(({ selector }) => selectors.includes(selector));
  return property(rule?.body ?? "", name);
}

function checkChainMovement(svg: ReturnType<typeof parseXml>, once: boolean) {
  const dots = elements(svg, "circle").filter((circle) => elements(circle, "animateMotion").length > 0);
  expect(dots, "one physical circle carries all three hops").toHaveLength(1);
  const [dot] = dots;
  const motion = elements(dot, "animateMotion");
  expect(elements(svg, "animateMotion")).toHaveLength(motion.length);
  const base = [Number(dot.getAttribute("cx")), Number(dot.getAttribute("cy"))];
  const legs = motion.map((segment) => {
    expect(segment.getAttribute("calcMode")).toBe("spline");
    expect(segment.getAttribute("repeatCount")).toBe(once ? "1" : "indefinite");
    expect(segment.getAttribute("additive")).toBe("sum");
    const path = segment.getAttribute("path") ?? "";
    expect(path).toMatch(/^M [\d. -]+ L [\d. -]+$/);
    const [x, y, u, v] = path.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    const times = segment.getAttribute("keyTimes")!.split(";").map(Number);
    const progress = segment.getAttribute("keyPoints")!.split(";").map(Number);
    const from = progress.lastIndexOf(0), to = progress.indexOf(1);
    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeGreaterThan(from);
    return { start: times[from], end: times[to], offset: [x, y], delta: [u - x, v - y] };
  }).sort((a, b) => a.start - b.start);

  const points = [base];
  for (const [i, leg] of legs.entries()) {
    expect(leg.offset).toEqual([0, 0]); // Each active segment adds its displacement to the same circle.
    if (i > 0) expect(leg.start).toBeCloseTo(legs[i - 1].end, 9);
    points.push(points.at(-1)!.map((value, axis) => value + leg.delta[axis]));
  }
  // Published SVG positions include the export's 40px margin on both axes.
  expect(points).toEqual([[140, 160], [280, 160], [340, 160], [480, 160], [540, 160], [680, 160]]);
}

export function checkEditedJourneySvg(svg: ReturnType<typeof parseXml>, once = false) {
  const css = cssText(svg);
  const cdn = cellTrack(css, "b", "opacity");
  expect(cdn).toMatchObject({ ms: once ? 3300 : 4900, infinite: !once });
  expect(cdn.points).toEqual(expect.arrayContaining([
    expect.objectContaining({ ms: 1100, value: "0" }), // starts 200ms before the shaft arrives
    expect.objectContaining({ ms: 1600, value: "1" }),
    ...(once ? [] : [expect.objectContaining({ ms: 4700, value: "1" })]),
  ]));
  expect(cdn.points.at(-1)?.value).toBe(once ? "1" : "0");
  const translation = cellTrack(css, "b", "transform");
  expect(translation.points).toEqual(expect.arrayContaining([expect.objectContaining({ value: expect.stringMatching(/78px/) })]));
  expect(cellReduced(css, "b", "opacity")).toMatch(/^1\s*!important$/);
  expect(reducedCss(css)).toMatch(/display:\s*none\s*!important/);
  expect(elements(svg, "mask").length).toBeGreaterThan(0);
  expect(elements(svg, "script")).toHaveLength(0);
  checkChainMovement(svg, once);
}
