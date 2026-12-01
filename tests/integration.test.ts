/** End-to-end checks at the Pi registration boundary using controlled renderer fixtures. */
import { isolateRendererDiscovery, makePortableCli, renderImage } from "./portable-cli";
import { afterEach, describe, it, expect, vi } from "vitest";
import { writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import drawme from "../src/index";
import { AUTOMATIC_CORRECTION_LIMIT } from "../src/workflow";
import { makeMockPi, SAMPLE_DIAGRAM, textOf, TINY_PNG, withTempDir } from "./fixtures";

const FAKE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100px" height="50px" viewBox="0 0 100 50"/>';
const VISION_MODEL = { input: ["text", "image"] };
const TEXT_ONLY_MODEL = { input: ["text"] };
const pngImage = { type: "image", mimeType: "image/png", data: TINY_PNG };
const READER_REQUEST = "a Multi-color user journey at 820 px: when a review finds a problem, correct it and return to validation";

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

async function sentReaderWorkflow(dir: string, { commands, pi, sent }: ReturnType<typeof register>) {
  const delivery = vi.spyOn(pi, "sendUserMessage");
  await commands.get("drawme")!.handler(READER_REQUEST, { cwd: dir });
  expect(sent).toHaveLength(1);
  expect(delivery.mock.calls).toEqual([[sent[0], { deliverAs: "followUp" }]]);
  const workflow = sent[0].split("\n# Packaged references", 1)[0];
  expect(workflow).toContain(`> ${READER_REQUEST}`);
  return workflow;
}

function workflowSection(workflow: string, startHeading: string, endHeading: string) {
  const start = workflow.indexOf(startHeading);
  const end = workflow.indexOf(endHeading);
  expect(start, `missing workflow heading: ${startHeading}`).toBeGreaterThanOrEqual(0);
  expect(end, `${endHeading} must follow ${startHeading}`).toBeGreaterThan(start);
  return workflow.slice(start + startHeading.length, end);
}

function expectInstruction(text: string, pattern: RegExp, obligation: string) {
  expect.soft(pattern.test(text), obligation).toBe(true);
}

function expectReaderWidthPreview(instructions: string, stage: string) {
  const sentences = instructions.split(/(?<=[.!?])\s+|\n+/);
  const widthParameter = /[`"']width[`"']|\bwidth\s*[:=]|\bwidth (?:parameter|argument|option)\b/i;
  const widthFromPlan = /\b(?:recorded|planned|intended|chosen|brief['’]s|plan['’]s)\s+(?:(?:display|viewing|reading|reader)\s+)?width\b|\b(?:from|in) (?:the )?(?:reader(?:['’]s)? brief|plan)\b/i;
  const widthAssignment = /\b(?:pass|provide|set|use|supply|specify|request|match(?:es)?|with)\b|\b(?:preview|drawio_export)\b[^.!?\n]*\bwidth[`"']?\s*[:=]/i;
  // A review question mentioning width is not an instruction to pass the tool argument.
  expect.soft(sentences.some((sentence) =>
    !sentence.trimEnd().endsWith("?") && widthParameter.test(sentence) && widthFromPlan.test(sentence) && widthAssignment.test(sentence),
  ), `${stage} binds the preview width parameter to the recorded reader width`).toBe(true);
  const wholePage = /\b(?:whole|full|entire)[- ]page\b|\bpage as a whole\b/i;
  const atViewingSize = /\bat\s+(?:(?:(?:the|its|this|that)\s+)?(?:(?:same|intended|recorded|planned|target)\s+)?(?:(?:display|viewing|reading)\s+)?(?:width|size|scale)|\d+\s*px)\b/i;
  expect.soft(sentences.some((sentence) =>
    /\b(?:inspect|view|look at|read|check|review)\b/i.test(sentence) && wholePage.test(sentence) && atViewingSize.test(sentence),
  ), `${stage} inspects the whole page at that width`).toBe(true);
  expect.soft(sentences.some((sentence) =>
    /\b(?:if|when|unless|otherwise)\b/i.test(sentence) && /\blegibility\b/i.test(sentence) &&
    /\b(?:width|size|scale|view)\b/i.test(sentence) &&
    /\b(?:unverified|not verified|could not be verified|could not verify|cannot verify|not verifiable)\b/i.test(sentence),
  ), `${stage} reports legibility as unverified if the view is unavailable`).toBe(true);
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

  it("/drawme injects the gated multi-pass, fully autonomous workflow", () => withRegistered(async (dir, { commands, sent }) => {
    vi.stubEnv("DRAWME_DRAWIO_BINARY", await makePortableCli(dir));
    await commands.get("drawme")!.handler("a flowchart of login", { cwd: dir });
    expect(sent).toHaveLength(1);
    const workflow = sent[0];
    expect(workflow).toContain("a flowchart of login");
    const passes = [
      "Pass 1 — fit and sizing", "Pass 2 — element placement", "Pass 3 — connections", "Pass 4 — typography, semantics, and regression",
    ];
    const order = passes.map((pass) => workflow.indexOf(pass));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));

    for (const instruction of [
      // Each pass answers its questions explicitly and gates the next one.
      "does the diagram fit its page, and does the canvas or any element need resizing?",
      "is every element positioned correctly, and is there a visibly better arrangement?",
      "anchored to the middle of the element side it faces wherever possible?",
      "re-pin an exit or entry to the suggested facing side",
      "Do not start the next pass until every finding of the current one is verified",
      "every pass must be complete before final export", "structured critique",
      // The critique narrows problems to cells and verifies fixes visually.
      "Read every label word for word", "Trace every edge from source to target", "numbered ledger",
      "what is visibly wrong and where in the image", "**fixed**", "**not fixed**", "**regressed**",
      "Never mark a finding fixed because the XML changed",
      // Multi-page files are reviewed and exported page by page.
      "for a multi-page file, export one preview per page with `pageIndex`",
      "export each page with `pageIndex` and a distinct `output`",
      "states whether the preview image is attached", "Image attached", "Image NOT attached",
      "rendered inspection was skipped",
      "call `drawio_validate` immediately after authoring and after every later XML edit",
      // Canvas fitting and motion still use the same staged workflow.
      "drawio_fit_canvas", "do NOT fix page dimensions up front", "never shrink or squeeze elements",
      "plan an animated SVG", "persistent connector flow", "portable page sequence",
      "the PNG preview is intentionally static", "`animated: true`", "`Animation verified`",
      "static PNG fallback", "`drawio_animate`", "storyboard frame by frame",
      // The style reference is pre-loaded and review is fully autonomous.
      "Pick one style preset", "## Reference: style presets", "## Light (default)",
      "Never choose Dark or Multi-color on your own", `allow at most ${AUTOMATIC_CORRECTION_LIMIT} correction retries`,
      "fully autonomous", "never pause to ask for approval",
      "<name>.review-fit.png", "<name>.review-layout.png", "<name>.review-connectors.png", "<name>.review.png",
      // The CLI check and topic references are embedded; troubleshooting stays on demand.
      "report failures as a text result", "CLI status (already checked",
      "# Packaged references (pre-loaded — do not re-read these files)",
      "## Reference: diagram types (pre-loaded from", "## Reference: XML authoring (pre-loaded from",
      "troubleshooting.md` (the one reference kept on-demand)",
    ]) expect(workflow).toContain(instruction);
    expect(workflow).not.toMatch(/approval before|explicit user approval|wait for approval|agent|Before starting, read|first read/i);
    expect(workflow).toMatch(/(?:cannot|can.t) view images|image (?:support|capability)/i);
    expect.soft(/(?:auto-rout|unchecked rout)/i.test(workflow), "workflow distinguishes unchecked routes").toBe(true);
    expect.soft(/(?:process[- ]local|(?:current|running|same) (?:Pi )?process)/i.test(workflow), "workflow describes process-local preview tracking").toBe(true);
    expect(workflow.includes("only the latest review image remains"), "workflow must not promise on-disk retention").toBe(false);
  }));

  it("/drawme delivers the reader brief, width-aware review and correction, and structural-only fallback", () => withRegistered(async (dir, mock) => {
    vi.stubEnv("DRAWME_DRAWIO_BINARY", await makePortableCli(dir));
    const workflow = await sentReaderWorkflow(dir, mock);
    expect(workflowSection(workflow, "1. **CLI status", "2. **Plan**")).toContain("Mermaid import: supported");

    const plan = workflowSection(workflow, "2. **Plan**", "3. **Author**");
    expectInstruction(plan, /\breader(?:['’]s)?\b[^.!?\n]*\bquestion\b|\bquestion\b[^.!?\n]*\breader\b/i, "Plan records a reader question");
    expectInstruction(plan, /\btype\b/i, "Plan names the diagram type");
    expectInstruction(plan, /\bscope\b/i, "Plan names the diagram scope");
    expectInstruction(plan, /\b(?:intended|planned|target)\s+(?:(?:display|viewing|reading)\s+)?width\b/i, "Plan records the intended display width");
    expectInstruction(plan, /\bassum(?:e|ed|ption)\b/i, "Plan states an assumption if no width is supplied");

    const review = workflowSection(workflow, "5. **Visual review", "Pass 1 — fit and sizing");
    expect(review).toContain("**Image attached**");
    expectInstruction(review, /`drawio_export`[^.!?\n]*\bmode\b[^.!?\n]*\bpreview\b/i, "Review uses drawio_export in preview mode");
    expectReaderWidthPreview(review, "Each review pass");
    const fit = workflowSection(workflow, "Pass 1 — fit and sizing", "Pass 2 — element placement");
    expectInstruction(fit, /\b(?:read|legib\w*)\b[^.!?\n]*\b(?:width|size|scale)\b/i, "Fit checks legibility at reading scale");
    const placement = workflowSection(workflow, "Pass 2 — element placement", "Pass 3 — connections");
    const connections = workflowSection(workflow, "Pass 3 — connections", "Pass 4 — typography, semantics, and regression");
    expectInstruction(connections, /\b(?:trace|follow)\b[^.!?\n]*\bsource\b[^.!?\n]*\btarget\b/i, "Connections trace the relationship from source to target");
    expectInstruction(`${placement}\n${connections}`, /\b(?:trace\w*|meaning|direction)\b[^.!?\n]*\b(?:over|before|not|rather than|ahead of|more important than)\b[^.!?\n]*\bsymmetr\w*\b|\bsymmetr\w*\b[^.!?\n]*\b(?:never|not|secondary|subordinate)\b[^.!?\n]*\b(?:trace\w*|meaning|direction)\b/i,
      "Traceability takes precedence over symmetry");

    const holistic = workflowSection(workflow, "Pass 4 — typography, semantics, and regression", "**Image NOT attached**");
    const readerReview = `${connections}\n${holistic}`;
    expectInstruction(readerReview, /\b(?:named|selected|chosen|planned)\s+(?:relationship|relation|edge|path)\b/i,
      "Review follows the reader brief's named relationship");
    expectInstruction(readerReview, /\b(?:trace|follow|read|identify|answer|check|state)\b[^.!?\n]*\bconditions?\b/i,
      "Review reads the named relationship's condition");
    expectInstruction(readerReview, /\b(?:render|image|preview)\b[^.!?\n]*\b(?:first|before|then|without)\b|\bfirst\b[^.!?\n]*\b(?:render|image|preview)\b/i,
      "Review tries to follow the relationship from the image before checking the source or request");
    expectInstruction(holistic, /\b(?:cross[- ]check|confirm|check)\b[^.!?\n]*\b(?:request(?:ed)?|facts|brief)\b/i,
      "Holistic review checks the diagram against requested facts");
    expectInstruction(holistic, /\b(?:actual|adjacent)\b[^.!?\n]*\b(?:backgrounds?|colou?rs?|fills?)\b/i,
      "Contrast uses the actual adjacent paint");
    expectInstruction(holistic, /\b4\.5\s*:\s*1\b[^.!?\n]*\btext\b|\btext\b[^.!?\n]*\b4\.5\s*:\s*1\b/i, "Contrast includes the 4.5:1 text reference");
    expectInstruction(holistic, /(?<![\d.])3\s*:\s*1\b[^.!?\n]*\blarge text\b|\blarge text\b[^.!?\n]*(?<![\d.])3\s*:\s*1\b/i,
      "Contrast includes the 3:1 large-text reference");
    expectInstruction(holistic, /(?<![\d.])3\s*:\s*1\b[^.!?\n]*\bessential\b|\bessential\b[^.!?\n]*(?<![\d.])3\s*:\s*1\b/i,
      "Contrast includes the 3:1 essential-graphics reference");
    expectInstruction(holistic, /\b(?:non[- ]colou?r|beyond (?:colou?r|hue)|(?:colou?r|hue) alone|not (?:just|only) (?:colou?r|hue)|without (?:colou?r|hue))\b/i,
      "Roles and meaning remain distinguishable without hue");
    expectInstruction(holistic, /\b(?:names?|shapes?|line (?:patterns?|styles?)|dashes)\b/i, "Review asks for a non-color cue such as a name, shape or line pattern");

    const textOnly = workflowSection(workflow, "**Image NOT attached**", "6. **Fix and verify");
    expect(textOnly).toContain("`drawio_validate`");
    expect(textOnly).toContain("`drawio_explain`");
    expectInstruction(textOnly, /\bskip the visual passes\b[^\n]*\b(?:inspection|review) was skipped\b/i, "No attachment means report structural-only review");
    expectInstruction(textOnly, /\b(?:do not|never)\b[^.!?\n]*\b(?:describe|judge|claim)\b[^.!?\n]*\b(?:renders?|visual\w*|inspection)\b/i,
      "No attachment means no claim to visual inspection");

    const correction = workflowSection(workflow, "6. **Fix and verify", "7. **Correction limit**");
    expectInstruction(correction, /\bvalidat\w*\b[^.!?\n]*\b(?:re-export|replacement)\b[^.!?\n]*\bpreview\b/i,
      "Corrections validate edits before a replacement preview");
    expectReaderWidthPreview(correction, "Each replacement preview");
    expectInstruction(correction, /\b(?:only if|only when)\b[^.!?\n]*\bcomparable\b/i, "Only comparable attachments may be compared");

    const delivery = workflowSection(workflow, "9. **Final export**", "Failure handling:");
    expectInstruction(delivery, /\bmode:\s*"final"[^.!?\n]*\bdefault PNG\b/i, "Review widths do not replace the ordinary final export mode/default format");
    expectInstruction(delivery, /\bweb\b[^.!?\n]*\b(?:identif\w*|alt[- ]text)\b/i, "Web delivery provides a short identification");
    expectInstruction(delivery, /\b(?:text|textual|written)\b[^.!?\n]*\b(?:relationships?|connections?)\b/i, "Web delivery provides a text account of essential relationships");
  }));

  it("/drawme keeps XML and validation but skips rendering when Desktop is unavailable", () => withRegistered(async (dir, mock) => {
    vi.stubEnv("DRAWME_DRAWIO_BINARY", undefined);
    isolateRendererDiscovery(dir);
    const workflow = await sentReaderWorkflow(dir, mock);
    const noCli = workflowSection(workflow, "1. **CLI status", "2. **Plan**");
    expectInstruction(noCli, /\b(?:author|write|create)\b[^\n]*\bXML\b/i, "Without Desktop still author native XML");
    expectInstruction(noCli, /\bvalidat\w*\b/i, "Without Desktop still validate the source");
    for (const activity of ["conversion", "layout", "previews?", "visual review", "exports?"]) {
      expectInstruction(noCli, new RegExp(`\\bskip\\b[^.!?\\n]*\\b${activity}\\b`, "i"), `Without Desktop skip ${activity}`);
    }
  }));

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
