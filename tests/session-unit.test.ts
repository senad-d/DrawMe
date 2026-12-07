import { SessionManager, type ExtensionAPI, type SessionMessageEntry } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { animateDiagram, type AnimateResult } from "../src/animate";
import { applyLayout, convertMermaid, exportDiagram, openFile, resolveBinary, type ExportResult } from "../src/drawio";
import { fitCanvasFile } from "../src/fitcanvas";
import drawme from "../src/index";
import { TINY_PNG, makeMockPi, type ResultContent } from "./fixtures";

vi.mock("../src/drawio", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/drawio")>(),
  applyLayout: vi.fn(), convertMermaid: vi.fn(), exportDiagram: vi.fn(), openFile: vi.fn(), resolveBinary: vi.fn(),
}));
vi.mock("../src/animate", () => ({ animateDiagram: vi.fn() }));
vi.mock("../src/fitcanvas", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/fitcanvas")>(), fitCanvasFile: vi.fn(),
}));

const png = Buffer.from(TINY_PNG, "base64");
const binary = "fixture-drawio";
const diagram = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';
const vision = { input: ["text", "image"] };
const textOnly = { input: ["text"] };
let cwd: string;
let input: string;
let output: string;
let wired: ReturnType<typeof makeMockPi>;

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const text = (result: { content: ResultContent[] }) => result.content.map((block) => block.type === "text" ? block.text : "").join("\n");

function preview(overrides: Partial<ExportResult> = {}): ExportResult {
  return {
    output, format: "png", mode: "preview", embed: false, animated: false, binary,
    repaired: false, replacedPreview: true, removedPreviews: [], previewCleanupWarnings: [],
    command: binary, artifactSha256: sha256(png), ...overrides,
  };
}

function motion(overrides: Partial<AnimateResult> = {}): AnimateResult {
  return {
    output: join(cwd, "source.animated.svg"), source: input, saved: true, page: "Page-1", steps: 2,
    loop: true, sequenceMs: 200, durationMs: 1800, animatedCells: 1, drawnConnectors: 0,
    travellingDots: 0, connectorFlows: 0, storyboard: output, storyboardSha256: sha256(png),
    storyboardFrames: 1, storyboardFramesTotal: 2, pacingWarnings: [], binary, ...overrides,
  };
}

function tool(name: string, params: object, context: object = {}, id = "current", signal?: AbortSignal) {
  return wired.tools.get(name)!.execute(id, params, signal, undefined, { cwd, ...context });
}

function runPreview(context: object, id = "current", pageIndex?: number) {
  return tool("drawio_export", { input, mode: "preview", pageIndex }, context, id);
}

function storePreview(session: SessionManager, toolCallId: string, result: Awaited<ReturnType<typeof runPreview>>, content = result.content) {
  type ToolResult = Extract<SessionMessageEntry["message"], { role: "toolResult" }>;
  return session.appendMessage({
    role: "toolResult", toolName: "drawio_export", toolCallId, isError: false, timestamp: 1,
    content, details: result.details as ToolResult["details"],
  });
}

function chunk(name: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(name), data]);
  const size = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, checksum]);
}

function tallBoard() {
  const width = 1000;
  const height = 3000;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // Grayscale, one byte per sample.
  return Buffer.concat([png.subarray(0, 8), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))), png.subarray(-12)]);
}

beforeEach(async () => {
  vi.resetAllMocks();
  cwd = await mkdtemp(join(tmpdir(), "drawme-session-unit-"));
  input = join(cwd, "source.drawio");
  output = join(cwd, "review.png");
  await writeFile(input, diagram);
  await writeFile(output, png);
  vi.mocked(resolveBinary).mockResolvedValue({ available: true, binary, version: "32.4.1", supportsMermaid: true, supportsLayout: true });
  vi.mocked(exportDiagram).mockResolvedValue(preview());
  vi.mocked(animateDiagram).mockResolvedValue(motion());
  wired = makeMockPi();
  drawme(wired.pi as unknown as ExtensionAPI);
});

afterEach(async () => {
  await rm(cwd, { force: true, recursive: true });
});

describe("registered session tools", () => {
  it("anchors export and animation operands without flattening traversal and forwards only the caller's signal and options", async () => {
    const signal = new AbortController().signal;
    const relative = "linked/../source.drawio";
    const anchored = `${join(cwd, "linked")}/../source.drawio`;
    const extra = { binary: "untrusted", height: 900, signal: new AbortController().signal };
    await tool("drawio_export", { input: relative, output: "final.png", ...extra }, {}, "export", signal);
    await tool("drawio_animate", { input: relative, output: "motion.svg", ...extra }, {}, "animate", signal);
    for (const [options, name] of [
      [vi.mocked(exportDiagram).mock.calls[0][0], "final.png"],
      [vi.mocked(animateDiagram).mock.calls[0][0], "motion.svg"],
    ] as const) {
      expect(options).toMatchObject({ input: anchored, output: join(cwd, name), signal });
      expect(options.binary).toBeUndefined();
      expect(options).not.toHaveProperty("height");
    }
  });

  it("advertises the enhanced wire and forwards automatic authoring and reset timing", async () => {
    const { parameters } = wired.tools.get("drawio_animate")!;
    const steps = [{ effect: "travel", cells: ["e"], delay: -50, dots: 2, route: "independent", ease: "easeInOut" }];
    expect(Value.Check(parameters, { input, loopFade: 0, steps })).toBe(true);
    expect(Value.Check(parameters, { input, steps: [{ ...steps[0], ease: "custom" }] })).toBe(false);
    expect(Value.Check(parameters, { input, steps: [{ effect: "scaleIn", cells: ["a"] }] })).toBe(false);
    expect(Value.Check(parameters, { input, steps: [{ ...steps[0], dots: 2.5 }] })).toBe(false);
    await tool("drawio_animate", { input, auto: true, loopFade: 0 });
    expect(animateDiagram).toHaveBeenCalledWith(expect.objectContaining({ input, auto: true, loopFade: 0, steps: undefined }));
  });

  it("anchors validation and explanation reads and visibly labels an incomplete validation", async () => {
    const relative = "source.drawio";
    const validated = await tool("drawio_validate", { input: relative });
    expect(validated.details).toMatchObject({ complete: true, errors: [] });
    expect((await tool("drawio_explain", { input: relative })).details).toHaveProperty("markdown");
    const missing = await tool("drawio_validate", { input: "no-such-session-file.drawio" });
    expect(missing.details).toMatchObject({ complete: false });
    expect(text(missing)).toMatch(/validation incomplete/i);
  });

  it("anchors fit, layout and open, and gives inline-only Mermaid a session default", async () => {
    vi.mocked(fitCanvasFile).mockResolvedValue({ input, output: join(cwd, "fitted.drawio"), margin: 40, pages: [], changed: false });
    vi.mocked(applyLayout).mockResolvedValue({ output, preset: "organic", binary, command: binary });
    vi.mocked(convertMermaid).mockResolvedValue({ output, binary, command: binary });
    vi.mocked(openFile).mockResolvedValue({ opener: "xdg-open" });
    const fitted = await tool("drawio_fit_canvas", { input: "source.drawio", output: "fitted.drawio" });
    expect(text(fitted)).toContain(`Wrote ${join(cwd, "fitted.drawio")}`);
    await tool("drawio_layout", { input: "source.drawio", preset: "organic", output: "laid out.drawio" });
    await tool("drawio_open", { path: "source.drawio" });
    await tool("drawio_from_mermaid", { mermaid: "flowchart LR\nA-->B" });
    await tool("drawio_from_mermaid", { input: "flow chart.mmd", output: "converted.drawio" });
    expect(fitCanvasFile).toHaveBeenCalledWith(expect.objectContaining({ input, output: join(cwd, "fitted.drawio") }));
    expect(applyLayout).toHaveBeenCalledWith(expect.objectContaining({ input, output: join(cwd, "laid out.drawio") }));
    expect(openFile).toHaveBeenCalledWith(input);
    expect(convertMermaid).toHaveBeenNthCalledWith(1, expect.objectContaining({ output: join(cwd, "diagram.drawio") }));
    expect(convertMermaid).toHaveBeenNthCalledWith(2, expect.objectContaining({ input: join(cwd, "flow chart.mmd"), output: join(cwd, "converted.drawio") }));
  });

  it("exposes integer widths, page selections and shape limits without a public height", async () => {
    expect(wired.tools.get("drawio_export")!.parameters.properties).toMatchObject({
      width: { type: "integer", minimum: 1 }, pageIndex: { type: "integer", minimum: 1 },
    });
    expect(wired.tools.get("drawio_export")!.parameters.properties).not.toHaveProperty("height");
    expect(wired.tools.get("drawio_animate")!.parameters.properties).toMatchObject({ pageIndex: { type: "integer", minimum: 1 } });
    expect(wired.tools.get("drawio_shapesearch")!.parameters.properties).toMatchObject({ limit: { type: "integer", minimum: 0 } });
    await expect(tool("drawio_shapesearch", { query: "EC2", limit: -1 })).rejects.toThrow(/nonnegative integer/i);
  });
});

describe("review attachment receipts", () => {
  it("gives text-only and unknown models no image and does not treat replacement on disk as comparison evidence", async () => {
    const sessionManager = SessionManager.inMemory(cwd);
    const first = await runPreview({ model: textOnly, sessionManager }, "text-only");
    expect(first.details).toMatchObject({ imageAttached: false });
    expect(first.details).not.toHaveProperty("previewReceipt");
    storePreview(sessionManager, "text-only", first);
    const next = await runPreview({ model: vision, sessionManager });
    expect(text(next)).toContain("Critique it against the current review pass's checklist");
    expect(next.content[1]).toEqual({ type: "image", mimeType: "image/png", data: TINY_PNG });
    expect(next.details).toMatchObject({ imageAttached: true, previewReceipt: {
      source: await realpath(input), pageIndex: 1, toolCallId: "current", sha256: sha256(png),
    } });
    const unknown = await runPreview({ sessionManager });
    expect(unknown.content.map((block) => block.type)).toEqual(["text"]);
    expect(unknown.details).toMatchObject({ imageAttached: false });
  });

  it("compares a projected same-page preview after Pi re-encodes it, but not a different page or session", async () => {
    const sessionManager = SessionManager.inMemory(cwd);
    const prior = await runPreview({ model: vision, sessionManager }, "prior");
    storePreview(sessionManager, "prior", prior, [prior.content[0], { type: "image", mimeType: "image/jpeg", data: "re-encoded" }]);
    expect(text(await runPreview({ model: vision, sessionManager }))).toContain("fixed, not fixed, or regressed");
    expect(text(await runPreview({ model: vision, sessionManager }, "other-page", 2))).not.toContain("fixed, not fixed, or regressed");
    expect(text(await runPreview({ model: vision, sessionManager: SessionManager.inMemory(cwd) }))).not.toContain("fixed, not fixed, or regressed");
  });

  it("does not claim comparison when a context edit replaces the original attachment", async () => {
    const sessionManager = SessionManager.inMemory(cwd);
    const prior = await runPreview({ model: vision, sessionManager }, "prior");
    const entryId = storePreview(sessionManager, "prior", prior);
    sessionManager.appendContextEdit(entryId, { content: [{ type: "image", mimeType: "image/png", data: "other-png" }] });
    expect(text(await runPreview({ model: vision, sessionManager }))).not.toContain("fixed, not fixed, or regressed");
  });

  it("resolves an unreadable or non-file preview as an attachment-free export failure", async () => {
    const directory = join(cwd, "directory.png");
    await mkdir(directory);
    vi.mocked(exportDiagram).mockResolvedValueOnce(preview({ output: directory }));
    const notFile = await runPreview({ model: vision });
    expect(notFile.content.map((block) => block.type)).toEqual(["text"]);
    expect(text(notFile)).toMatch(/^Export failed:.*regular file/i);
    expect(notFile.details).toMatchObject({ error: expect.any(String), imageAttached: false });
    vi.mocked(exportDiagram).mockResolvedValueOnce(preview({ output: join(cwd, "unreadable.png") }));
    expect(text(await runPreview({ model: textOnly }))).toMatch(/^Export failed:/);
  });

  it("refuses a published PNG whose bytes do not match the verified export", async () => {
    vi.mocked(exportDiagram).mockResolvedValueOnce(preview({ artifactSha256: "0".repeat(64) }));
    const result = await runPreview({ model: vision });
    expect(result.content.map((block) => block.type)).toEqual(["text"]);
    expect(text(result)).toMatch(/^Export failed:.*no longer matches/i);
    expect(result.details).not.toHaveProperty("previewReceipt");
  });

  it("rejects editable metadata at the attachment boundary even when the PNG digest matches", async () => {
    const bytes = Buffer.concat([png.subarray(0, -12), chunk("tEXt", Buffer.from(`mxGraphModel\0${diagram}`)), png.subarray(-12)]);
    await writeFile(output, bytes);
    vi.mocked(animateDiagram).mockResolvedValue(motion({ storyboardSha256: sha256(bytes) }));
    const result = await tool("drawio_animate", { input }, { model: vision });
    expect(text(result)).toMatch(/^Animate failed:.*editable diagram metadata/i);
    expect(result.details).toMatchObject({ imageAttached: false });
  });

  it("keeps a valid oversized storyboard published without attaching or claiming an image", async () => {
    const bytes = tallBoard();
    await writeFile(output, bytes);
    vi.mocked(animateDiagram).mockResolvedValue(motion({ storyboardSha256: sha256(bytes) }));
    const sighted = await tool("drawio_animate", { input }, { model: vision });
    expect(sighted.content.map((block) => block.type)).toEqual(["text"]);
    expect(text(sighted)).toContain("2000");
    expect(text(sighted)).toMatch(/1 frame\(s\).*2 candidate/);
    expect(sighted.details).toMatchObject({ storyboard: output, saved: true, imageAttached: false });
    const unsighted = await tool("drawio_animate", { input }, { model: textOnly });
    expect(unsighted.content.map((block) => block.type)).toEqual(["text"]);
    expect(text(unsighted)).toContain("cannot view images");
    expect(unsighted.details).toMatchObject({ storyboard: output, saved: true, imageAttached: false });
  });

  it("returns copyable generated steps and pacing advice in text, including without a board", async () => {
    const generatedSteps = [{ effect: "fadeIn", cells: ["a"], duration: 200 }] as const;
    const warning = { code: "entrance-duration", step: 1, actualMs: 200, message: "Step 1 (fadeIn): 200 ms; aim for 400–700 ms." } as const;
    vi.mocked(animateDiagram).mockResolvedValue(motion({
      storyboard: undefined, generatedSteps: generatedSteps.map((step) => ({ ...step, cells: [...step.cells] })), pacingWarnings: [warning],
    }));
    const result = await tool("drawio_animate", { input, auto: true, storyboard: false });
    const receipt = text(result);
    expect(receipt).toContain("Pacing advice");
    expect(receipt).toContain(warning.message);
    expect(JSON.parse(receipt.match(/```json\n(.*?)\n```/s)![1])).toEqual(generatedSteps);
    expect(result.details).toMatchObject({ pacingWarnings: [warning], generatedSteps, imageAttached: false });
  });

  it("attaches a verified small storyboard and distinguishes playback-only positions from static review", async () => {
    const result = await tool("drawio_animate", { input }, { model: vision });
    expect(result.content[1]).toEqual({ type: "image", mimeType: "image/png", data: TINY_PNG });
    expect(result.details).toMatchObject({ storyboardSha256: sha256(png), imageAttached: true });
    expect(text(result)).toMatch(/playback-only.*SVG/);
  });
});

describe("registered commands", () => {
  it.each([true, false])("submits exactly one workflow with follow-up delivery (session busy: %s)", async (busy) => {
    const sendUserMessage = vi.fn((_message: string, policy?: { deliverAs: "followUp" }) => {
      if (busy && !policy) throw new Error("Streaming requires a delivery policy");
    });
    drawme({ ...wired.pi, sendUserMessage } as unknown as ExtensionAPI);
    await wired.commands.get("drawme")!.handler("a diagram of the release process", { isIdle: () => !busy });
    expect(sendUserMessage).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("a diagram of the release process"), { deliverAs: "followUp" });
    const message = sendUserMessage.mock.calls[0][0];
    expect(message).toContain("process-local");
    expect(message).toContain("Animate failed:");
    expect(message).toContain("unchecked");
    expect(message).toContain("allow at most 8 correction retries");
  });

  it("only directs indexed preview and final exports when the renderer supports page selection", async () => {
    const { handler } = wired.commands.get("drawme")!;
    for (const version of ["30.2.4", "32.4.1"]) {
      vi.mocked(resolveBinary).mockResolvedValueOnce({ available: true, binary, version, supportsMermaid: true, supportsLayout: true });
      await handler("a two-page diagram", { cwd });
    }
    const [older, capable] = wired.sent.map((workflow) => workflow.split("\n"));
    const step = (workflow: string[], n: number) => workflow.find((line) => line.startsWith(`${n}. **`));
    expect(step(older, 1)).toContain("Mermaid import: supported; --layout: supported");
    expect(step(older, 5)).toMatch(/omit `pageIndex`.*first page.*32\.4\.1/i);
    expect(step(older, 9)).toMatch(/without `pageIndex`.*first page.*32\.4\.1/i);
    expect(step(older, 9)).toContain("Do not substitute the first page for a requested later page");
    expect(step(older, 5)).not.toContain("one preview per page with `pageIndex`");
    expect(step(older, 9)).not.toContain("export each page with `pageIndex`");
    expect(step(capable, 5)).toContain("one preview per page with `pageIndex`");
    const final = step(capable, 9);
    expect(final).toContain("export each page with `pageIndex` and a distinct `output`");
    expect(final).toMatch(/`auto: true`.*explicit `steps`.*`input` alone.*up to 12.*mid-step.*playback-only/);
  });

  it("reports separately detected capabilities and actionable absence in the check command", async () => {
    const notify = vi.fn();
    const ctx = { cwd, ui: { notify } };
    vi.mocked(resolveBinary).mockResolvedValueOnce({ available: true, binary, version: "30.2.4", supportsMermaid: true, supportsLayout: true });
    vi.mocked(resolveBinary).mockResolvedValueOnce({ available: true, binary, version: "30.0.4", supportsMermaid: false, supportsLayout: false });
    vi.mocked(resolveBinary).mockResolvedValueOnce({ available: false, unavailableReason: "wsl-windows" });
    const { handler } = wired.commands.get("drawme-check")!;
    await handler("", ctx);
    await handler("", ctx);
    await handler("", ctx);
    expect(notify).toHaveBeenNthCalledWith(1, expect.stringMatching(/30\.2\.4.*fixture-drawio.*Mermaid.*supported.*layout.*supported/is), "info");
    expect(notify).toHaveBeenNthCalledWith(2, expect.stringMatching(/30\.0\.4.*Mermaid.*unsupported.*layout.*unsupported/is), "info");
    expect(notify).toHaveBeenNthCalledWith(3, expect.stringMatching(/install native Linux draw\.io in WSL/i), "error");
  });

  it("anchors one-shot export and explains how to reuse stored motion in its help", async () => {
    const notify = vi.fn();
    const ctx = { cwd, ui: { notify } };
    const { handler } = wired.commands.get("drawme-export")!;
    await handler("source.drawio animated-svg", ctx);
    expect(exportDiagram).toHaveBeenCalledWith({ input, format: "svg", animated: true, mode: "final" });
    await handler("", ctx);
    expect(notify).toHaveBeenLastCalledWith(expect.stringMatching(/native.*drawio_animate.*input.*omit steps/is), "info");
  });
});
