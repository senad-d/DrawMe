/** End-to-end checks at the Pi registration boundary using controlled renderer fixtures. */
import { makePortableCli, renderImage } from "./portable-cli";
import { afterEach, describe, it, expect, vi } from "vitest";
import { writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import drawme from "../src/index";
import { makeMockPi, SAMPLE_DIAGRAM, textOf, TINY_PNG, withTempDir } from "./fixtures";

const FAKE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100px" height="50px" viewBox="0 0 100 50"/>';
const VISION_MODEL = { input: ["text", "image"] };
const TEXT_ONLY_MODEL = { input: ["text"] };
const pngImage = { type: "image", mimeType: "image/png", data: TINY_PNG };

afterEach(() => vi.unstubAllEnvs());

function register() {
  const mock = makeMockPi();
  drawme(mock.pi as never);
  return mock;
}

const withRegistered = <T>(use: (dir: string, mock: ReturnType<typeof register>) => Promise<T>) =>
  withTempDir("drawme registered ", (dir) => use(dir, register()));

const withPreview = <T>(use: (dir: string, input: string, execute: ReturnType<typeof previewTool>) => Promise<T>) =>
  withRegistered(async (dir, { tools }) => {
    const input = join(dir, "sample.drawio");
    const binary = await makePortableCli(dir, { render: renderImage(FAKE_SVG) });
    await writeFile(input, SAMPLE_DIAGRAM);
    vi.stubEnv("DRAWME_DRAWIO_BINARY", binary);
    return use(dir, input, previewTool(dir, tools));
  });

function previewTool(cwd: string, tools: ReturnType<typeof register>["tools"]) {
  const tool = tools.get("drawio_export")!;
  return (id: string, params: object, model?: { input: string[] }) =>
    tool.execute(id, params, undefined, undefined, { cwd, model });
}

describe("extension registration", () => {
  it("registers all tools and commands without throwing", () => {
    const { tools, commands } = register();
    expect([...tools.keys()].sort()).toEqual([
      "drawio_animate", "drawio_check", "drawio_explain", "drawio_export", "drawio_fit_canvas",
      "drawio_from_mermaid", "drawio_layout", "drawio_open", "drawio_shapesearch", "drawio_validate",
    ]);
    expect([...commands.keys()].sort()).toEqual(["drawme", "drawme-check", "drawme-export"]);
  });

  it("drawio_validate tool reports a clean sample", () => withRegistered(async (dir, { tools }) => {
    const file = join(dir, "s.drawio");
    await writeFile(file, SAMPLE_DIAGRAM);
    const res = await tools.get("drawio_validate")!.execute("t", { input: file }, undefined, undefined, { cwd: dir });
    const text = textOf(res.content[0]);
    for (const line of ["Errors (0):", "Actionable warnings (0):", "Informational observations (1):", "Readability score: 0", "anchors=0", "0 error(s), 0 unresolved warning(s)"]) {
      expect(text).toContain(line);
    }
  }));

  it("drawio_shapesearch tool returns official style strings", async () => {
    const { tools } = register();
    const res = await tools.get("drawio_shapesearch")!.execute("t", { query: "rectangle", limit: 1 });
    expect(textOf(res.content[0])).toContain("Rectangle");
  });

  it("drawio_explain tool describes a sample as Markdown", () => withRegistered(async (dir, { tools }) => {
    const file = join(dir, "s.drawio");
    await writeFile(file, SAMPLE_DIAGRAM);
    const res = await tools.get("drawio_explain")!.execute("t", { input: file }, undefined, undefined, { cwd: dir });
    expect(textOf(res.content[0])).toContain("### Components");
    expect(textOf(res.content[0])).toContain("### Relations");
  }));

  it("reports tool failures and empty search results as text", () => withRegistered(async (dir, { tools }) => {
    vi.stubEnv("DRAWME_DRAWIO_BINARY", await makePortableCli(dir));
    const missing = join(dir, "file-that-does-not-exist.drawio");
    for (const [name, params, expected] of [
      ["drawio_check", {}, "draw.io"],
      ["drawio_export", { input: missing }, "Export failed: input file not found"],
      ["drawio_from_mermaid", {}, "Mermaid conversion failed:"],
      ["drawio_layout", { input: missing, preset: "invalid" }, "Layout failed: unknown layout preset"],
      ["drawio_fit_canvas", { input: missing }, "Fit canvas failed:"],
      ["drawio_shapesearch", { query: "no-such-shape-xyz" }, "No shapes matched"],
      ["drawio_explain", { input: missing }, "Explain failed:"],
      ["drawio_animate", { input: missing }, "Animate failed: input file not found"],
      ["drawio_open", { path: missing }, "Open failed: file not found"],
    ] as const) {
      const res = await tools.get(name)!.execute("t", params, undefined, undefined, { cwd: dir });
      expect(res.content, name).toEqual([{ type: "text", text: expect.stringContaining(expected) }]);
    }
  }));

  it("handles command usage and failure notifications", () => withRegistered(async (dir, { commands }) => {
    vi.stubEnv("DRAWME_DRAWIO_BINARY", await makePortableCli(dir));
    const notifications: { message: string; level: string }[] = [];
    const ctx = { cwd: dir, ui: { notify: (message: string, level: string) => notifications.push({ message, level }) } };
    await commands.get("drawme")!.handler("   ", ctx);
    await commands.get("drawme-check")!.handler("", ctx);
    await commands.get("drawme-export")!.handler("", ctx);
    await commands.get("drawme-export")!.handler("missing.drawio", ctx);
    expect(notifications.some((n) => n.message.startsWith("Usage: /drawme ") && n.level === "info")).toBe(true);
    expect(notifications.some((n) => n.message.startsWith("draw.io "))).toBe(true);
    expect(notifications.some((n) => n.message.startsWith("Usage: /drawme-export "))).toBe(true);
    expect(notifications.some((n) => n.message.startsWith("Export failed:") && n.level === "error")).toBe(true);
  }));
});

describe("registered preview results", () => {
  it("retires tracked preview files without assuming a previous image is in context", () => withPreview(async (dir, input, execute) => {
    const firstOutput = join(dir, "sample.review-canvas.png");
    const latestOutput = join(dir, "sample.review-nodes.png");
    const first = await execute("first", { input, mode: "preview", output: firstOutput }, VISION_MODEL);
    expect(first.content).toHaveLength(2);
    expect(first.content[1]).toEqual(pngImage);
    expect(textOf(first.content[0])).toContain("Preview image attached below");
    expect(textOf(first.content[0])).toContain("Critique it against the current review pass's checklist");

    const latest = await execute("latest", { input, mode: "preview", output: latestOutput }, VISION_MODEL);
    expect(latest.content).toHaveLength(2);
    expect(latest.content[0]).toMatchObject({ type: "text" });
    expect(latest.content[1]).toEqual(pngImage);
    expect(textOf(latest.content[0])).toContain(`Removed preview artifact(s): ${firstOutput}`);
    expect.soft(textOf(latest.content[0])).not.toMatch(/still visible|compare the two|fixed, not fixed, or regressed/i);
    expect(existsSync(firstOutput)).toBe(false);
    expect(existsSync(latestOutput)).toBe(true);

    // Re-exporting the same path replaces tracked ownership, not model-visible history.
    const samePath = await execute("same-path", { input, mode: "preview", output: latestOutput }, VISION_MODEL);
    expect(textOf(samePath.content[0])).not.toContain("Removed preview artifact(s)");
    expect.soft(textOf(samePath.content[0])).not.toMatch(/still visible|compare the two/i);
    expect(samePath.details).toMatchObject({ replacedPreview: true });

    const final = await execute("final", { input, format: "svg", mode: "final", output: join(dir, "sample.svg") }, VISION_MODEL);
    expect(final.content).toHaveLength(1);
    expect(final.content[0]).toMatchObject({ type: "text" });
    expect(existsSync(latestOutput)).toBe(false);

    const failure = await execute("missing", { input: join(dir, "missing.drawio"), mode: "preview" }, VISION_MODEL);
    expect(failure.content).toEqual([{ type: "text", text: expect.stringContaining("Export failed:") }]);
  }));

  it("reports no new preview without attaching or deleting the previous image at the same path", () => withPreview(async (dir, input, execute) => {
    const output = join(dir, "sample.review.png");
    const renderMarker = join(dir, "no output argv.json");
    const noOutputBinary = await makePortableCli(dir, { filename: "no output drawio.mjs", renderMarker });
    const params = { input, output, mode: "preview" };
    const first = await execute("first", params, VISION_MODEL);
    expect(first.content[1]).toEqual(pngImage);

    vi.stubEnv("DRAWME_DRAWIO_BINARY", noOutputBinary);
    const retry = await execute("retry", params, VISION_MODEL);
    expect(retry.content).toEqual([{ type: "text", text: expect.stringContaining(`the output was not created: ${output}`) }]);
    expect(JSON.parse(await readFile(renderMarker, "utf8"))).toContain("-o");
    expect(await readFile(output)).toEqual(Buffer.from(TINY_PNG, "base64"));
  }));

  it("attaches the preview image only when the current model can view images", () => withPreview(async (dir, input, execute) => {
    const output = join(dir, "sample.review.png");
    const textOnly = await execute("text-only", { input, mode: "preview", output }, TEXT_ONLY_MODEL);
    expect(textOnly.content).toHaveLength(1);
    expect(textOf(textOnly.content[0])).toContain("Preview image NOT attached");
    expect(textOf(textOnly.content[0])).toContain("cannot view images");
    expect(textOnly.details).toMatchObject({ imageAttached: false });
    expect(existsSync(output)).toBe(true);

    const vision = await execute("vision", { input, mode: "preview", output }, VISION_MODEL);
    expect(vision.content).toHaveLength(2);
    expect(vision.content[1]).toEqual(pngImage);
    expect(textOf(vision.content[0])).toContain("Preview image attached below");
    expect.soft(textOf(vision.content[0])).not.toMatch(/still visible|compare the two/i);
    expect(vision.details).toMatchObject({ imageAttached: true });

    const unknownModel = await execute("unknown", { input, mode: "preview", output });
    expect.soft(unknownModel.content).toEqual([{ type: "text", text: expect.stringContaining("Preview image NOT attached") }]);
    expect.soft(unknownModel.details).toMatchObject({ imageAttached: false });

    const final = await execute("final", { input, format: "svg", mode: "final", output: join(dir, "sample.svg") }, VISION_MODEL);
    expect(final.content).toHaveLength(1);
    expect(final.details).toMatchObject({ imageAttached: false });
  }));
});
