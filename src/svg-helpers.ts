import { DOMParser, NAMESPACE, type Element } from "@xmldom/xmldom";
import { type DomEl, elemChildren } from "./dom";

const XLINK_NS = "http://www.w3.org/1999/xlink";
const SVG_IMAGE_ELEMENTS = new Set(["image", "feImage", "use"]);
const SVG_URL_PROPERTIES = new Set([
  "clip-path", "cursor", "fill", "filter", "marker", "marker-end", "marker-mid", "marker-start", "mask", "mask-image", "stroke",
]);

/** Quote an arbitrary draw.io cell ID as a CSS attribute-selector string. */
export function cssString(value: string): string {
  let escaped = '"';
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (char === '"' || char === "\\") escaped += `\\${char}`;
    else if (code <= 0x1f || code === 0x7f) escaped += `\\${code.toString(16)} `;
    else escaped += char;
  }
  return `${escaped}"`;
}

/** Visit elements in document order, including the root and skipping text/comments. */
export function walkElements(root: DomEl): DomEl[] {
  const elements: DomEl[] = [];
  const pending = [root];
  while (pending.length > 0) {
    const element = pending.pop()!;
    elements.push(element);
    const children = elemChildren(element);
    for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]);
  }
  return elements;
}

function assertEmbedded(reference: string | null, location: string): void {
  const url = reference?.trim();
  if (!url || url.startsWith("#") || /^data:/i.test(url)) return;
  throw new Error(`standalone animated SVG has an unresolved image dependency (${location}); re-embed the image in draw.io and export again`);
}

function checkSrcset(value: string, location: string): void {
  // The URL token ends at whitespace, not a comma (data URLs contain commas).
  // A trailing comma, or a comma after the descriptors, starts the next candidate.
  const candidate = /[, \t\r\n\f]*([^, \t\r\n\f][^ \t\r\n\f]*)/y;
  const descriptors = /(?:\([^)]*(?:\)|$)|[^,(])*,?/y;
  for (let match = candidate.exec(value); match; match = candidate.exec(value)) {
    const url = match[1];
    let end = url.length;
    while (url[end - 1] === ",") end--;
    assertEmbedded(url.slice(0, end), location);
    if (end === url.length) {
      descriptors.lastIndex = candidate.lastIndex;
      descriptors.exec(value);
      candidate.lastIndex = descriptors.lastIndex;
    }
  }
}

const CSS_ESCAPE_BODY = String.raw`(?:[a-f0-9]{1,6}(?:\r\n|[ \t\r\n\f])?|\r\n|[\s\S])`;
const CSS_ESCAPE = new RegExp(String.raw`\\(${CSS_ESCAPE_BODY})`, "gi");
const CSS_STRING = String.raw`"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'`;

function unescapeCss(value: string): string {
  return value.replace(CSS_ESCAPE, (_whole, escaped: string) => {
    const hex = /^[a-f0-9]{1,6}/i.exec(escaped);
    if (!hex) return /^[\r\n\f]/.test(escaped) ? "" : escaped;
    const code = Number.parseInt(hex[0], 16);
    return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? "\ufffd" : String.fromCodePoint(code);
  });
}

function unquoteCss(value: string): string {
  return unescapeCss(value[0] === '"' || value[0] === "'" ? value.slice(1, -1) : value);
}

function checkCssImages(css: string | null): void {
  if (!css || !/url|image-set|\\/i.test(css)) return;
  // Skip comments and ordinary strings; only URL functions and image-set's
  // string candidates load images. CSS escapes can occur in either name or URL.
  const tokens = new RegExp(String.raw`/\*[\s\S]*?(?:\*/|$)|(${CSS_STRING})|((?:[\w\u0080-\uFFFF-]|\\${CSS_ESCAPE_BODY})+)(\()?|[()]`, "gi");
  const urlArgument = new RegExp(String.raw`[ \t\r\n\f]*(${CSS_STRING}|(?:[^"'()\\]|\\[\s\S])+)?`, "y");
  const functions: string[] = [];
  for (let token = tokens.exec(css); token; token = tokens.exec(css)) {
    const [text, quoted, identifier, open] = token;
    if (text === ")") functions.pop();
    else if (text === "(") functions.push("");
    else if (open) {
      const name = unescapeCss(identifier).toLowerCase();
      functions.push(name);
      if (name === "url") {
        urlArgument.lastIndex = tokens.lastIndex;
        const url = urlArgument.exec(css)?.[1];
        if (url) assertEmbedded(unquoteCss(url), "CSS url()");
        tokens.lastIndex = urlArgument.lastIndex;
      }
    } else if (quoted && /^(?:-webkit-)?image-set$/.test(functions.at(-1) ?? "")) {
      assertEmbedded(unquoteCss(quoted), "CSS image-set()");
    }
  }
}

function checkElementImages(element: Element): void {
  const { localName, namespaceURI } = element;
  if (namespaceURI === NAMESPACE.SVG && localName !== null && SVG_IMAGE_ELEMENTS.has(localName)) {
    // SVG 2 href wins over the legacy XLink attribute when both are present.
    assertEmbedded(element.getAttribute("href") ?? element.getAttributeNS(XLINK_NS, "href"), `<${localName}> href`);
  }
  if (namespaceURI === NAMESPACE.HTML && (localName === "img" || localName === "source")) {
    assertEmbedded(element.getAttribute("src"), `<${localName}> src`);
    checkSrcset(element.getAttribute("srcset") ?? "", `<${localName}> srcset`);
  }
  if (namespaceURI !== NAMESPACE.SVG && namespaceURI !== NAMESPACE.HTML) return;
  checkCssImages(element.getAttribute("style"));
  if (localName === "style") checkCssImages(element.textContent);
  if (namespaceURI === NAMESPACE.SVG) {
    for (const attribute of Array.from(element.attributes)) {
      if (attribute.namespaceURI === null && SVG_URL_PROPERTIES.has(attribute.name)) checkCssImages(attribute.value);
    }
  }
}

/** Check final animated SVG image references without reading files or fetching URLs. */
export function assertStandaloneImages(svg: string): void {
  const root = new DOMParser({ onError(level) {
    if (level !== "warning") throw new Error("draw.io output is not valid SVG");
  } }).parseFromString(svg, "image/svg+xml").documentElement;
  if (root?.localName !== "svg" || root.namespaceURI !== NAMESPACE.SVG) throw new Error("draw.io output is not valid SVG");
  for (const element of walkElements(root as unknown as DomEl)) checkElementImages(element as unknown as Element);
}
