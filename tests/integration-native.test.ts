/** End-to-end cases that use the installed draw.io CLI. */
import { DOMParser } from "@xmldom/xmldom";
import { describe, it, expect } from "vitest";
import { lstat, writeFile, readFile, symlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import drawme from "../src/index";
import { resolveBinary } from "../src/drawio";
import { fileSymlinksSupported, makeMockPi, SAMPLE_DIAGRAM, textOf, TINY_PNG, withTempDir } from "./fixtures";

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const IEND = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const VISION_MODEL = { input: ["text", "image"] };
const cli = await resolveBinary();
const canLinkFiles = await fileSymlinksSupported();
const deadline = 120_000;

function withNativeDiagram<T>(
  use: (dir: string, input: string, execute: ReturnType<typeof nativeTools>) => Promise<T>, source = SAMPLE_DIAGRAM,
): Promise<T> {
  return withTempDir("drawme-native-", async (dir) => {
    const input = join(dir, "sample.drawio");
    await writeFile(input, source);
    return use(dir, input, nativeTools(dir));
  });
}

function nativeTools(cwd: string) {
  const { pi, tools } = makeMockPi();
  drawme(pi as never);
  return (name: string, params: object, model?: { input: string[] }) =>
    tools.get(name)!.execute("t", params, undefined, undefined, { cwd, model });
}

describe.skipIf(!cli.available)("real draw.io export", () => {
  it("preview export produces a clean (non-embedded) PNG", () => withNativeDiagram(async (dir, input, execute) => {
    const res = await execute("drawio_export", { input, mode: "preview" }, VISION_MODEL);
    const out = join(dir, "sample.preview.png");
    expect(existsSync(out)).toBe(true);
    const data = await readFile(out);
    expect(data.subarray(0, 4)).toEqual(PNG_SIG);
    expect(textOf(res.content[0])).toContain("Exported");
    expect(res.content.find((block) => block.type === "image")).toMatchObject({
      type: "image", mimeType: "image/png", data: data.toString("base64"),
    });
  }), deadline);

  it("final export produces an embedded PNG with a valid (repaired) IEND chunk", () => withNativeDiagram(async (dir, input, execute) => {
    await execute("drawio_export", { input, mode: "final" });
    const out = join(dir, "sample.drawio.png");
    expect(existsSync(out)).toBe(true);
    const data = await readFile(out);
    expect(data.subarray(0, 4)).toEqual(PNG_SIG);
    expect(data.subarray(-12)).toEqual(IEND);
  }), deadline);

  it("a preview requesting embedding cannot replace or retire the native final PNG", () => withNativeDiagram(async (dir, input, execute) => {
    const finalPng = join(dir, "sample.drawio.png");
    const previewPng = join(dir, "sample.preview.png");
    const embeddedDiagram = Buffer.from("zTXtmxGraphModel\0");

    await execute("drawio_export", { input, mode: "final" });
    const original = await readFile(finalPng);
    expect(original.includes(embeddedDiagram)).toBe(true);

    const preview = await execute("drawio_export", { input, mode: "preview", embed: true }, VISION_MODEL);
    expect(preview.details).toMatchObject({ output: previewPng, embed: false });
    expect((await readFile(previewPng)).includes(embeddedDiagram)).toBe(false);
    expect(await readFile(finalPng)).toEqual(original);

    const final = await execute("drawio_export", { input, format: "svg", mode: "final" });
    expect(final.details).toMatchObject({ removedPreviews: [previewPng] });
    expect(existsSync(previewPng)).toBe(false);
    expect(await readFile(finalPng)).toEqual(original);
  }), deadline);

  it.skipIf(!canLinkFiles)("an explicit output symlink still updates an existing final artifact", () => withNativeDiagram(async (dir, input, execute) => {
    const requested = join(dir, "linked.png");
    const target = join(dir, "target.png");
    const previous = Buffer.from(TINY_PNG, "base64");
    await writeFile(target, previous);
    await symlink(target, requested, "file");

    const result = await execute("drawio_export", { input, output: requested, mode: "final", embed: false });
    expect(textOf(result.content[0])).toContain(`Exported ${requested}`);
    expect.soft((await lstat(requested)).isSymbolicLink(), "explicit destination lost its symlink").toBe(true);
    const published = await readFile(target);
    expect(published.subarray(0, 4)).toEqual(PNG_SIG);
    expect(published.length, "linked artifact was not refreshed").toBeGreaterThan(previous.length);
  }), deadline);

  it("final SVG export is produced", () => withNativeDiagram(async (dir, input, execute) => {
    await execute("drawio_export", { input, format: "svg", mode: "final" });
    expect(existsSync(join(dir, "sample.svg"))).toBe(true);
  }), deadline);

  const animation = JSON.stringify({
    animation: {
      loop: true,
      steps: [
        { opacity: { cells: ["a", "b", "e1"], value: 0 } },
        { fadeIn: { cells: ["a"], delay: 250 } },
        { fadeIn: { cells: ["e1"], delay: 250 } },
        { fadeIn: { cells: ["b"], delay: 250 } },
      ],
    },
  }).replaceAll('"', "&quot;");
  const sequenceSource = SAMPLE_DIAGRAM.replace('<mxCell id="0"/>', `<UserObject label="" id="0" animation="${animation}"><mxCell/></UserObject>`);
  const flowSource = SAMPLE_DIAGRAM.replace('<mxCell id="e1" edge="1"', '<mxCell id="e1" style="flowAnimation=1;flowAnimationDuration=750;flowAnimationDirection=reverse;" edge="1"');

  it("animated SVG export compiles and verifies a page sequence", () => withNativeDiagram(async (dir, input, execute) => {
    const result = await execute("drawio_export", { input, animated: true, mode: "final" });
    const svg = await readFile(join(dir, "sample.svg"), "utf8");
    expect(textOf(result.content[0])).toContain("Animation verified: 0 connector flow(s), 4 page step(s)");
    expect(result.details).toMatchObject({ animated: true, animation: { sequenceCompiled: true, sequenceDurationMs: 750, verified: true } });
    expect(svg).toContain('data-drawme-animation="opacity-timeline"');
    expect(svg).toContain("prefers-reduced-motion: reduce");
  }, sequenceSource), deadline);

  it("animated SVG export preserves and verifies connector flow", () => withNativeDiagram(async (dir, input, execute) => {
    const result = await execute("drawio_export", { input, animated: true, mode: "final" });
    expect(textOf(result.content[0])).toContain("Animation verified: 1 connector flow(s)");
    expect(result.details).toMatchObject({ animated: true, animation: { connectorFlows: 1, sequenceCompiled: false, verified: true } });
    expect(await readFile(join(dir, "sample.svg"), "utf8")).toMatch(/animation:\s*750ms/);
  }, flowSource), deadline);
});

describe("native Mermaid and layout", () => {
  it.skipIf(!cli.supportsMermaid)("converts inline Mermaid to a .drawio", () => withTempDir("drawme-native-mermaid-", async (dir) => {
    const output = join(dir, "flow.drawio");
    const res = await nativeTools(dir)("drawio_from_mermaid", { mermaid: "flowchart LR\n A[Start] --> B[End]", output });
    expect(textOf(res.content[0])).toContain("Converted");
    expect(res.details).toMatchObject({ output });
    expect((await lstat(output)).isFile()).toBe(true);
  }), deadline);

  const overlapping = SAMPLE_DIAGRAM.replace('x="320" y="40"', 'x="40" y="40"');
  it.skipIf(!cli.supportsLayout)("lays out overlapping cells without losing their IDs or connection", () => withNativeDiagram(async (dir, input, execute) => {
    const output = join(dir, "laid out.drawio");
    const result = await execute("drawio_layout", { input, preset: "horizontalFlow", output });
    expect(result.details).toMatchObject({ output, preset: "horizontalFlow" });
    const doc = new DOMParser().parseFromString(await readFile(output, "utf8"), "application/xml");
    const cells = new Map(Array.from(doc.getElementsByTagName("mxCell"), (cell) => [cell.getAttribute("id"), cell]));
    expect([...cells.keys()].sort()).toEqual(["0", "1", "a", "b", "e1"]);
    expect(cells.get("e1")!.getAttribute("source")).toBe("a");
    expect(cells.get("e1")!.getAttribute("target")).toBe("b");
    const x = (id: string) => Number(cells.get(id)!.getElementsByTagName("mxGeometry")[0].getAttribute("x"));
    expect(Math.abs(x("a") - x("b"))).toBeGreaterThan(0);
    expect(await readFile(input, "utf8")).toBe(overlapping);
  }, overlapping), deadline);
});
