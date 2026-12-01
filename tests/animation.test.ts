import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DOMParser } from "@xmldom/xmldom";
import { analyzeDrawioAnimation, enhanceAnimatedSvg } from "../src/animation";
import { validateXml } from "../src/validate";

function source(animation: string | null, edgeStyle = ""): string {
  const root = animation === null
    ? '<mxCell id="0"/>'
    : `<UserObject label="" animation="${animation.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}" id="0"><mxCell/></UserObject>`;
  return `<mxfile><diagram name="Animated"><mxGraphModel><root>
    ${root}<mxCell id="1" parent="0"/>
    <mxCell id="a" value="A" style="opacity=80;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="80" height="40" as="geometry"/></mxCell>
    <mxCell id="b" value="B" vertex="1" parent="1"><mxGeometry x="200" y="0" width="80" height="40" as="geometry"/></mxCell>
    <mxCell id="edge" style="${edgeStyle}" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell>
  </root></mxGraphModel></diagram></mxfile>`;
}

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100">
  <defs></defs>
  <g data-cell-id="a"><rect width="80" height="40"/></g>
  <g data-cell-id="b"><rect x="200" width="80" height="40"/></g>
  <g data-cell-id="edge"><path d="M80 20 L200 20"/></g>
</svg>`;

describe("animated SVG analysis", () => {
  it("recognizes connector flow controls and a portable page sequence", () => {
    const animation = JSON.stringify({
      animation: {
        loop: false,
        steps: [
          { opacity: { cells: ["a", "b"], value: 0 } },
          { fadeIn: { cells: ["a"], delay: 400 } },
          { fadeIn: { cells: ["b"], delay: 400 } },
        ],
      },
    });
    const result = analyzeDrawioAnimation(
      source(
        animation,
        "flowAnimation=1;flowAnimationDuration=1500;flowAnimationDirection=reverse;flowAnimationTimingFunction=ease-in-out;",
      ),
    );

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.flowEdgeIds).toEqual(["edge"]);
    expect(result.sequence).toMatchObject({ enabled: true, loop: false });
    expect(result.sequence?.steps).toHaveLength(3);
    expect(result.observations).toHaveLength(2);
  });

  it("reports malformed flow controls, dangling references, and non-portable effects", () => {
    const animation = JSON.stringify({
      animation: {
        steps: [
          { fadeTo: { cells: ["missing"], value: 2, delay: -1 } },
          { highlight: { cells: ["a"] } },
        ],
      },
    });
    const result = analyzeDrawioAnimation(
      source(animation, "flowAnimation=1;flowAnimationDuration=fast;flowAnimationDirection=sideways;"),
    );

    expect(result.errors).toContain(
      "edge 'edge' has invalid flowAnimationDuration 'fast' (expected a positive millisecond value)",
    );
    expect(result.errors).toContain("edge 'edge' has invalid flowAnimationDirection 'sideways'");
    expect(result.errors).toContain("page animation step 1 action 'fadeTo' references missing cell 'missing'");
    expect(result.errors).toContain("page animation step 1 action 'fadeTo' needs value between 0 and 1");
    expect(result.errors).toContain("page animation step 1 action 'fadeTo' has an invalid delay");
    expect(result.warnings).toContain(
      "page animation step 2 action 'highlight' is not supported in standalone animated SVG",
    );
  });

  it("analyzes the same uncompressed graph wrapped or bare without accepting a compressed page", () => {
    const wrapped = source(JSON.stringify({ steps: [{ fadeIn: { cells: ["a"] } }] }), "flowAnimation=1;");
    const bare = wrapped.replace('<mxfile><diagram name="Animated">', "").replace("</diagram></mxfile>", "");
    const { cells: wrappedCells, pageName: _wrappedName, ...wrappedAnalysis } = analyzeDrawioAnimation(wrapped);
    const { cells: bareCells, pageName: _bareName, ...bareAnalysis } = analyzeDrawioAnimation(bare);

    expect([...bareCells.keys()]).toEqual([...wrappedCells.keys()]);
    expect(bareAnalysis).toEqual(wrappedAnalysis);
    expect(analyzeDrawioAnimation('<mxfile><diagram name="Packed">compressedData</diagram></mxfile>').errors)
      .toContain("compressed or missing page model cannot be inspected for animation");
  });

  it("stops native selector lookups when the shared diagnostic cap is reached", () => {
    const missingIds = ["missing-first", "missing-second", "missing-third"];
    const xml = source(JSON.stringify({ steps: missingIds.map((id) => ({ fadeIn: { cells: [id] } })) }))
      .replace('<mxGeometry x="0"', '<mxGeometry x="-20"');
    const mapHas = Map.prototype.has;
    const lookedUp: string[] = [];
    function measure(limits?: { maxDiagnostics: number }) {
      lookedUp.length = 0;
      try {
        Map.prototype.has = function (key: unknown) {
          if (typeof key === "string" && missingIds.includes(key)) lookedUp.push(key);
          return mapHas.call(this, key);
        };
        return validateXml(xml, limits);
      } finally {
        Map.prototype.has = mapHas;
      }
    }

    const full = measure();
    expect(full.complete).toBe(true);
    expect(full.errors).toEqual(missingIds.map((id) => expect.stringContaining(id)));
    expect(lookedUp).toEqual(missingIds);

    const capped = measure({ maxDiagnostics: 3 });
    expect(capped).toMatchObject({
      complete: false,
      limit: "diagnostics",
      errors: [expect.stringContaining("missing-first"), expect.stringContaining("Validation incomplete")],
      warnings: [expect.stringContaining("'a' negative position")],
      observations: [],
    });
    expect(lookedUp).toEqual(missingIds.slice(0, 2));
  });

  it("rejects invalid page indexes and legacy text sequences", () => {
    expect(() => analyzeDrawioAnimation(source(null), 2)).toThrow("pageIndex 2 is out of range");
    expect(analyzeDrawioAnimation(source("show a fade")).warnings).toContain(
      "legacy text page animations cannot be compiled to standalone animated SVG; save the animation as JSON",
    );
  });
});

describe("enhanceAnimatedSvg", () => {
  it("compiles portable page steps into standalone SVG CSS with reduced-motion fallback", async () => {
    const dir = await mkdtemp(join(tmpdir(), "drawme-animation-"));
    try {
      const input = join(dir, "sequence.drawio");
      const output = join(dir, "sequence.svg");
      const animation = JSON.stringify({
        animation: {
          loop: true,
          steps: [
            { opacity: { cells: ["a", "b"], value: 0 } },
            { fadeIn: { cells: ["a"], delay: 400 } },
            { fadeIn: { cells: ["b"], delay: 400 }, immediate: true },
            { wait: 600 },
          ],
        },
      });
      await writeFile(input, source(animation));
      await writeFile(output, SVG);

      const summary = await enhanceAnimatedSvg(input, output);
      const result = await readFile(output, "utf8");

      expect(summary).toEqual({
        page: "Animated",
        connectorFlows: 0,
        sequenceSteps: 4,
        sequenceDurationMs: 1000,
        sequenceCompiled: true,
        verified: true,
      });
      expect(result).toContain('data-drawme-animation="opacity-timeline"');
      expect(result).toContain('g[data-cell-id="a"]');
      expect(result).toContain('g[data-cell-id="b"]');
      expect(result).toContain("1000ms ease-in-out 0ms infinite");
      expect(result).toContain("prefers-reduced-motion: reduce");
      expect(result).toContain('g[data-cell-id="a"] { animation: none !important; opacity: 0.8 !important; }');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("holds a time-zero hide during playback, leaving the authored group untouched in reduced motion", async () => {
    const dir = await mkdtemp(join(tmpdir(), "drawme-initial-animation-"));
    try {
      const input = join(dir, "sequence.drawio");
      const output = join(dir, "sequence.svg");
      const hide = { hide: { cells: ["a"] } };
      await writeFile(input, source(JSON.stringify({ steps: [hide, { fadeIn: { cells: ["b"], delay: 500 } }] })));
      await writeFile(output, SVG.replace('data-cell-id="a"', 'data-cell-id="a" style="opacity: 0.8"'));

      await expect(enhanceAnimatedSvg(input, output)).resolves.toMatchObject({ verified: true, sequenceDurationMs: 500 });
      const doc = new DOMParser().parseFromString(await readFile(output, "utf8"), "image/svg+xml");
      const css = doc.getElementsByTagName("style")[0].textContent!;
      expect(css).toContain('@media not all and (prefers-reduced-motion: reduce) {\n  g[data-cell-id="a"] { opacity: 0 !important; }\n}');
      expect(css).not.toMatch(/g\[data-cell-id="a"\]\s*\{[^}]*animation:/);
      expect(css).toContain('g[data-cell-id="b"] { animation:');
      const reducedCss = css.split('@media (prefers-reduced-motion: reduce) {')[1];
      expect(reducedCss).toContain('g[data-cell-id="b"]');
      expect(reducedCss).not.toContain('g[data-cell-id="a"]');
      expect(doc.getElementsByTagName("g")[0].getAttribute("style")).toBe("opacity: 0.8");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("does not certify a constant playback override plus a wait as animation", async () => {
    const dir = await mkdtemp(join(tmpdir(), "drawme-constant-animation-"));
    try {
      const input = join(dir, "sequence.drawio");
      const output = join(dir, "sequence.svg");
      await writeFile(input, source(JSON.stringify({ steps: [{ hide: { cells: ["a"] } }, { wait: 500 }] })));
      await writeFile(output, SVG);

      await expect(enhanceAnimatedSvg(input, output)).rejects.toThrow("no visible opacity change");
      expect(await readFile(output, "utf8")).toBe(SVG);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("points users of the packaged stored-motion example to drawio_animate without steps", async () => {
    const dir = await mkdtemp(join(tmpdir(), "drawme-stored-animation-"));
    try {
      const input = fileURLToPath(new URL("../example/event-driven-orders.drawio", import.meta.url));
      const output = join(dir, "stored.svg");
      await writeFile(output, SVG);

      await expect(enhanceAnimatedSvg(input, output)).rejects.toThrow(/stored DrawMe motion.*drawio_animate.*input.*omit steps/i);
      expect(await readFile(output, "utf8")).toBe(SVG);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("verifies connector animation already emitted by draw.io", async () => {
    const dir = await mkdtemp(join(tmpdir(), "drawme-flow-animation-"));
    try {
      const input = join(dir, "flow.drawio");
      const output = join(dir, "flow.svg");
      await writeFile(input, source(null, "flowAnimation=1;"));
      await writeFile(
        output,
        SVG.replace('<path d="M80 20 L200 20"/>', '<path d="M80 20 L200 20" style="animation: flow 500ms linear infinite;"/>'),
      );

      await expect(enhanceAnimatedSvg(input, output)).resolves.toMatchObject({
        connectorFlows: 1,
        sequenceCompiled: false,
        verified: true,
      });
      expect(await readFile(output, "utf8")).toContain("prefers-reduced-motion: reduce");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses static or incomplete outputs instead of presenting them as animated", async () => {
    const dir = await mkdtemp(join(tmpdir(), "drawme-no-animation-"));
    try {
      const input = join(dir, "static.drawio");
      const output = join(dir, "static.svg");
      await writeFile(input, source(null));
      await writeFile(output, SVG);
      await expect(enhanceAnimatedSvg(input, output)).rejects.toThrow("no enabled page sequence");

      await writeFile(input, source(null, "flowAnimation=1;"));
      await expect(enhanceAnimatedSvg(input, output)).rejects.toThrow("did not preserve flow animation for connector(s): edge");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
