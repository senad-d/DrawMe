import { DOMParser, type Element } from "@xmldom/xmldom";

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
export const reducedCss = (css: string) => [...css.matchAll(reducedQuery)].map((match) => match[1]).join("\n");

function rules(css: string) {
  return Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g), ([, selector, body]) => ({ selector: selector.trim(), body: body.trim() }));
}

function property(body: string, name: string) {
  return body.split(";").map((decl) => decl.trim()).find((decl) => decl.startsWith(`${name}:`))?.slice(name.length + 1).trim();
}

/** Read emitted CSS keyframes, not the DrawMe schedule that generated them. */
export function cellTrack(css: string, cell: string, name: string, descendant = "") {
  const plain = css.replace(reducedQuery, "");
  const selectors = [`g[data-cell-id="${cell}"]${descendant}`, `g[data-cell-id='${cell}']${descendant}`];
  const rule = rules(plain).find(({ selector }) => selectors.includes(selector));
  const animations = property(rule?.body ?? "", "animation") ?? "";
  for (const [, track, body] of plain.matchAll(/@keyframes\s+([^\s{]+)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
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
  throw new Error(`Missing SVG ${name} animation for ${cell}${descendant}`);
}

export function cellReduced(css: string, cell: string, name: string, descendant = "") {
  const selectors = [`g[data-cell-id="${cell}"]${descendant}`, `g[data-cell-id='${cell}']${descendant}`];
  const rule = rules(reducedCss(css)).find(({ selector }) => selectors.includes(selector));
  return property(rule?.body ?? "", name);
}
