import { ChildProcess, spawn } from "node:child_process";
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { platform, release, tmpdir } from "node:os";
import { isAbsolute, join, sep } from "node:path";
import { PassThrough } from "node:stream";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withDiagramFiles } from "../src/diagram-files";
import { applyLayout, convertMermaid } from "../src/editable-import";
import { fitCanvasFile } from "../src/fitcanvas";

vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  spawn: vi.fn(),
}));
vi.mock("node:os", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:os")>(),
  platform: vi.fn(),
  release: vi.fn(),
}));

const inputText = "flowchart LR\n  A[Request] --> B[Validate] --> C[Publish]";
const conflictingText = "flowchart LR\n  X[Different content] --> Y[Must not select]";
const originalGraph = `<mxGraphModel page="1" pageWidth="640" pageHeight="480" background="#1c2633" grid="1">
  <root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <UserObject id="a" label="Alpha" custom="one"><mxCell vertex="1" parent="1">
      <mxGeometry x="20" y="20" width="100" height="50" as="geometry"/>
    </mxCell></UserObject>
    <mxCell id="b" value="Beta" vertex="1" parent="1"><mxGeometry x="20" y="20" width="100" height="50" as="geometry"/></mxCell>
    <mxCell id="e" edge="1" source="a" target="b" parent="1" style="strokeColor=#aaaaaa;">
      <mxGeometry relative="1" as="geometry"><mxPoint x="3" y="4" as="offset"/><Array as="points"><mxPoint x="44" y="55"/></Array></mxGeometry>
    </mxCell>
  </root>
</mxGraphModel>`;
const sibling = `<diagram id="second" name="Sentinel"><mxGraphModel page="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/>
  <!-- untouched --><mxCell id="a" value="Sentinel only" vertex="1" parent="1"><mxGeometry x="242" width="100" height="50" as="geometry"/></mxCell>
</root></mxGraphModel></diagram>`;
const authored = `<mxfile host="author" pages="2"><diagram id="first" name="Dark page" animation="[]">${originalGraph}</diagram>${sibling}</mxfile>`;
// The CLI can reset the canvas and spans, change cell styling, and reorder cells.
const laidGraph = `<mxGraphModel page="0" pageWidth="850" pageHeight="1100"><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="b" vertex="1" parent="1"><mxGeometry x="142" y="12" width="100" height="50" as="geometry"/></mxCell>
  <mxCell id="a" vertex="1" parent="1"><mxGeometry x="12" y="12" width="100" height="50" as="geometry"/></mxCell>
  <mxCell id="e" edge="1" source="a" target="b" parent="1" style="edgeStyle=orthogonalEdgeStyle;">
    <mxGeometry relative="1" as="geometry"><mxPoint x="3" y="4" as="offset"/><Array as="points"><mxPoint x="127" y="37"/></Array></mxGeometry>
  </mxCell>
</root></mxGraphModel>`;
const laid = `<mxfile host="Electron"><diagram id="cli" name="CLI">${laidGraph}</diagram></mxfile>`;
const spawnMock = vi.mocked(spawn);
let dir: string;
let version: string | undefined;
let cliWork: (output: string, input: string) => Promise<void>;

function parse(xml: string) {
  return new DOMParser().parseFromString(xml, "text/xml");
}

function workArgs() {
  return spawnMock.mock.calls.map(([, argv]) => argv).filter((argv) => argv?.includes("-x"));
}

function gate() {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => { release = resolve; });
  return { reached, release };
}

function competingWriter(path: string, update: () => Promise<void>) {
  const queued = gate();
  const { signal } = new AbortController();
  const add = signal.addEventListener.bind(signal);
  vi.spyOn(signal, "addEventListener").mockImplementation((...args) => {
    add(...args);
    if (args[0] === "abort") queued.release();
  });
  const done = withDiagramFiles([path], signal, update);
  return { done, queued: Promise.race([queued.reached.then(() => "queued"), done.then(() => "entered")]) };
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "drawme editable import-")));
  vi.stubEnv("DRAWME_DRAWIO_BINARY", undefined);
  vi.stubEnv("DISPLAY", ":0");
  vi.stubEnv("WSL_INTEROP", undefined);
  vi.stubEnv("WSL_DISTRO_NAME", undefined);
  vi.mocked(platform).mockReturnValue("linux");
  vi.mocked(release).mockReturnValue("6.12.0");
  if (process.getuid) vi.spyOn(process, "getuid").mockReturnValue(1000);
  if (process.geteuid) vi.spyOn(process, "geteuid").mockReturnValue(1000);
  version = "30.2.4";
  cliWork = (output) => writeFile(output, laid);
  spawnMock.mockReset().mockImplementation((_bin, argv) => {
    const child = Object.assign(new ChildProcess(), { stdout: new PassThrough(), stderr: new PassThrough() });
    const finish = (code: number, stdout = "") => {
      child.stdout.end(stdout);
      child.stderr.end();
      child.emit("close", code, null);
    };
    queueMicrotask(() => {
      if (argv?.includes("--version")) finish(version ? 0 : 1, version ? `${version}\n` : "");
      else if (argv) void cliWork(argv[argv.indexOf("-o") + 1], argv.at(-1)!).then(() => finish(0), () => finish(1));
      else finish(1);
    });
    return child;
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("editable Mermaid conversion", () => {
  it("rejects missing and blank sources before probing a capable renderer", async () => {
    const specific = /either `input`.*or `mermaid`/;
    await expect(convertMermaid({})).rejects.toThrow(specific);
    await expect(convertMermaid({ input: "  ", mermaid: "\n" })).rejects.toThrow(specific);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("rejects competing file and inline sources instead of silently choosing one", async () => {
    const input = join(dir, "existing.mmd");
    const output = join(dir, "previous.drawio");
    await writeFile(input, inputText);
    await writeFile(output, authored);

    await expect(convertMermaid({ input, mermaid: conflictingText, output })).rejects.toThrow(/either `input`.*or `mermaid`/);
    expect(spawnMock).not.toHaveBeenCalled();
    expect(await readFile(output, "utf8")).toBe(authored);
  });

  it("stages inline text alone and publishes a finite, fittable page at the cwd default", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    let renderedText: string | undefined;
    cliWork = async (output, input) => {
      renderedText = await readFile(input, "utf8");
      await writeFile(output, laid);
    };
    const output = join(dir, "diagram.drawio");
    await expect(convertMermaid({ input: "   ", mermaid: inputText })).resolves.toMatchObject({ output, version: "30.2.4" });
    expect(renderedText).toBe(inputText);
    const [argv] = workArgs();
    const cliInput = argv!.at(-1)!;
    const cliOutput = argv![argv!.indexOf("-o") + 1];
    expect(isAbsolute(cliInput) && isAbsolute(cliOutput)).toBe(true);
    expect(cliOutput).not.toBe(output);
    const xml = parse(await readFile(output, "utf8"));
    expect(xml.getElementsByTagName("mxGraphModel").item(0)?.getAttribute("page")).toBe("1");
    await expect(fitCanvasFile({ input: output })).resolves.toMatchObject({ pages: [{ status: "fitted" }] });
    for (const staged of [cliInput, cliOutput]) await expect(readFile(staged)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("passes a dash- and space-containing file as one absolute operand and defaults beside it", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    const input = "-Team Flow.mmd";
    const output = "-Team Flow.drawio";
    await writeFile(join(dir, input), inputText);
    let renderedText: string | undefined;
    cliWork = async (stage, source) => {
      renderedText = await readFile(source, "utf8");
      await writeFile(stage, laid);
    };

    await expect(convertMermaid({ input, mermaid: "\n" })).resolves.toMatchObject({ output });
    expect(workArgs()).toEqual([["-x", "-f", "xml", "-o", expect.any(String), join(dir, input)]]);
    expect(renderedText).toBe(inputText);
    expect(await readFile(join(dir, output), "utf8")).toContain('page="1"');
  });

  it.skipIf(process.platform === "win32")("uses the physical symlink/.. path for the file source and its sibling", async () => {
    const physical = join(dir, "physical");
    const inner = join(physical, "inner");
    const shortcut = join(dir, "shortcut");
    await mkdir(inner, { recursive: true });
    await symlink(inner, shortcut, "dir");
    await writeFile(join(dir, "flow.mmd"), conflictingText);
    await writeFile(join(dir, "flow.drawio"), authored);
    await writeFile(join(physical, "flow.mmd"), inputText);
    const output = `${shortcut}${sep}..${sep}flow.drawio`;

    await expect(convertMermaid({ input: `${shortcut}${sep}..${sep}flow.mmd` })).resolves.toMatchObject({ output });
    expect(workArgs()[0]?.at(-1)).toBe(join(physical, "flow.mmd"));
    expect(await readFile(join(physical, "flow.drawio"), "utf8")).toContain('page="1"');
    expect(await readFile(join(dir, "flow.drawio"), "utf8")).toBe(authored);
  });

  it("does not mistake an existing destination for output from a no-op renderer", async () => {
    const output = join(dir, "previous.drawio");
    await writeFile(output, authored);
    cliWork = async () => {};

    await expect(convertMermaid({ mermaid: inputText, output })).rejects.toThrow("Mermaid conversion produced no output");
    expect(await readFile(output, "utf8")).toBe(authored);
    const [argv] = workArgs();
    await expect(readFile(argv!.at(-1)!)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("holds a not-yet-created explicit destination until conversion publishes its XML", async () => {
    const output = join(dir, "-Shared Output.drawio");
    const entered = gate();
    const release = gate();
    cliWork = async (stage) => {
      entered.release();
      await release.reached;
      await writeFile(stage, laid);
    };
    const conversion = convertMermaid({ mermaid: inputText, output });
    const tasks: Promise<unknown>[] = [conversion];
    try {
      await Promise.race([entered.reached, conversion]);
      let observed: string | undefined;
      const writer = competingWriter(output, async () => { observed = await readFile(output, "utf8").catch(() => undefined); });
      tasks.push(writer.done);
      expect(await writer.queued).toBe("queued");
      await expect(readFile(output)).rejects.toMatchObject({ code: "ENOENT" });
      release.release();
      await expect(conversion).resolves.toMatchObject({ output });
      await writer.done;
      expect(observed).toContain('page="1"');
    } finally {
      release.release();
      await Promise.allSettled(tasks);
    }
  });
});

describe("editable layout", () => {
  it("merges geometry by effective ID for the first page without replacing authored page or cell metadata", async () => {
    const input = join(dir, "-Team Plan.drawio");
    const output = join(dir, "-Team Plan.layout.drawio");
    await writeFile(input, authored);
    let passedXml: string | undefined;
    cliWork = async (stage, source) => {
      passedXml = await readFile(source, "utf8");
      await writeFile(stage, laid);
    };

    await expect(applyLayout({ input, preset: "horizontalFlow" })).resolves.toMatchObject({ output, preset: "horizontalFlow" });
    const [argv] = workArgs();
    expect(argv).toEqual(["-x", "-f", "xml", "--layout", "horizontalFlow", "-o", expect.any(String), expect.any(String)]);
    const cliInput = argv!.at(-1)!;
    const cliOutput = argv![argv!.indexOf("-o") + 1];
    expect(isAbsolute(cliInput) && isAbsolute(cliOutput)).toBe(true);
    expect(cliInput).not.toBe(input);
    expect(cliOutput).not.toBe(output);
    expect(passedXml).toContain("Alpha");
    expect(passedXml).not.toContain("Sentinel");
    const doc = parse(await readFile(output, "utf8"));
    const page = doc.getElementsByTagName("diagram").item(0)!;
    const model = page.getElementsByTagName("mxGraphModel").item(0)!;
    const wrapper = page.getElementsByTagName("UserObject").item(0)!;
    const vertex = wrapper.getElementsByTagName("mxCell").item(0)!;
    const edge = Array.from(page.getElementsByTagName("mxCell")).find((cell) => cell.getAttribute("id") === "e")!;
    expect(doc.documentElement?.getAttribute("host")).toBe("author");
    expect([page.getAttribute("id"), page.getAttribute("name"), page.getAttribute("animation")]).toEqual(["first", "Dark page", "[]"]);
    expect(["page", "pageWidth", "pageHeight", "background", "grid"].map((name) => model.getAttribute(name)))
      .toEqual(["1", "640", "480", "#1c2633", "1"]);
    expect([wrapper.getAttribute("id"), wrapper.getAttribute("label"), wrapper.getAttribute("custom"), vertex.hasAttribute("id")])
      .toEqual(["a", "Alpha", "one", false]);
    expect(vertex.getElementsByTagName("mxGeometry").item(0)?.getAttribute("x")).toBe("12");
    expect([edge.getAttribute("source"), edge.getAttribute("target"), edge.getAttribute("style")]).toEqual(["a", "b", "strokeColor=#aaaaaa;"]);
    expect(edge.getElementsByTagName("Array").item(0)?.getElementsByTagName("mxPoint").item(0)?.getAttribute("x")).toBe("127");
    expect(new XMLSerializer().serializeToString(doc.getElementsByTagName("diagram").item(1)!)).toBe(sibling);
    expect(await readFile(input, "utf8")).toBe(authored);
    await expect(fitCanvasFile({ input: output })).resolves.toMatchObject({ pages: [{ status: "fitted" }, { status: "skipped" }] });
    for (const staged of [cliInput, cliOutput]) await expect(readFile(staged)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([
    ["malformed", laid.replace('x="142"', "x=142"), /not valid XML/],
    ["incomplete graph", laid.replace('id="b" vertex="1"', 'id="not-b" vertex="1"'), /layout output does not match/],
    ["nonfinite geometry", laid.replace('x="142"', 'x="Infinity"'), /invalid geometry/],
  ])("rejects %s renderer data without touching an existing destination", async (_label, rendererXml, error) => {
    const input = join(dir, "input.drawio");
    const output = join(dir, "output.drawio");
    await writeFile(input, originalGraph);
    await writeFile(output, authored);
    cliWork = (stage) => writeFile(stage, rendererXml);

    await expect(applyLayout({ input, output, preset: "horizontalFlow" })).rejects.toThrow(error);
    expect(await readFile(output, "utf8")).toBe(authored);
    expect(await readFile(input, "utf8")).toBe(originalGraph);
  });

  it("shares the writer lock through an explicit hard-link destination and preserves its inode", async () => {
    const input = join(dir, "input.drawio");
    const output = join(dir, "output.drawio");
    const alias = join(dir, "alias.drawio");
    await writeFile(input, originalGraph);
    await writeFile(alias, authored);
    await link(alias, output);
    const entered = gate();
    const release = gate();
    cliWork = async (stage) => {
      entered.release();
      await release.reached;
      await writeFile(stage, laid);
    };
    const layout = applyLayout({ input, output, preset: "horizontalFlow" });
    const tasks: Promise<unknown>[] = [layout];
    try {
      await Promise.race([entered.reached, layout]);
      let observed: string | undefined;
      const writer = competingWriter(alias, async () => {
        observed = await readFile(alias, "utf8");
        await writeFile(alias, `${observed}\n<!-- next writer -->`);
      });
      tasks.push(writer.done);
      expect(await writer.queued).toBe("queued");
      expect(await readFile(output, "utf8")).toBe(authored);
      release.release();
      await Promise.all(tasks);
      expect(observed).toContain('x="142"');
      expect(parse(observed!).documentElement?.tagName).toBe("mxGraphModel");
      expect(await readFile(output, "utf8")).toContain("<!-- next writer -->");
      expect(await readFile(input, "utf8")).toBe(originalGraph);
    } finally {
      release.release();
      await Promise.allSettled(tasks);
    }
  });
});

describe("import renderer availability", () => {
  it("distinguishes an installed unsupported version from a missing renderer for valid inputs", async () => {
    const input = join(dir, "input.drawio");
    const output = join(dir, "output.drawio");
    await writeFile(input, originalGraph);
    const mermaid = () => convertMermaid({ mermaid: inputText, output });
    const layout = () => applyLayout({ input, output, preset: "horizontalFlow" });
    version = "30.0.4";
    for (const call of [mermaid, layout]) await expect(call()).rejects.toThrow(/needs draw\.io v30\.2\.4\+.*30\.0\.4/);
    version = undefined;
    for (const call of [mermaid, layout]) await expect(call()).rejects.toThrow(/CLI not found.*Install draw\.io Desktop/);
    expect(workArgs()).toHaveLength(0);
    await expect(readFile(output)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not probe or launch a Windows renderer under WSL for inline Mermaid or layout", async () => {
    vi.mocked(release).mockReturnValue("5.15.167.4-microsoft-standard-WSL2");
    version = undefined;
    const binary = join(dir, "Windows draw.io.exe");
    const input = join(dir, "mounted diagram.drawio");
    const output = join(dir, "output.drawio");
    await writeFile(binary, "");
    await writeFile(input, originalGraph);
    const installHint = /install native Linux draw\.io in WSL/i;

    await expect(convertMermaid({ mermaid: inputText, output, binary })).rejects.toThrow(installHint);
    await expect(applyLayout({ input, output, binary, preset: "horizontalFlow" })).rejects.toThrow(installHint);
    expect(spawnMock.mock.calls.map(([bin]) => bin)).not.toContain(binary);
    expect(workArgs()).toHaveLength(0);
  });
});
