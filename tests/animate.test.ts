import { makePortableCli, renderImage } from "./portable-cli";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { animateDiagram } from "../src/animate";
import { exportDiagram } from "../src/drawio";
import drawme from "../src/index";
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

describe("animateDiagram", () => {
  it("stores motion, exports verified SVG and storyboard, and reuses stored steps", () => withAnimation(async (_dir, input, binary) => {
    const result = await animateDiagram({ input, binary, steps, loop: false });
    expect(result).toMatchObject({ saved: true, page: "Motion", steps: 1, loop: false, sequenceMs: 200, animatedCells: 1 });
    expect(result.storyboardFrames).toBe(1);
    expect(existsSync(result.storyboard!)).toBe(true);
    expect(await readFile(result.output, "utf8")).toContain('data-drawme-animation="motion"');
    const stored = await readFile(input, "utf8");
    expect(stored).toContain("drawmeMotion=");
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
    expect(await readFile(output, "utf8")).toContain(animatedConnector);
  }, flowSource, SVG.replace("</svg>", `${flowKeyframes}${animatedConnector}</svg>`)));
});
