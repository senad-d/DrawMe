import { makePortableCli, renderImage } from "./portable-cli";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DOMParser } from "@xmldom/xmldom";
import { animateDiagram } from "../src/animate";
import type { DomEl } from "../src/dom";
import { exportDiagram } from "../src/drawio";
import drawme from "../src/index";
import { readStoredMotion, selectPage } from "../src/motion";
import { MOTION_TAG } from "../src/motion-contract";
import { makeMockPi, withTempDir } from "./fixtures";

const source = `<?xml version="1.0"?>
<mxfile><diagram name="Motion"><mxGraphModel pageWidth="200" pageHeight="100"><root>
<mxCell id="0"/><mxCell id="1" parent="0"/>
<mxCell id="a" vertex="1" parent="1"><mxGeometry x="40" y="40" width="80" height="40" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>
`;
const steps = [{ effect: "fadeIn", cells: ["a"], duration: 200 }];
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="200px" height="100px"><g data-cell-id="a"><rect width="80" height="40"/></g></svg>';
const svgWithoutTarget = SVG.replace('data-cell-id="a"', 'data-cell-id="other"');

const withAnimation = <T>(
  use: (dir: string, input: string, binary: string) => Promise<T>, diagram = source, renderedSvg = SVG,
) => withTempDir("drawme animate ", async (dir) => {
  const input = join(dir, "motion.drawio");
  await writeFile(input, diagram);
  return use(dir, input, await makePortableCli(dir, { render: renderImage(renderedSvg) }));
});

function withStoredMotion(diagram: string, raw: unknown): string {
  const value = JSON.stringify(raw).replaceAll('"', "&quot;");
  return diagram.replace('<mxCell id="0"/>', `<UserObject id="0" drawmeMotion="${value}"><mxCell/></UserObject>`);
}

function storedMotion(xml: string): unknown {
  const root = new DOMParser().parseFromString(xml, "text/xml").documentElement as unknown as DomEl;
  return JSON.parse(readStoredMotion(selectPage(root).model)!);
}

describe("animateDiagram", () => {
  it("stores motion, exports verified SVG and storyboard, and reuses stored steps", () => withAnimation(async (_dir, input, binary) => {
    const result = await animateDiagram({ input, binary, steps, loop: false });
    expect(result).toMatchObject({ saved: true, page: "Motion", steps: 1, loop: false, sequenceMs: 200, animatedCells: 1 });
    expect(result.storyboardFrames).toBe(3);
    expect(result.storyboardFramesTotal).toBe(3);
    expect(existsSync(result.storyboard!)).toBe(true);
    expect(await readFile(result.output, "utf8")).toContain('data-drawme-animation="motion"');
    const stored = await readFile(input, "utf8");
    expect(storedMotion(stored)).toEqual([MOTION_TAG, { loop: false, steps }]);
    expect(stored).toMatch(/^<\?xml version="1.0"\?>/);
    expect(stored.endsWith("\n")).toBe(true);
    const reused = await animateDiagram({ input, binary, storyboard: false });
    expect(reused.saved).toBe(false);
    expect(reused.storyboard).toBeUndefined();
    expect(await readFile(input, "utf8")).toBe(stored);
    const overridden = await animateDiagram({ input, binary, loop: true, hold: 100, storyboard: false });
    expect(overridden).toMatchObject({ saved: true, loop: true, durationMs: 300 });
  }));

  it("rejects missing, invalid, or absent motion without changing the source", () => withAnimation(async (dir, input, binary) => {
    await expect(animateDiagram({ input: join(dir, "missing.drawio") })).rejects.toThrow("input file not found");
    await expect(animateDiagram({ input, binary, storyboard: false })).rejects.toThrow("no stored motion");
    await expect(animateDiagram({ input, binary, steps: [] })).rejects.toThrow("non-empty steps");
    await expect(animateDiagram({ input, binary, steps: [{ effect: "fadeIn", cells: ["missing"] }] })).rejects.toThrow("missing cell");
    expect(await readFile(input, "utf8")).toBe(source);
  }));

  it("returns concrete automatic steps that can be edited and re-exported without rewriting the source", () => withAnimation(async (_dir, input, binary) => {
    const generated = await animateDiagram({ input, binary, auto: true, storyboard: false });
    const draft = generated.generatedSteps!;
    expect(draft).toHaveLength(generated.steps);
    expect(storedMotion(await readFile(input, "utf8"))).toEqual([MOTION_TAG, { steps: draft }]);
    const edited = draft.map((step) => ({ ...step, ease: "linear" }));
    const edit = await animateDiagram({ input, binary, steps: edited, loopFade: 0, storyboard: false });
    expect(edit.saved).toBe(true);
    expect(edit).not.toHaveProperty("generatedSteps");
    const xml = await readFile(input, "utf8");
    expect(storedMotion(xml)).toEqual([MOTION_TAG, { loopFade: 0, steps: edited }]);
    const svg = await readFile(edit.output, "utf8");
    const replay = await animateDiagram({ input, binary, storyboard: false });
    expect(replay.saved).toBe(false);
    expect(await readFile(replay.output, "utf8")).toBe(svg);
    expect(await readFile(input, "utf8")).toBe(xml);
  }));

  it("refuses a mixed automatic and explicit request before changing any artifact", () => withAnimation(async (dir, input, binary) => {
    const output = join(dir, "motion.svg");
    await writeFile(output, "previous SVG");
    await expect(animateDiagram({ input, binary, output, auto: true, steps })).rejects.toThrow(/auto.*steps/i);
    expect(await readFile(input, "utf8")).toBe(source);
    expect(await readFile(output, "utf8")).toBe("previous SVG");
    expect(existsSync(`${output}.page-1.frames.png`)).toBe(false);
  }));

  it("applies legacy hold overrides in place without upgrading until loopFade is explicitly supplied", () => withAnimation(async (_dir, input, binary) => {
    const updated = await animateDiagram({ input, binary, hold: 800, storyboard: false });
    expect(updated).toMatchObject({ saved: true, durationMs: 1000 });
    expect(storedMotion(await readFile(input, "utf8"))).toEqual({ hold: 800, steps });
    const upgraded = await animateDiagram({ input, binary, loopFade: 300, storyboard: false });
    expect(upgraded).toMatchObject({ saved: true, durationMs: 1000 });
    expect(storedMotion(await readFile(input, "utf8"))).toEqual([MOTION_TAG, { hold: 800, loopFade: 300, steps }]);
    await expect(animateDiagram({ input, binary, loopFade: 300, storyboard: false })).resolves.toMatchObject({ saved: false });
  }, withStoredMotion(source, { version: 2, motion: { version: 1, loopFade: "ignored", steps } })));

  it("rejects malformed stored JSON and conflicting native animation", () => withAnimation(async (_dir, input, binary) => {
    await writeFile(input, source.replace('<mxCell id="0"/>', '<UserObject id="0" drawmeMotion="broken"><mxCell/></UserObject>'));
    await expect(animateDiagram({ input, binary })).rejects.toThrow("malformed JSON");
    const animation = JSON.stringify({ steps: [{ show: { cells: ["a"] } }] }).replaceAll('"', "&quot;");
    await writeFile(input, source.replace('<mxCell id="0"/>', `<UserObject id="0" animation="${animation}"><mxCell/></UserObject>`));
    await expect(animateDiagram({ input, binary, steps })).rejects.toThrow("already has a native");
  }));

  it("leaves no SVG when motion injection fails and the destination is new", () => withAnimation(async (dir, input, binary) => {
    const output = join(dir, "invalid.svg");
    await expect(animateDiagram({ input, binary, steps, output, storyboard: false })).rejects.toThrow("animated SVG verification failed");
    expect(existsSync(output)).toBe(false);
  }, source, svgWithoutTarget));

  it("preserves the previous final and preview if motion injection cannot find its cell", () => withAnimation(async (_dir, input, binary) => {
    const final = await exportDiagram({ input, binary, format: "svg" });
    const preview = await exportDiagram({ input, binary, mode: "preview" });
    const finalBytes = await readFile(final.output);
    const previewBytes = await readFile(preview.output);
    const output = final.output;
    await expect(animateDiagram({ input, binary, steps, output, storyboard: false })).rejects.toThrow("animated SVG verification failed");
    expect(await readFile(output)).toEqual(finalBytes);
    expect(await readFile(preview.output)).toEqual(previewBytes);
  }, source, svgWithoutTarget));
});

describe("drawio_animate connector flow", () => {
  const { pi, tools } = makeMockPi();
  drawme(pi as never);
  const tool = tools.get("drawio_animate")!;
  afterEach(() => vi.unstubAllEnvs());

  const flowSource = source.replace("</root>", `
<mxCell id="b" vertex="1" parent="1"><mxGeometry x="160" y="40" width="30" height="40" as="geometry"/></mxCell>
<mxCell id="edge" edge="1" parent="1" source="a" target="b" style="flowAnimation=1;"><mxGeometry relative="1" as="geometry"/></mxCell>
</root>`);
  const connector = '<g data-cell-id="edge"><path d="M120 60 L160 60" fill="none" stroke="black"/></g>';
  const animatedConnector = connector.replace("/>", ' stroke-dasharray="5 5" style="animation: flow 500ms linear infinite;"/>');
  const flowKeyframes = '<style>@keyframes flow { to { stroke-dashoffset: -10; } }</style>';
  const twoFlowSource = flowSource.replace("</root>", `
<mxCell id="return-edge" edge="1" parent="1" source="b" target="a" style="flowAnimation=1;"><mxGeometry relative="1" as="geometry"/></mxCell>
</root>`);
  const returnConnector = animatedConnector.replace('data-cell-id="edge"', 'data-cell-id="return-edge"');
  const staticError = "draw.io did not preserve flow animation for connector(s): edge";

  it("does not infer enhanced playback from version metadata on stored objects or wrappers", () => {
    const legacy = { hold: 900, steps: [{ effect: "drawIn", cells: ["edge"] }, { effect: "travel", cells: ["edge"] }] };
    const diagram = flowSource.replace("flowAnimation=1;", "endArrow=block;");
    return withAnimation(async (_dir, input, binary) => {
      const baseline = await animateDiagram({ input, binary, storyboard: false });
      const svg = await readFile(baseline.output, "utf8");
      expect(svg).toContain('calcMode="linear"');
      expect(svg).toContain('stroke="#ffffff"');
      expect(svg).toContain('r="5"');
      for (const version of [1, 2]) {
        const body = { ...legacy, version, loopFade: 500 };
        for (const raw of [body, { version, motion: body, steps: [{ effect: "wait" }] }]) {
          const original = withStoredMotion(diagram, raw);
          await writeFile(input, original);
          const replay = await animateDiagram({ input, binary, storyboard: false });
          expect(replay).toMatchObject({ saved: false, sequenceMs: 2300, durationMs: 3200, drawnConnectors: 1, travellingDots: 1 });
          expect(await readFile(replay.output, "utf8")).toBe(svg);
          expect(await readFile(input, "utf8")).toBe(original);
        }
      }
    }, withStoredMotion(diagram, legacy), SVG.replace("</svg>", `${connector}</svg>`));
  });

  it("composes reveal, focus and travel over the same flowing shaft and counts the physical dots", () => withAnimation(async (_dir, input, binary) => {
    const result = await animateDiagram({ input, binary, storyboard: false, steps: [
      { effect: "drawIn", cells: ["edge"] },
      { effect: "highlight", cells: ["edge"], sustain: true },
      { effect: "travel", cells: ["edge"], dots: 3 },
      { effect: "release", cells: ["edge"] },
      { effect: "erase", cells: ["edge"] },
    ] });
    expect(result).toMatchObject({ drawnConnectors: 1, travellingDots: 3, connectorFlows: 1 });
    const svg = await readFile(result.output, "utf8");
    expect(svg).toMatch(/<path[^>]+stroke-dasharray="5 5"[^>]+mask="url\(#/);
    expect(svg).toContain('data-drawme-focus=');
    expect(svg.match(/<circle[^>]+stroke="#f2f4ff"[^>]+data-drawme-dot="1"/g)).toHaveLength(3);
    expect(svg).toContain("prefers-reduced-motion: reduce");
  }, flowSource.replace("<mxGraphModel ", '<mxGraphModel background="#f2f4ff" '),
  SVG.replace("</svg>", `${flowKeyframes}${animatedConnector}<g data-cell-id="b"><rect x="160" y="40" width="30" height="40"/></g></svg>`)));

  it("does not publish the source or either output when an enhanced effect cannot match a shaft", () => withAnimation(async (dir, input, binary) => {
    const output = join(dir, "view.svg");
    const board = `${output}.page-1.frames.png`;
    await writeFile(output, "previous SVG");
    await writeFile(board, "previous board");
    const original = await readFile(input, "utf8");
    await expect(animateDiagram({ input, output, binary, steps: [{ effect: "drawIn", cells: ["edge"] }] }))
      .rejects.toThrow(/verification failed:.*edge.*no painted line path/i);
    expect(await readFile(input, "utf8")).toBe(original);
    expect(await readFile(output, "utf8")).toBe("previous SVG");
    expect(await readFile(board, "utf8")).toBe("previous board");
  }, flowSource.replace("flowAnimation=1;", "dashed=1;"), SVG.replace("</svg>", '<g data-cell-id="edge"><text>Not a shaft</text></g></svg>')));

  it.each([
    ["absent", flowSource, "", "SVG is missing animated connector group(s): edge"],
    ["static", flowSource, connector, staticError],
    ["static beside a working flow", twoFlowSource, `${flowKeyframes}${connector}${returnConnector}`, staticError],
  ])("fails verification and removes the SVG when the rendered connector is %s", (_state, diagram, edgeSvg, error) =>
    withAnimation(async (dir, input, binary) => {
      const output = join(dir, "motion.svg");
      vi.stubEnv("DRAWME_DRAWIO_BINARY", binary);
      const result = await tool.execute("t", { input, output, steps, storyboard: false }, undefined, undefined, { cwd: dir });
      expect(result.content).toEqual([{ type: "text", text: `Animate failed: animated SVG verification failed: ${error}` }]);
      expect(existsSync(output)).toBe(false);
    }, diagram, SVG.replace("</svg>", `${edgeSvg}</svg>`)));

  it("reports and preserves a rendered connector flow", () => withAnimation(async (dir, input, binary) => {
    const output = join(dir, "motion.svg");
    vi.stubEnv("DRAWME_DRAWIO_BINARY", binary);
    const result = await tool.execute("t", { input, output, steps, storyboard: false }, undefined, undefined, { cwd: dir });
    expect(result.details).toMatchObject({ connectorFlows: 1, output });
    expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("Animation verified:") });
    expect(await readFile(output, "utf8")).toContain(animatedConnector.replace("/>", ' data-drawme-native-flow="1"/>'));
  }, flowSource, SVG.replace("</svg>", `${flowKeyframes}${animatedConnector}</svg>`)));
});
