import { DOMParser } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";
import type { DomEl } from "../src/dom";
import { assertStandaloneImages, cssString, walkElements } from "../src/svg-helpers";
import { padSvg, pinAuthoredColors, resolveLightDark } from "../src/svgexport";

const LOGO = "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%3E%3Crect%20width='1'%20height='1'/%3E%3C/svg%3E";
const svgWith = (content: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:link="http://www.w3.org/1999/xlink">${content}</svg>`;
const xhtmlWith = (content: string) =>
  `<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">${content}</div></foreignObject>`;
const UNRESOLVED = /unresolved.*image.*re-embed/i;

describe("shared SVG helpers", () => {
  it("quotes cell IDs with CSS escapes for quotes, backslashes and control characters", () => {
    expect(cssString('cell"\\\t\n\r\u007fé')).toBe(String.raw`"cell\"\\\9 \a \d \7f é"`);
  });

  it("walks elements only in root-inclusive preorder", () => {
    const doc = new DOMParser().parseFromString("<svg>text<defs><!-- comment --><mask/></defs><g><path/><rect/></g></svg>", "image/svg+xml");
    expect(walkElements(doc.documentElement as unknown as DomEl).map((element) => element.tagName))
      .toEqual(["svg", "defs", "mask", "g", "path", "rect"]);
  });
});

describe("standalone animated SVG resources", () => {
  it("accepts embedded images and fragment references without treating navigation or text as a load", () => {
    const svg = svgWith(`
      <defs><image id="logo" href="${LOGO}"/></defs>
      <use href="#logo"/>
      <image href="${LOGO}" link:href="shadowed.png"/>
      <a href="file:///local/manual.html"><text>url(reference.png)</text></a>
      <style>/* url(comment.png) */ text::before { content: 'url(literal.png)' }</style>
      ${xhtmlWith(`<picture><source srcset="${LOGO} 2x"/><img src="${LOGO}" srcset="${LOGO}, ${LOGO} 2x"/></picture>`)}
      <rect style="fill: url( #logo );"/>
    `);
    expect(() => assertStandaloneImages(svg)).not.toThrow();
  });

  it("rejects SVG image dependencies in href and namespaced XLink href", () => {
    for (const reference of ['href="file:///private/logo.svg"', 'link:href="logo.png"', 'href="/local/logo.png"']) {
      expect(() => assertStandaloneImages(svgWith(`<image ${reference}/>`))).toThrow(UNRESOLVED);
    }
  });

  it("rejects local XHTML img src and img/source responsive candidates even after embedded data", () => {
    for (const image of [
      '<img src="images/logo.png"/>',
      `<img src="${LOGO}" srcset="${LOGO} 1x, images/logo.png 2x"/>`,
      `<picture><source srcset="${LOGO}, file:///local/logo.png 2x"/><img src="${LOGO}"/></picture>`,
    ]) {
      expect(() => assertStandaloneImages(svgWith(xhtmlWith(image)))).toThrow(UNRESOLVED);
    }
  });

  it("rejects CSS image URLs in stylesheets, inline styles and SVG presentation attributes", () => {
    for (const content of [
      `<style><![CDATA[.logo { background-image: url('art/logo (2x).png'); }]]></style>`,
      String.raw`<rect style="background: u\72l(\66 ile:///local/logo.png);"/>`,
      '<rect style="background: image-set(&quot;images/logo.png&quot; 2x);"/>',
      `<rect fill="url(/local/pattern.svg#fill)"/>`,
    ]) {
      expect(() => assertStandaloneImages(svgWith(content))).toThrow(UNRESOLVED);
    }
  });
});

describe("SVG color pinning", () => {
  it("resolves light-dark() to the authored color, including nested functions", () => {
    expect(resolveLightDark("fill: light-dark(rgb(1, 2, 3), rgb(4, 5, 6)); stroke: #000;")).toBe(
      "fill: rgb(1, 2, 3); stroke: #000;",
    );
    expect(resolveLightDark("--bg: light-dark(#ffffff, var(--ge-dark-color, #121212));")).toBe("--bg: #ffffff;");
    expect(resolveLightDark("color: light-dark(light-dark(#111, #222), #333)")).toBe("color: #111");
    expect(resolveLightDark("no adaptive colors")).toBe("no adaptive colors");
    expect(resolveLightDark("broken: light-dark(#fff, #000")).toBe("broken: light-dark(#fff, #000");
  });

  it("pins style attributes, style sheets, and the root color scheme", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" style="background-color: light-dark(#0B1220, #121212); color-scheme: light dark;" content="light-dark(kept)">
  <style type="text/css">@supports (color: light-dark(#000, #fff)) { #s { --ge-adaptive-bg: light-dark(#ffffff, var(--ge-dark-color, #121212)); } }</style>
  <rect style="fill: light-dark(rgb(15, 30, 61), rgb(200, 210, 230));"/>
  <foreignObject><div xmlns="http://www.w3.org/1999/xhtml" style="color: light-dark(#DBEAFE, #1e293b);">Label</div></foreignObject>
</svg>`;
    const pinned = pinAuthoredColors(svg);
    expect(pinned).not.toMatch(/style="[^"]*light-dark/);
    expect(pinned).toContain('style="background-color: #0B1220; color-scheme: light;"');
    expect(pinned).toContain("--ge-adaptive-bg: #ffffff;");
    expect(pinned).toContain("fill: rgb(15, 30, 61);");
    expect(pinned).toContain("color: #DBEAFE;");
    // Non-style data (such as the embedded diagram) is untouched.
    expect(pinned).toContain('content="light-dark(kept)"');
  });

  it("resolves style CDATA and preserves incomplete adaptive functions", () => {
    expect(resolveLightDark("light-dark(rgb(1, 2, 3))")).toBe("rgb(1, 2, 3)");
    expect(resolveLightDark("light-dark(#111, #222); light-dark(#fff")).toBe("#111; light-dark(#fff");
    const svg = '<svg><style><![CDATA[rect { fill: light-dark(#111, #eee); }]]></style></svg>';
    expect(pinAuthoredColors(svg)).toContain("<![CDATA[rect { fill: #111; }]]>");
    expect(() => pinAuthoredColors('<html style="color: light-dark(#111, #eee)"/>')).toThrow("not valid SVG");
  });

  it("returns an SVG without adaptive colors unchanged", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="#fff"/></svg>';
    expect(pinAuthoredColors(svg)).toBe(svg);
  });

  it("pads a borderless SVG evenly, keeping defs and the background outside the shifted drawing", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200px" height="100px" viewBox="0 0 200 100"><defs/><rect fill="#0B1220" width="100%" height="100%" x="0" y="0"/><g><g data-cell-id="0"><rect x="0" y="0" width="200" height="100"/></g></g></svg>`;
    const padded = padSvg(svg, 40);
    expect(padded).toContain('width="280px" height="180px" viewBox="0 0 280 180"');
    expect(padded).toMatch(/<svg[^>]*><defs\/><rect fill="#0B1220" width="100%" height="100%" x="0" y="0"\/><g transform="translate\(40,40\)" data-drawme-margin="40"><g><g data-cell-id="0">/);
    expect(padSvg(svg, 0)).toBe(svg);
    expect(padSvg(svg, -1)).toBe(svg);
    expect(padSvg(svg, Number.NaN)).toBe(svg);
  });
});
