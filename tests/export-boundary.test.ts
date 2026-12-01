import { ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, relative } from "node:path";
import { PassThrough } from "node:stream";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportDiagram, prepareExport } from "../src/drawio";
import { DEFAULT_XML_BYTES, withDiagramFiles } from "../src/diagram-files";
import { TINY_PNG } from "./fixtures";

vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:child_process")>(), spawn: vi.fn(),
}));

const actualSpawn = (await vi.importActual<typeof import("node:child_process")>("node:child_process")).spawn;
const PNG = Buffer.from(TINY_PNG, "base64");
const binary = "controlled-drawio";
const graph = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
<mxCell id="a" vertex="1" parent="1"><mxGeometry x="20" y="20" width="80" height="40" as="geometry"/></mxCell></root></mxGraphModel>`;
const svg = (label = "Rendered") => `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><text>${label}</text></svg>`;
let dir: string;
let input: string;

function childResult(work: () => void | Promise<void>, stdout = "", stderr = "", exit = 0) {
  const child = Object.assign(new ChildProcess(), { stdout: new PassThrough(), stderr: new PassThrough() });
  queueMicrotask(() => {
    void Promise.resolve().then(work).then(() => {
      child.stdout.end(Buffer.from(stdout));
      child.stderr.end(Buffer.from(stderr));
      child.emit("close", exit, null);
    }, (error) => child.emit("error", error));
  });
  return child;
}

function mockExport(render: (target: string, args: readonly string[]) => void | Promise<void>, version = "32.4.1") {
  vi.mocked(spawn).mockImplementation((bin, argv) => {
    if (bin !== binary) return childResult(() => {}, "", "", 1);
    const args = argv ?? [];
    if (args.includes("--version")) return childResult(() => {}, `${version}\n`);
    return childResult(() => render(args[args.indexOf("-o") + 1], args));
  });
}

function chunk(name: string, data: Buffer) {
  const result = Buffer.concat([Buffer.alloc(4), Buffer.from(name), data, Buffer.alloc(4)]);
  result.writeUInt32BE(data.length);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

function testPng(width: number, height: number, editable = false) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // grayscale, no interlace
  const text = editable ? [chunk("tEXt", Buffer.from(`mxGraphModel\0${graph}`))] : [];
  return Buffer.concat([PNG.subarray(0, 8), chunk("IHDR", header), ...text,
    chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))), PNG.subarray(-12)]);
}

function gate() {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => { release = resolve; });
  return { reached, release };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "drawme export boundary "));
  input = join(dir, "-two pages.drawio");
  await writeFile(input, `<mxfile><diagram name="First">${graph}</diagram><diagram name="Second">compressed-payload</diagram></mxfile>`);
  vi.stubEnv("DISPLAY", ":0");
  if (process.getuid) vi.spyOn(process, "getuid").mockReturnValue(1000);
  if (process.geteuid) vi.spyOn(process, "geteuid").mockReturnValue(1000);
  vi.mocked(spawn).mockReset();
  mockExport((output, args) => writeFile(output, args.includes("svg") ? svg() : PNG));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

it("selects real pages even when one has no measurable model, before invoking the CLI for an invalid index", async () => {
  const output = join(dir, "page.svg");
  mockExport((target, args) => writeFile(target, svg(args[args.indexOf("--page-index") + 1] === "2" ? "Second" : "First")));
  for (const [pageIndex, name] of [[1, "First"], [2, "Second"]] as const) {
    await exportDiagram({ input, output, format: "svg", pageIndex, binary });
    expect(await readFile(output, "utf8")).toContain(`<text>${name}</text>`);
  }
  const previous = await readFile(output);
  vi.mocked(spawn).mockClear();
  for (const pageIndex of [0, 1.9, 3]) {
    await expect(exportDiagram({ input, output, format: "svg", pageIndex, binary })).rejects.toThrow(/pageIndex/);
  }
  expect(spawn).not.toHaveBeenCalled();
  expect(await readFile(output)).toEqual(previous);
});

it.each(["26.2.15", "27.0.2"])("requires the verified indexing convention, but still exports unindexed on %s", async (version) => {
  const output = join(dir, "now.svg");
  await writeFile(input, graph); // Bare page counts as one.
  mockExport((target, args) => writeFile(target, svg(args.includes("--page-index") ? "Wrong" : "Old CLI")), version);
  await expect(exportDiagram({ input, output, format: "svg", pageIndex: 1, binary })).rejects.toThrow(/32\.4\.1/);
  expect(vi.mocked(spawn).mock.calls.map(([, args]) => args)).toEqual([["--version"]]);
  await expect(exportDiagram({ input, output, format: "svg", binary })).resolves.toMatchObject({ version });
  expect(await readFile(output, "utf8")).toContain("Old CLI");
});

it("checks file destinations, suffixes and JPEG embedding before invoking a renderer", async () => {
  const directory = join(dir, "output.pdf");
  await mkdir(directory);
  await expect(exportDiagram({ input, output: directory, format: "pdf", binary })).rejects.toThrow(/not a regular file/);
  await expect(exportDiagram({ input, output: join(dir, "wrong.jpg"), format: "png", binary })).rejects.toThrow(/suffix/);
  await expect(exportDiagram({ input, format: "jpg", embed: true, binary })).rejects.toThrow(/cannot embed/);
  expect(spawn).not.toHaveBeenCalled();
  const output = join(dir, "no suffix - plan");
  mockExport((target, args) => {
    expect(extname(target)).toBe(".png");
    expect(isAbsolute(target)).toBe(true);
    const renderInput = args[args.indexOf("-o") + 2];
    expect(isAbsolute(renderInput)).toBe(true);
    expect(relative(renderInput, input)).toBe("");
    expect(args).not.toContain("-e");
    return writeFile(target, PNG);
  });
  const relativeOutput = relative(process.cwd(), output);
  const result = await exportDiagram({ input: relative(process.cwd(), input), output: relativeOutput, format: "png", mode: "preview", embed: true, binary });
  expect(result).toMatchObject({ output: relativeOutput, embed: false });
  expect((await stat(output)).isFile()).toBe(true);
  expect(await readFile(output)).toEqual(PNG);
});

it("does not fall back to an unknown aspect ratio when diagram intake exceeds its read budget", async () => {
  await writeFile(input, " ".repeat(DEFAULT_XML_BYTES + 1));
  await expect(exportDiagram({ input, binary })).rejects.toMatchObject({ reason: "bytes" });
  expect(spawn).not.toHaveBeenCalled();
});

it("publishes a digest for the exact verified unembedded PNG bytes only on commit", async () => {
  const output = join(dir, "receipt.png");
  await writeFile(output, "prior");
  const bytes = testPng(1000, 3000);
  mockExport((target) => writeFile(target, bytes));
  await withDiagramFiles([input], undefined, async () => {
    const prepared = await prepareExport({ input, output, embed: false, binary }, input);
    try {
      expect(await readFile(output, "utf8")).toBe("prior");
      expect(prepared.commit().artifactSha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    } finally {
      await prepared.dispose();
    }
  });
  expect(await readFile(output)).toEqual(bytes);
  mockExport((target) => writeFile(target, PNG));
  await exportDiagram({ input, mode: "preview", binary });
  await exportDiagram({ input, embed: false, binary });
  expect(await readFile(output)).toEqual(bytes);
});

it("resizes an oversized preview once using the actual aspect and refuses otherwise", async () => {
  const output = join(dir, "review.png");
  const oversize = testPng(1000, 3000);
  const attempts: number[] = [];
  mockExport((target, args) => {
    const width = Number(args[args.indexOf("--width") + 1]);
    attempts.push(width);
    return writeFile(target, oversize);
  });
  await writeFile(output, PNG);
  await expect(exportDiagram({ input, output, mode: "preview", binary })).rejects.toThrow(/review side limit/);
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toBeLessThan(attempts[0]);
  expect(await readFile(output)).toEqual(PNG);
  expect((await readdir(dir)).sort()).toEqual(["-two pages.drawio", "review.png"]);
});

it.each([
  ["editable metadata", () => testPng(1, 1, true), /editable metadata/],
  ["over-area pixels", () => testPng(3000, 2001), /pixel PNG limit/],
  ["invalid PNG bytes", () => Buffer.from("not a png"), /not a complete PNG/],
] as const)("refuses %s in an unembedded stage before replacing a file", async (_name, bytes, diagnostic) => {
  const output = join(dir, "existing.png");
  await writeFile(output, PNG);
  mockExport((target) => writeFile(target, bytes()));
  await expect(exportDiagram({ input, output, mode: "preview", binary })).rejects.toThrow(diagnostic);
  expect(await readFile(output)).toEqual(PNG);
});

it("checks the actual JPEG frame dimensions even when the explicit request fits its budget", async () => {
  const output = join(dir, "existing.jpeg");
  // Minimal marker stream for the header reader: SOI, SOF0 (one component), SOS, scan byte, EOI.
  const frame = Buffer.from("ffd8ffc0000b0807d10bb801011100ffda0008010100003f0001ffd9", "hex");
  await writeFile(output, "prior");
  mockExport((target) => writeFile(target, frame));
  await expect(exportDiagram({ input, output, format: "jpg", width: 100, binary })).rejects.toThrow(/pixel JPG limit/);
  expect(await readFile(output, "utf8")).toBe("prior");
});

it("leaves outputs untouched if the final SVG callback adds an unresolved resource", async () => {
  const output = join(dir, "existing.svg");
  const preview = await exportDiagram({ input, mode: "preview", binary });
  await writeFile(output, "prior");
  await expect(exportDiagram({ input, output, format: "svg", binary }, (stage) =>
    writeFile(stage, svg().replace("</svg>", '<image href="file:///local-logo.png"/></svg>')),
  )).rejects.toThrow(/animated SVG verification failed.*re-embed/i);
  expect(await readFile(output, "utf8")).toBe("prior");
  expect(await readFile(preview.output)).toEqual(PNG);
});

it("discards child stderr instead of returning it in an export failure", async () => {
  vi.mocked(spawn).mockImplementation((_bin, args) => args?.includes("--version")
    ? childResult(() => {}, "32.4.1\n")
    : childResult(() => {}, "", "private renderer marker\n".repeat(15_000), 17));
  await expect(exportDiagram({ input, binary })).rejects.toThrow(/^draw\.io export failed: draw\.io renderer exited with code 17$/);
});

describe("export cancellation", () => {
  it("does not start a child for a queued abort and does not publish an aborted verifier", async () => {
    const output = join(dir, "existing.svg");
    const preview = await exportDiagram({ input, mode: "preview", binary });
    await writeFile(output, "prior");
    const entered = gate();
    const release = gate();
    const first = new AbortController();
    const second = new AbortController();
    const queued = gate();
    const add = second.signal.addEventListener.bind(second.signal);
    vi.spyOn(second.signal, "addEventListener").mockImplementation((...args) => { add(...args); queued.release(); });
    const active = exportDiagram({ input, output, format: "svg", binary, signal: first.signal }, async () => {
      entered.release();
      await release.reached;
    });
    const activeResult = expect(active).rejects.toMatchObject({ name: "AbortError" });
    try {
      await entered.reached;
      vi.mocked(spawn).mockClear();
      const waiting = exportDiagram({ input, output, format: "svg", binary, signal: second.signal });
      const aborted = expect(waiting).rejects.toMatchObject({ name: "AbortError" });
      await queued.reached;
      second.abort();
      await aborted;
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      first.abort();
      second.abort();
      release.release();
      await activeResult;
    }
    expect(await readFile(output, "utf8")).toBe("prior");
    expect(await readFile(preview.output)).toEqual(PNG);
    expect((await readdir(dir)).some((name) => name.startsWith(".drawme-export-"))).toBe(false);
    await expect(exportDiagram({ input, output, format: "svg", binary })).resolves.toMatchObject({ removedPreviews: [preview.output] });
  });

  it("reaps a running renderer on abort, disposes its stage, and lets the next export proceed", async () => {
    const output = join(dir, "existing.svg");
    const preview = await exportDiagram({ input, mode: "preview", binary });
    await writeFile(output, "prior");
    const fixture = join(dir, "stalled-renderer.cjs");
    await writeFile(fixture, 'require("node:fs").writeFileSync(process.argv[2], "partial"); process.stdout.write("started"); setInterval(() => {}, 1000);');
    const entered = gate();
    const controller = new AbortController();
    let child: ChildProcess | undefined;
    let closed: Promise<unknown> | undefined;
    let stage: string | undefined;
    vi.mocked(spawn).mockImplementation((_bin, args, options) => {
      if (args?.includes("--version")) return childResult(() => {}, "32.4.1\n");
      stage = args![args!.indexOf("-o") + 1];
      const running = actualSpawn(process.execPath, [fixture, stage], options);
      child = running;
      closed = once(running, "close");
      running.stdout!.once("data", () => entered.release());
      return running;
    });
    const exportResult = expect(exportDiagram({ input, output, format: "svg", binary, signal: controller.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    try {
      await entered.reached;
      expect(await readFile(stage!, "utf8")).toBe("partial");
    } finally {
      controller.abort();
      await exportResult;
    }
    await closed;
    expect(() => process.kill(child!.pid!, 0)).toThrow(/ESRCH/);
    await expect(stat(dirname(stage!))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(output, "utf8")).toBe("prior");
    expect(await readFile(preview.output)).toEqual(PNG);
    mockExport((target) => writeFile(target, svg()));
    await expect(exportDiagram({ input, output, format: "svg", binary })).resolves.toMatchObject({ removedPreviews: [preview.output] });
  });
});
