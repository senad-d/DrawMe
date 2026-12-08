import { createHash } from "node:crypto";
import { renameSync } from "node:fs";
import { link, mkdtemp, open, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { DOMParser } from "@xmldom/xmldom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { animateDiagram } from "../src/animate";
import type { DomEl } from "../src/dom";
import { exportDiagram } from "../src/drawio";
import { fitCanvasFile } from "../src/fitcanvas";
import * as motion from "../src/motion";
import { MOTION_ATTRIBUTE, readStoredMotion, selectPage } from "../src/motion";
import { MOTION_TAG } from "../src/motion-contract";
import { invokeRenderer, resolveBinary } from "../src/renderer";
import * as storyboard from "../src/storyboard";
import { TINY_PNG } from "./fixtures";

vi.mock("../src/renderer", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/renderer")>(), invokeRenderer: vi.fn(), resolveBinary: vi.fn(),
}));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open) };
});

const actualRename = (await vi.importActual<typeof import("node:fs")>("node:fs")).renameSync;
const actualOpen = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).open;
const PNG = Buffer.from(TINY_PNG, "base64");
const binary = "transaction-fixture";
const page = (name: string, id: string) => `<diagram name="${name}"><mxGraphModel page="1" pageHeight="500" pageWidth="600"><root>
<mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="${id}" vertex="1" parent="1"><mxGeometry x="100" y="100" width="80" height="40" as="geometry"/></mxCell>
</root></mxGraphModel></diagram>`;
const original = `<mxfile>${page("First", "a")}${page("Second", "b")}</mxfile>\n`;
const stepsFor = (id: string) => [{ effect: "fadeIn", cells: [id], duration: 200 }];
let dir: string;
let input: string;

function renderArgs(args: string[]) {
  const output = args.indexOf("-o") + 1;
  const pick = args.indexOf("--page-index");
  return { target: args[output], source: args[output + 1], format: args[args.indexOf("-f") + 1], pageIndex: pick < 0 ? 1 : Number(args[pick + 1]) };
}

async function render(_bin: string, args: string[], png = PNG) {
  const { target, source, format, pageIndex } = renderArgs(args);
  if (format === "png") await writeFile(target, png);
  else {
    const xml = await readFile(source, "utf8");
    const { name, model } = selectPage(parse(xml), pageIndex);
    const ids = Array.from((model as unknown as ReturnType<typeof DOMParser.prototype.parseFromString>).getElementsByTagName("mxCell"))
      .filter((cell) => cell.getAttribute("vertex") === "1").map((cell) => cell.getAttribute("id"));
    await writeFile(target, `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><title>${name}</title>
${ids.map((id) => `<g data-cell-id="${id}"><rect width="50" height="20"/></g>`).join("")}</svg>`);
  }
  return `fixture ${format}`;
}

function parse(xml: string): DomEl {
  return new DOMParser().parseFromString(xml, "text/xml").documentElement as unknown as DomEl;
}

function gate() {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => { release = resolve; });
  return { reached, release };
}

function queueSignal() {
  const controller = new AbortController();
  const queued = gate();
  const add = controller.signal.addEventListener.bind(controller.signal);
  vi.spyOn(controller.signal, "addEventListener").mockImplementation((...args) => { add(...args); queued.release(); });
  return { signal: controller.signal, queued: queued.reached };
}

function pngChunk(name: string, data: Buffer) {
  const tagAndData = Buffer.concat([Buffer.from(name), data]);
  const prefix = Buffer.alloc(4);
  const suffix = Buffer.alloc(4);
  prefix.writeUInt32BE(data.length);
  suffix.writeUInt32BE(crc32(tagAndData));
  return Buffer.concat([prefix, tagAndData, suffix]);
}

function tallPng(width: number, embedded = false) {
  const height = 3000;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // grayscale, full scanlines
  const text = embedded ? [pngChunk("tEXt", Buffer.from(`mxGraphModel\0${original}`))] : [];
  return Buffer.concat([PNG.subarray(0, 8), pngChunk("IHDR", ihdr), ...text,
    pngChunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))), PNG.subarray(-12)]);
}

async function expectNoStages() {
  expect((await readdir(dir)).filter((name) => name.startsWith(".drawme-"))).toEqual([]);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "drawme animation transaction "));
  input = join(dir, "source.drawio");
  await writeFile(input, original);
  vi.mocked(resolveBinary).mockReset().mockResolvedValue({ available: true, binary, version: "32.4.1" });
  vi.mocked(invokeRenderer).mockReset().mockImplementation((bin, args) => render(bin, args));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(renameSync).mockReset().mockImplementation(actualRename);
  vi.mocked(open).mockReset().mockImplementation(actualOpen);
  await rm(dir, { recursive: true, force: true });
});

it("serializes two overlapping page saves through hard-link aliases and renders each staged page", async () => {
  const alias = join(dir, "linked source.drawio");
  await link(input, alias);
  const firstOutput = join(dir, "view.one.svg");
  const secondOutput = join(dir, "view.two.svg");
  const entered = gate();
  const release = gate();
  let boardCount = 0;
  const boardBytes = [PNG, tallPng(1000)];
  vi.mocked(invokeRenderer).mockImplementation(async (bin, args) => {
    const { format, source, pageIndex } = renderArgs(args);
    if (format === "svg" && pageIndex === 1) {
      entered.release();
      await release.reached;
    }
    if (format === "svg") {
      expect(readStoredMotion(selectPage(parse(await readFile(source, "utf8")), pageIndex).model)).not.toBeNull();
      expect(dirname(source)).toBe(dir); // Relative source resources are not relocated to a temp directory.
    }
    return render(bin, args, format === "png" ? boardBytes[boardCount++] : undefined);
  });
  const first = animateDiagram({ input, output: firstOutput, pageIndex: 1, steps: stepsFor("a"), binary });
  const q = queueSignal();
  let second: ReturnType<typeof animateDiagram> | undefined;
  try {
    await entered.reached;
    expect(await readFile(input, "utf8")).toBe(original);
    second = animateDiagram({ input: alias, output: secondOutput, pageIndex: 2, steps: stepsFor("b"), binary, signal: q.signal });
    expect(await Promise.race([q.queued.then(() => "queued"), second.then(() => "bypassed")])).toBe("queued");
    expect(invokeRenderer).toHaveBeenCalledTimes(1);
  } finally {
    release.release();
    await Promise.all([first, second]);
  }
  const [a, b] = await Promise.all([first, second!]);
  expect(a).toMatchObject({ saved: true, page: "First", storyboard: `${firstOutput}.page-1.frames.png` });
  expect(b).toMatchObject({ saved: true, page: "Second", storyboard: `${secondOutput}.page-2.frames.png` });
  const saved = await readFile(input, "utf8");
  expect(await readFile(alias, "utf8")).toBe(saved);
  expect(JSON.parse(readStoredMotion(selectPage(parse(saved), 1).model)!)).toEqual([MOTION_TAG, { steps: stepsFor("a") }]);
  expect(JSON.parse(readStoredMotion(selectPage(parse(saved), 2).model)!)).toEqual([MOTION_TAG, { steps: stepsFor("b") }]);
  expect(await readFile(a.output, "utf8")).toContain('data-cell-id="a"');
  expect(await readFile(b.output, "utf8")).toContain('data-cell-id="b"');
  expect(await readFile(a.storyboard!)).toEqual(boardBytes[0]);
  expect(await readFile(b.storyboard!)).toEqual(boardBytes[1]);
  expect(b.storyboardSha256).toBe(createHash("sha256").update(boardBytes[1]).digest("hex"));
  await expectNoStages();
});

it("waits for a competing in-place fit on an equivalent diagram before reading and saving motion", async () => {
  const alias = join(dir, "fit-alias.drawio");
  await link(input, alias);
  const entered = gate();
  const release = gate();
  vi.mocked(open).mockImplementationOnce(async (...args) => {
    entered.release();
    await release.reached;
    return actualOpen(...args);
  });
  const fit = fitCanvasFile({ input: alias, margin: 20 });
  const q = queueSignal();
  let animate: ReturnType<typeof animateDiagram> | undefined;
  try {
    await entered.reached;
    animate = animateDiagram({ input, steps: stepsFor("a"), binary, storyboard: false, signal: q.signal });
    expect(await Promise.race([q.queued.then(() => "queued"), animate.then(() => "bypassed")])).toBe("queued");
    expect(invokeRenderer).not.toHaveBeenCalled();
  } finally {
    release.release();
    await Promise.all([fit, animate]);
  }
  expect(await fit).toMatchObject({ changed: true });
  expect(await animate).toMatchObject({ saved: true });
  const edited = await readFile(input, "utf8");
  expect(edited).toContain('pageWidth="120"');
  expect(edited).toContain(MOTION_ATTRIBUTE);
  expect(await readFile(alias, "utf8")).toBe(edited);
});

it("keeps independent final boards for the same SVG on another page or another SVG on the same page", async () => {
  const fallback = join(dir, "source.storyboard.png");
  const a = await animateDiagram({ input, steps: stepsFor("a"), binary });
  expect(a.storyboard).toBe(fallback);
  const dotted = join(dir, "plan.v2.preview.svg");
  const aAgain = await animateDiagram({ input, output: dotted, binary });
  expect(aAgain).toMatchObject({ saved: false, storyboard: `${dotted}.page-1.frames.png` });
  vi.mocked(invokeRenderer).mockImplementation((bin, args) => render(bin, args, tallPng(1000)));
  const b = await animateDiagram({ input, pageIndex: 2, output: dotted, steps: stepsFor("b"), binary });
  expect(b.storyboard).toBe(`${dotted}.page-2.frames.png`);
  expect(await readFile(aAgain.storyboard!)).toEqual(PNG);
  expect(await readFile(fallback)).toEqual(PNG);
});

it("skips all storyboard sampling on legacy replay without a board, then reports only the selected states", async () => {
  const steps = Array.from({ length: 8 }, (_, i) => ({ effect: i % 2 === 0 ? "fadeIn" : "fadeOut", cells: ["a"], duration: 200 }));
  const value = JSON.stringify({ steps }).replaceAll('"', "&quot;");
  const xml = original.replace('<mxCell id="0"/>', `<UserObject id="0" drawmeMotion="${value}"><mxCell/></UserObject>`);
  await writeFile(input, xml);
  const review = vi.spyOn(storyboard, "reviewFrames");
  const compile = motion.compileMotion;
  vi.spyOn(motion, "compileMotion").mockImplementation((...args) => {
    const analysis = compile(...args);
    Object.defineProperty(analysis.compiled, "frames", { get() { throw new Error("legacy frame view read"); } });
    return analysis;
  });
  const plain = await animateDiagram({ input, binary, storyboard: false });
  expect(plain).toMatchObject({ saved: false, pacingWarnings: expect.arrayContaining([expect.objectContaining({ code: "entrance-duration" })]) });
  expect(plain).not.toHaveProperty("storyboardFramesTotal");
  expect(review).not.toHaveBeenCalled();
  const svg = await readFile(plain.output, "utf8");
  const withBoard = await animateDiagram({ input, binary });
  expect(review).toHaveBeenCalledTimes(1);
  expect(withBoard).toMatchObject({ saved: false, storyboardFrames: 12, storyboardFramesTotal: 17 });
  expect(await readFile(withBoard.output, "utf8")).toBe(svg);
  expect(await readFile(input, "utf8")).toBe(xml);
});

it("does not overwrite a replacement source or publish either artifact after the source changes during staging", async () => {
  const output = join(dir, "source.animated.svg");
  const board = join(dir, "source.storyboard.png");
  await writeFile(output, "prior svg");
  await writeFile(board, "prior board");
  const replacement = original.replace('name="First"', 'name="Replacement"');
  vi.mocked(invokeRenderer).mockImplementation(async (bin, args) => {
    const result = await render(bin, args);
    if (renderArgs(args).format === "png") {
      renameSync(input, join(dir, "previous.drawio"));
      await writeFile(input, replacement);
    }
    return result;
  });
  await expect(animateDiagram({ input, steps: stepsFor("a"), binary })).rejects.toThrow(/source.*changed/i);
  expect(await readFile(input, "utf8")).toBe(replacement);
  expect(await readFile(output, "utf8")).toBe("prior svg");
  expect(await readFile(board, "utf8")).toBe("prior board");
  await expectNoStages();
});

it("rejects invalid effective holds on new and reused motion and preserves source and prior output", async () => {
  const saved = await animateDiagram({ input, steps: stepsFor("a"), hold: 60_000, storyboard: false, binary });
  expect(saved.durationMs).toBe(60_200);
  const xml = await readFile(input);
  const output = await readFile(saved.output);
  vi.mocked(invokeRenderer).mockClear();
  for (const hold of [-1, 60_001]) {
    for (const steps of [undefined, stepsFor("a")]) {
      await expect(animateDiagram({ input, steps, hold, binary })).rejects.toThrow(/hold must be between 0 and 60000/);
    }
  }
  expect(invokeRenderer).not.toHaveBeenCalled();
  expect(await readFile(input)).toEqual(xml);
  expect(await readFile(saved.output)).toEqual(output);
  await expect(animateDiagram({ input, hold: 0, storyboard: false, binary })).resolves.toMatchObject({ saved: true, durationMs: 200 });
});

it("rejects static sequences before rendering or writing, with or without a storyboard", async () => {
  const output = join(dir, "previous.svg");
  await writeFile(output, "prior svg");
  for (const steps of [[{ effect: "wait", duration: 100 }], [{ effect: "dim", cells: ["a"], value: 1 }]]) {
    for (const storyboard of [false, true]) {
      await expect(animateDiagram({ input, output, steps, storyboard, binary })).rejects.toThrow(/no effective visual change/);
    }
  }
  expect(invokeRenderer).not.toHaveBeenCalled();
  expect(await readFile(input, "utf8")).toBe(original);
  expect(await readFile(output, "utf8")).toBe("prior svg");
});

it.each([
  ["malformed", () => Buffer.from("no image"), /not a complete PNG/],
  ["over-area", () => tallPng(2001), /pixel PNG limit/],
  ["editable", () => tallPng(1, true), /editable metadata/],
] as const)("keeps source, SVG, prior board and preview intact if the new board is %s", async (_name, bytes, diagnostic) => {
  const output = join(dir, "source.animated.svg");
  const board = join(dir, "source.storyboard.png");
  const preview = await exportDiagram({ input, mode: "preview", binary });
  await writeFile(output, "prior svg");
  await writeFile(board, "prior board");
  const bad = bytes();
  vi.mocked(invokeRenderer).mockImplementation((bin, args) => render(bin, args, bad));
  await expect(animateDiagram({ input, steps: stepsFor("a"), binary })).rejects.toThrow(diagnostic);
  expect(await readFile(input, "utf8")).toBe(original);
  expect(await readFile(output, "utf8")).toBe("prior svg");
  expect(await readFile(board, "utf8")).toBe("prior board");
  expect(await readFile(preview.output)).toEqual(PNG);
  await expectNoStages();
});

it("retains the final storyboard over an old tracked preview at that filename", async () => {
  const board = join(dir, "source.storyboard.png");
  await exportDiagram({ input, output: board, mode: "preview", binary });
  const large = tallPng(1000);
  vi.mocked(invokeRenderer).mockImplementation((bin, args) => render(bin, args, large));
  const result = await animateDiagram({ input, steps: stepsFor("a"), binary });
  expect(result.storyboard).toBe(board);
  expect(result.storyboardSha256).toBe(createHash("sha256").update(large).digest("hex"));
  await exportDiagram({ input, format: "svg", binary });
  expect(await readFile(board)).toEqual(large);
});

it.skipIf(process.platform === "win32")("refuses storyboard and SVG paths that resolve to the same entry before saving", async () => {
  const output = join(dir, "alias.svg");
  const board = `${output}.page-1.frames.png`;
  const target = join(dir, "shared-target");
  await symlink(relative(dir, target), output);
  await symlink(relative(dir, target), board);
  await expect(animateDiagram({ input, output, steps: stepsFor("a"), binary })).rejects.toThrow(/same output file/);
  expect(await readFile(input, "utf8")).toBe(original);
  await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  await expectNoStages();
});

it.skipIf(process.platform === "win32")("refuses case-variant links to one initially absent publication entry", async () => {
  const output = join(dir, "alias.svg");
  const board = `${output}.page-1.frames.png`;
  const parent = await realpath(dir);
  const svgTarget = join(parent, "Result");
  const boardTarget = join(parent, "result");
  await symlink("Result", output);
  await symlink("result", board);
  // Model case-insensitive replacement on Linux too: both renames target one entry,
  // even though they start out as dangling links with distinct target spellings.
  vi.mocked(renameSync).mockImplementation((from, to) => actualRename(from, to === svgTarget ? boardTarget : to));

  await expect(animateDiagram({ input, output, steps: stepsFor("a"), binary })).rejects.toThrow(/same output file/);
  expect(await readFile(input, "utf8")).toBe(original);
  await expect(stat(output)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(stat(board)).rejects.toMatchObject({ code: "ENOENT" });
  await expectNoStages();
});

it("allows distinct publication entries that happen to be hard links to the same previous artifact", async () => {
  const output = join(dir, "paired.svg");
  const board = `${output}.page-1.frames.png`;
  await writeFile(output, "prior artifact");
  await link(output, board);
  await expect(animateDiagram({ input, output, steps: stepsFor("a"), binary })).resolves.toMatchObject({ saved: true, storyboard: board });
  expect(await readFile(output, "utf8")).toContain('data-drawme-animation="motion"');
  expect(await readFile(board)).toEqual(PNG);
});

it("cleans up both stages and leaves all previous files intact when canceled during the board render", async () => {
  const output = join(dir, "source.animated.svg");
  const board = join(dir, "source.storyboard.png");
  const preview = await exportDiagram({ input, mode: "preview", binary });
  await writeFile(output, "prior svg");
  await writeFile(board, "prior board");
  const renderedBoard = gate();
  const release = gate();
  const controller = new AbortController();
  vi.mocked(invokeRenderer).mockImplementation(async (bin, args, signal) => {
    const result = await render(bin, args);
    if (renderArgs(args).format === "png") {
      expect(signal).toBe(controller.signal);
      renderedBoard.release();
      await release.reached;
    }
    return result;
  });
  const attempt = expect(animateDiagram({ input, steps: stepsFor("a"), binary, signal: controller.signal }))
    .rejects.toMatchObject({ name: "AbortError" });
  try {
    await renderedBoard.reached;
    expect(await readFile(input, "utf8")).toBe(original);
  } finally {
    controller.abort();
    release.release();
    await attempt;
  }
  expect(await readFile(input, "utf8")).toBe(original);
  expect(await readFile(output, "utf8")).toBe("prior svg");
  expect(await readFile(board, "utf8")).toBe("prior board");
  expect(await readFile(preview.output)).toEqual(PNG);
  await expectNoStages();
  await expect(animateDiagram({ input, steps: stepsFor("a"), binary, storyboard: false })).resolves.toMatchObject({ saved: true });
});
