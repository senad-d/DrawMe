import { ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { resizeImage, SessionManager, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { DOMParser, XMLSerializer, type Element } from "@xmldom/xmldom";
import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Only the operating-system boundaries are doubled. Tool implementations, filesystem
// publication, and Pi's model-context projection run without substitutes.
vi.mock("node:child_process", async (original) => ({ ...await original<typeof import("node:child_process")>(), spawn: vi.fn() }));
vi.mock("node:os", async (original) => ({ ...await original<typeof import("node:os")>(), platform: () => "darwin" }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

const spawnMock = vi.mocked(spawn);
const renameMock = vi.mocked(renameSync);
const repo = process.cwd();
const orders = fileURLToPath(new URL("../example/event-driven-orders.drawio", import.meta.url));
const privateMarker = "drawme-fixture-private-marker";
const red = png(8, 4, 240);
const blue = png(8, 4, 20);
const oversized = png(2001, 4, 90);
const motion = [{ effect: "fadeOut", cells: ["a"], duration: 250 }];
let sandbox: string, host: string, session: string, renderer: string;
let version: string | undefined, raster: Buffer, noisy: boolean;
let renderCount: number, nextPid: number;
let hold: ReturnType<typeof renderBarrier> | undefined;
let active: Map<number, (signal: Signal) => void>;
const text = (result: Result) => result.content[0]?.type === "text" ? result.content[0].text : "";
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const xml = (s: string) => new DOMParser().parseFromString(s, "text/xml");
const escapeXml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const arg = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

type Tool = Parameters<ExtensionAPI["registerTool"]>[0];
type Command = Parameters<ExtensionAPI["registerCommand"]>[1];
type Result = Awaited<ReturnType<Tool["execute"]>>;
type SessionToolDetails = Extract<Parameters<SessionManager["appendMessage"]>[0], { role: "toolResult" }>["details"];
type Model = "vision" | "text" | "unknown";
type Signal = NonNullable<Parameters<ChildProcess["kill"]>[0]>;

function graph(label: string, { broken = false, flow = false } = {}) {
  const pages = [label, "PageTwoControl"].map((name, i) => `<diagram id="p${i + 1}" name="${name}">
    <mxGraphModel page="1" pageWidth="640" pageHeight="480"><root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="a" parent="1" vertex="1" value="${name}"><mxGeometry x="20" y="20" width="80" height="30" as="geometry"/></mxCell>
    <mxCell id="b" parent="1" vertex="1" value="End"><mxGeometry x="210" y="20" width="70" height="30" as="geometry"/></mxCell>
    <mxCell id="e" parent="1" edge="1" source="a" target="${broken ? "host-only-dangling" : "b"}" style="${flow ? "flowAnimation=1;" : ""}"><mxGeometry relative="1" as="geometry"/></mxCell>
    </root></mxGraphModel></diagram>`);
  return `<mxfile>${pages.join("")}</mxfile>`;
}

function png(width: number, height: number, color: number) {
  const chunk = (name: string, data = Buffer.alloc(0)) => {
    const kind = Buffer.from(name);
    const header = Buffer.alloc(4), check = Buffer.alloc(4);
    header.writeUInt32BE(data.length);
    check.writeUInt32BE(crc32(Buffer.concat([kind, data])));
    return Buffer.concat([header, kind, data, check]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2], 8); // RGB with real zlib-compressed filter-0 scanlines.
  const stride = 1 + width * 3, rows = Buffer.alloc(stride * height, color);
  for (let y = 0; y < height; y++) rows[y * stride] = 0;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND")]);
}

function produce(args: string[]) {
  const output = arg(args, "-o");
  const input = args[args.indexOf("-o") + 2];
  const source = readFileSync(input, "utf8");
  if (input.endsWith(".mmd")) {
    writeFileSync(output, graph(source.match(/\b(?:HOST|SESSION|INLINE)\b/)?.[0] ?? "UnknownMermaidInput"));
    return;
  }
  const doc = xml(source);
  if (args.includes("--layout")) {
    doc.getElementsByTagName("mxGeometry")[0].setAttribute("x", "120");
    writeFileSync(output, new XMLSerializer().serializeToString(doc));
  } else if (arg(args, "-f") === "svg") {
    // Match the native renderer's permissive behavior; DrawMe must reject
    // invalid public indices *before* they can render the wrong page.
    const pages = doc.getElementsByTagName("diagram");
    const index = args.includes("--page-index") ? Math.trunc(Number(arg(args, "--page-index"))) : 1;
    const page = pages[Math.min(pages.length - 1, Math.max(0, index - 1))];
    const cells = Array.from(page.getElementsByTagName("mxCell"), (cell) => {
      const id = cell.getAttribute("id") || (cell.parentNode as Element | null)?.getAttribute("id") || "";
      const label = cell.getAttribute("value") || "";
      const flow = cell.getAttribute("style")?.includes("flowAnimation=1;");
      return `<g data-cell-id="${escapeXml(id)}"><text>${escapeXml(label)}</text><path d="M20 20L40 40"${flow ? ' style="animation: fixture-flow 1s linear infinite"' : ""}/></g>`;
    });
    writeFileSync(output, `<svg xmlns="http://www.w3.org/2000/svg" width="300px" height="100px" viewBox="0 0 300 100">${cells.join("")}</svg>`);
  } else {
    // Export only what these tests request; native byte policies have their own suite.
    if (arg(args, "-f") !== "png" || args.includes("-e")) throw new Error("fixture expected an unembedded PNG");
    writeFileSync(output, raster);
  }
}

function latch() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}

function renderBarrier() {
  const entered = latch(), resume = latch();
  return { entered: entered.wait, enter: entered.release, resume: resume.wait, release: resume.release, signals: [] as Signal[] };
}

function installProcessFixture() {
  const realKill = process.kill;
  vi.spyOn(process, "kill").mockImplementation((pid, signal = "SIGTERM") => {
    const stop = active.get(Math.abs(pid));
    if (!stop) return realKill(pid, signal);
    if (signal !== 0) stop(signal as Signal);
    return true;
  });
  spawnMock.mockReset().mockImplementation((bin, argv) => {
    const args = Array.isArray(argv) ? argv : [];
    const child = Object.assign(new ChildProcess(), { pid: nextPid++, stdout: new PassThrough(), stderr: new PassThrough() });
    let exited = false;
    const finish = (code: number | null, signal: string | number | null = null) => {
      if (exited) return;
      exited = true;
      active.delete(child.pid);
      child.stdout.end(); child.stderr.end();
      child.emit("exit", code, signal);
      child.emit("close", code, signal);
    };
    const pending = bin === renderer && args.includes("-x") ? hold : undefined;
    if (pending) hold = undefined;
    child.kill = (signal = "SIGTERM") => {
      pending?.signals.push(signal);
      queueMicrotask(() => finish(null, signal));
      return true;
    };
    active.set(child.pid, child.kill);
    queueMicrotask(async () => {
      if (bin !== renderer && bin !== "open") {
        child.emit("error", Object.assign(new Error(`spawn ${bin} ENOENT`), { code: "ENOENT" }));
        finish(-2);
        return;
      }
      child.emit("spawn");
      if (bin === "open") { finish(0); return; }
      if (args.includes("--version")) {
        if (version) child.stdout.write(`${version}\n`);
        finish(version ? 0 : 1);
        return;
      }
      ++renderCount;
      pending?.enter();
      if (pending) await pending.resume;
      if (exited) return;
      if (noisy) {
        for (const pipe of [child.stdout, child.stderr]) {
          pipe.write(`${privateMarker}\n`);
          for (let i = 0; i < 32; i++) pipe.write(`${"x".repeat(4096)}\n`);
          pipe.write(`${privateMarker}\n`);
        }
        finish(17);
      } else {
        try { produce(args); finish(0); }
        catch (error) { child.stderr.write(String(error)); finish(1); }
      }
    });
    return child;
  });
}

async function register(cwd = session, history = SessionManager.inMemory(cwd), idle = true) {
  const tools = new Map<string, Tool>();
  const commands = new Map<string, Command>();
  const notify = vi.fn();
  const sendUserMessage = vi.fn<ExtensionAPI["sendUserMessage"]>((_message, options) => {
    if (!idle && !options?.deliverAs) throw new Error("Pi requires a delivery policy while streaming");
  });
  const pi = {
    registerTool: (tool: Tool) => tools.set(tool.name, tool),
    registerCommand: (name: string, command: Command) => commands.set(name, command),
    sendUserMessage,
  };
  (await import("../src/index")).default(pi as unknown as ExtensionAPI);
  const ctx = { cwd, sessionManager: history, isIdle: () => idle, ui: { notify } };
  let sequence = 0;
  return {
    tools, commands, notify, sendUserMessage, history,
    async call(name: string, params: Record<string, unknown>, model: Model = "vision", signal?: AbortSignal, id = `call-${++sequence}`) {
      return tools.get(name)!.execute(id, params, signal, undefined, {
        ...ctx, model: model === "unknown" ? undefined : { input: model === "vision" ? ["text", "image"] : ["text"] },
      } as unknown as Parameters<Tool["execute"]>[4]);
    },
    command: (name: string, args = "") => commands.get(name)!.handler(args, ctx as unknown as ExtensionCommandContext),
  };
}

type Registered = Awaited<ReturnType<typeof register>>;
const preview = (pi: Registered, output?: string, pageIndex?: number, model?: Model, id?: string) =>
  pi.call("drawio_export", { input: join(session, "same.drawio"), mode: "preview", output, pageIndex }, model, undefined, id);

function assertImage(r: Result, expected: Buffer) {
  expect(r.content).toEqual([{ type: "text", text: expect.any(String) }, { type: "image", mimeType: "image/png", data: expected.toString("base64") }]);
  expect(r.details).toMatchObject({ imageAttached: true });
}

function assertTextOnly(r: Result) {
  expect(r.content).toEqual([{ type: "text", text: expect.any(String) }]);
  expect(r.details).not.toMatchObject({ imageAttached: true });
  expect(r.details).not.toHaveProperty("previewReceipt");
}

function assertFailure(r: Result, prefix: string, reason?: RegExp) {
  assertTextOnly(r);
  expect(text(r).startsWith(prefix)).toBe(true);
  expect(r.details).toMatchObject({ error: expect.any(String) });
  if (reason) expect(text(r)).toMatch(reason);
}

function remember(pi: Registered, id: string, r: Result, content = r.content, arguments_ = { input: join(session, "same.drawio"), mode: "preview" }) {
  // Use real Pi messages, not a stand-in whose branch and context are identical.
  pi.history.appendMessage({ role: "user", content: "Review this diagram", timestamp: 0 });
  pi.history.appendMessage({
    role: "assistant", timestamp: 1, api: "openai-completions", provider: "openai", model: "local-fixture",
    stopReason: "toolUse", content: [{ type: "toolCall", id, name: "drawio_export", arguments: arguments_ }],
    usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  });
  return pi.history.appendMessage({ role: "toolResult", toolName: "drawio_export", toolCallId: id, isError: false, timestamp: 2, content, details: r.details as SessionToolDetails });
}

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), "drawme registered ")));
  host = join(sandbox, "host"); session = join(sandbox, "calling session"); renderer = join(sandbox, "fake drawio");
  await Promise.all([mkdir(host), mkdir(session), writeFile(renderer, "renderer sentinel")]);
  await Promise.all([
    writeFile(join(host, "same.drawio"), graph("HostOnly", { broken: true })),
    writeFile(join(session, "same.drawio"), graph("SessionOnly")),
    writeFile(join(host, "route.mmd"), "flowchart LR\n HOST-->B"),
    writeFile(join(session, "route.mmd"), "flowchart LR\n SESSION-->B"),
  ]);
  // Both cwd roots are real. Vitest's default forks isolate chdir to this test file.
  process.chdir(host);
  version = "32.4.1"; raster = red; noisy = false; renderCount = 0; nextPid = 900_000; hold = undefined; active = new Map();
  vi.stubEnv("DRAWME_DRAWIO_BINARY", renderer);
  installProcessFixture();
});

afterEach(async () => {
  process.chdir(repo);
  renameMock.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(sandbox, { recursive: true, force: true });
});

describe("registered session paths", () => {
  it("walks validate → fit → preview → final using only the calling session's same-named source", async () => {
    const pi = await register();
    const input = "same.drawio", sessionFile = join(session, input), hostFile = join(host, input);
    const hostBefore = await readFile(hostFile), before = await readFile(sessionFile);
    expect((await pi.call("drawio_validate", { input })).details).toMatchObject({ errors: [], complete: true });
    expect((await pi.call("drawio_validate", { input: hostFile })).details).toMatchObject({ errors: expect.arrayContaining([expect.stringContaining("host-only-dangling")]) });
    const copy = await pi.call("drawio_fit_canvas", { input, output: "fitted.drawio" });
    expect(copy.details).toMatchObject({ output: join(session, "fitted.drawio"), changed: true });
    expect(await readFile(sessionFile)).toEqual(before);
    expect((await pi.call("drawio_fit_canvas", { input })).details).toMatchObject({ output: sessionFile, changed: true });
    expect(await readFile(sessionFile, "utf8")).toContain('x="40"');
    expect(await readFile(hostFile)).toEqual(hostBefore);
    const r = await pi.call("drawio_export", { input, mode: "preview", embed: true });
    const pngPath = join(session, "same.preview.png");
    expect(r.details).toMatchObject({ output: pngPath, embed: false });
    assertImage(r, await readFile(pngPath));
    const final = await pi.call("drawio_export", { input, output: "review.svg", format: "svg" });
    assertTextOnly(final);
    expect(final.details).toMatchObject({ output: join(session, "review.svg"), format: "svg", imageAttached: false });
    expect(await readFile(join(session, "review.svg"), "utf8")).toContain("SessionOnly");
    expect(existsSync(pngPath)).toBe(false);
    expect(["fitted.drawio", "same.preview.png", "review.svg"].every((name) => !existsSync(join(host, name)))).toBe(true);
  });

  it("explains and opens the session document but honors an absolute host document", async () => {
    const pi = await register(), input = "same.drawio", absolute = join(host, input);
    for (const [operand, label, file] of [[input, "SessionOnly", join(session, input)], [absolute, "HostOnly", absolute]]) {
      expect(text(await pi.call("drawio_explain", { input: operand }))).toContain(label);
      expect((await pi.call("drawio_open", { path: operand })).details).toMatchObject({ opener: "open" });
      expect(spawnMock).toHaveBeenLastCalledWith("open", [await realpath(file)], expect.anything());
    }
  });

  it("anchors file-based Mermaid inputs and both implicit and explicit editable outputs", async () => {
    const pi = await register();
    const mmd = await pi.call("drawio_from_mermaid", { input: "route.mmd" });
    expect(mmd.details).toMatchObject({ output: join(session, "route.drawio") });
    expect(await readFile(join(session, "route.drawio"), "utf8")).toContain('value="SESSION"');
    const r = await pi.call("drawio_from_mermaid", { input: join(host, "route.mmd"), output: "copied.drawio" });
    expect(r.details).toMatchObject({ output: join(session, "copied.drawio") });
    expect(await readFile(join(session, "copied.drawio"), "utf8")).toContain('value="HOST"');
  });

  it("writes inline-only Mermaid to diagram.drawio in the calling session", async () => {
    const pi = await register();
    const r = await pi.call("drawio_from_mermaid", { mermaid: "flowchart LR\n INLINE-->B" });
    expect(r.details).toMatchObject({ output: join(session, "diagram.drawio") });
    expect(await readFile(join(session, "diagram.drawio"), "utf8")).toContain('value="INLINE"');
    expect(existsSync(join(host, "diagram.drawio"))).toBe(false);
  });

  it("lays out the selected session source to its sibling or an absolute output", async () => {
    const pi = await register(), input = "same.drawio", preset = "verticalFlow";
    const r = await pi.call("drawio_layout", { input, preset });
    const output = join(session, "same.layout.drawio");
    expect(r.details).toMatchObject({ output, preset });
    expect(await readFile(output, "utf8")).toContain('x="120"');
    expect(await readFile(output, "utf8")).toContain('value="SessionOnly"');
    const absolute = join(host, "absolute layout.drawio");
    expect((await pi.call("drawio_layout", { input, preset, output: absolute })).details).toMatchObject({ output: absolute });
    expect(await readFile(absolute)).toEqual(await readFile(output));
    expect(existsSync(join(host, "same.layout.drawio"))).toBe(false);
  });

  it("saves motion only on the session source and supports default and explicit SVG paths", async () => {
    const pi = await register(), input = "same.drawio", source = join(session, input);
    const hostBefore = await readFile(join(host, input));
    const r = await pi.call("drawio_animate", { input, steps: motion, storyboard: false });
    expect(r.details).toMatchObject({ source, output: join(session, "same.animated.svg"), saved: true });
    expect(await readFile(source, "utf8")).toContain("drawmeMotion");
    expect(await readFile(join(host, input))).toEqual(hostBefore);
    expect(await readFile(join(session, "same.animated.svg"), "utf8")).toContain("SessionOnly");
    const again = await pi.call("drawio_animate", { input: source, output: "motion.svg", storyboard: false });
    expect(again.details).toMatchObject({ output: join(session, "motion.svg"), saved: false });
    expect(await readFile(join(session, "motion.svg"), "utf8")).toContain("@keyframes");
  });

  it.skipIf(process.platform === "win32")("preserves POSIX symlink/.. traversal for relative and absolute operands and implicit sibling output", async () => {
    const pi = await register();
    const actual = join(sandbox, "physical"), inner = join(actual, "inner");
    await mkdir(inner, { recursive: true });
    await symlink(inner, join(session, "link"), "dir");
    const operand = "link/../traversal.drawio";
    const decoy = join(session, "traversal.drawio");
    await writeFile(decoy, graph("LexicalDecoy"));
    await writeFile(join(actual, "traversal.drawio"), graph("PhysicalSource"));
    const r = await pi.call("drawio_export", { input: operand, format: "svg" });
    expect(text(r)).toMatch(/^Exported /);
    expect(await readFile(join(actual, "traversal.svg"), "utf8")).toContain("PhysicalSource");
    expect(existsSync(join(session, "traversal.svg"))).toBe(false);
    expect(text(await pi.call("drawio_explain", { input: `${session}/${operand}` }))).toContain("PhysicalSource");
    expect(await readFile(decoy, "utf8")).toBe(graph("LexicalDecoy"));
  });
});

describe("registered export interruption", () => {
  it.each(["queued", "running"] as const)("aborts a %s export without publishing, retiring its preview, or blocking a successor", async (phase) => {
    const pi = await register(), input = join(session, "same.drawio");
    const previewPath = join(session, "same.preview.png");
    assertImage(await preview(pi), red);
    const final = join(session, "previous.svg"), before = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    await writeFile(final, before);
    const signal = new AbortController();
    const watch = vi.spyOn(signal.signal, "addEventListener");
    const options = { input, format: "svg", output: final };
    const barrier = hold = renderBarrier();
    const blocker = phase === "queued" ? pi.call("drawio_export", { input, mode: "preview", output: previewPath }) : undefined;
    const waitForRender = (operation: Promise<Result>) => Promise.race([
      barrier.entered,
      operation.then((result) => { throw new Error(`Expected renderer admission, got ${text(result)}`); }),
    ]);
    if (blocker) await waitForRender(blocker);
    const canceled = pi.call("drawio_export", options, "vision", signal.signal);
    try {
      if (phase === "running") await waitForRender(canceled);
      else {
        // The first export holds the source. Wait for the second to subscribe to
        // cancellation (rather than aborting before it enters the source queue).
        await vi.waitFor(() => expect(watch.mock.calls.some(([event]) => event === "abort")).toBe(true));
      }
      signal.abort();
      if (phase === "running") await vi.waitFor(() => expect(barrier.signals.length).toBeGreaterThan(0));
      // Do not release the blocker until the queued abort has settled. Merely
      // checking for an error after its predecessor exits misses a hung waiter.
      let settled: PromiseSettledResult<Result> | undefined;
      void canceled.then(
        (value) => { settled = { status: "fulfilled", value }; },
        (reason: unknown) => { settled = { status: "rejected", reason }; },
      );
      await vi.waitFor(() => expect(settled).toBeDefined());
      expect(settled).toMatchObject({ status: "fulfilled" });
      if (settled?.status === "fulfilled") assertFailure(settled.value, "Export failed:", /abort|cancel/i);
      expect(await readFile(final, "utf8")).toBe(before);
      expect(await readFile(previewPath)).toEqual(red);
      expect(renderCount).toBe(2); // initial preview and holder, not a queued render
    } finally {
      barrier.release();
      await Promise.allSettled([blocker, canceled]);
    }
    expect(active.size).toBe(0);
    const next = await pi.call("drawio_export", options);
    expect(text(next)).toMatch(/^Exported /);
    expect(await readFile(final, "utf8")).toContain("SessionOnly");
  });

  it("returns bounded, actionable renderer failure text without private child output", async () => {
    const pi = await register();
    noisy = true;
    const r = await pi.call("drawio_export", { input: join(session, "same.drawio"), format: "svg" });
    assertFailure(r, "Export failed:", /17|exit|renderer/i);
    const response = JSON.stringify(r);
    expect(response.includes(privateMarker)).toBe(false);
    expect(response.length).toBeLessThan(8192);
    expect(renderCount).toBe(1);
    expect(active.size).toBe(0);
    expect(existsSync(join(session, "same.svg"))).toBe(false);
  });
});

describe("registered preview and storyboard receipts", () => {
  it("distinguishes text-only, vision and absent models even when the preview file is replaced", async () => {
    const pi = await register();
    const first = await preview(pi, undefined, undefined, "text", "text-prior");
    assertTextOnly(first);
    expect(first.details).toMatchObject({ imageAttached: false });
    expect(text(first)).toMatch(/not attached/i);
    remember(pi, "text-prior", first);
    raster = blue;
    const vision = await preview(pi, undefined, undefined, "vision", "vision-next");
    assertImage(vision, blue);
    expect.soft(text(vision)).not.toMatch(/regressed|previous .*visible/i);
    remember(pi, "vision-next", vision);
    const unknown = await preview(pi, undefined, undefined, "unknown");
    assertTextOnly(unknown);
    expect(unknown.details).toMatchObject({ imageAttached: false });
    expect(text(unknown)).toMatch(/not attached/i);
  });

  it("compares a physical same-source/page prior image even after Pi re-encodes it", async () => {
    const pi = await register();
    const id = "prior-encoded", source = await realpath(join(session, "same.drawio"));
    const first = await preview(pi, undefined, 1, "vision", id);
    assertImage(first, red);
    expect.soft(first.details).toMatchObject({ previewReceipt: { source, pageIndex: 1, toolCallId: id, sha256: digest(red) } });
    const encoded = await resizeImage(red, "image/png", { maxWidth: 3, maxHeight: 3 });
    expect(encoded).toMatchObject({ wasResized: true, width: 3 });
    expect(encoded?.data).not.toBe(red.toString("base64"));
    const stored = { type: "image" as const, data: encoded!.data, mimeType: encoded!.mimeType };
    remember(pi, id, first, [first.content[0], stored]);
    expect(pi.history.buildSessionContext().messages.at(-1)).toMatchObject({ role: "toolResult", content: [first.content[0], stored] });
    raster = blue;
    const next = await preview(pi, undefined, 1);
    assertImage(next, await readFile(join(session, "same.preview.png")));
    expect(text(next)).toMatch(/compar/i);
    expect(text(next)).toMatch(/regressed/i);
  });

  it.each(["different page", "different source", "different session", "abandoned branch", "compacted away", "omitted by context edit", "replaced by context edit"] as const)(
    "does not compare a non-comparable prior image (%s)", async (case_) => {
      let pi = await register();
      const output = join(session, "same.preview.png"), id = "non-comparable";
      if (case_ === "different source") await copyFile(join(session, "same.drawio"), join(session, "other.drawio"));
      const first = case_ === "different source"
        ? await pi.call("drawio_export", { input: join(session, "other.drawio"), output, mode: "preview" }, "vision", undefined, id)
        : await preview(pi, output, 1, "vision", id);
      assertImage(first, red);
      const start = pi.history.appendMessage({ role: "user", content: "Keep an alternative branch", timestamp: 0 });
      const original = remember(pi, id, first, first.content, { input: join(session, case_ === "different source" ? "other.drawio" : "same.drawio"), mode: "preview" });
      if (case_ === "different session") pi = await register();
      if (case_ === "abandoned branch") pi.history.branch(start);
      if (case_ === "compacted away") {
        const kept = pi.history.appendMessage({ role: "user", content: "Resume review without the old image", timestamp: 3 });
        pi.history.appendCompaction("Diagram reviewed earlier", kept, 500);
        expect(pi.history.getEntry(original)).toBeDefined();
        expect(pi.history.buildSessionContext().messages.some((message) => message.role === "toolResult")).toBe(false);
      }
      if (case_ === "omitted by context edit") pi.history.appendContextEdit(original, null);
      if (case_ === "replaced by context edit") {
        const substitute = { type: "image" as const, data: blue.toString("base64"), mimeType: "image/png" };
        pi.history.appendContextEdit(original, { content: [first.content[0], substitute] });
        expect(pi.history.buildSessionContext().messages.at(-1)).toMatchObject({ toolCallId: id, details: first.details, content: [first.content[0], substitute] });
      }
      raster = blue;
      const current = await preview(pi, output, case_ === "different page" ? 2 : 1);
      assertImage(current, blue);
      expect(text(current)).not.toMatch(/regressed|previous .*visible/i);
    },
  );

  it.each(["substituted PNG", "directory"] as const)("resolves a %s at the published preview path as a text-only failure", async (kind) => {
    const pi = await register(), output = join(session, "interposed.png");
    const original = (await vi.importActual<typeof import("node:fs")>("node:fs")).renameSync;
    let interposed = false;
    renameMock.mockImplementation((from, to) => {
      original(from, to);
      if (to !== output) return;
      // Let the synchronous commit finish, then model the path changing before
      // the handler can read the newly committed image for the attachment.
      queueMicrotask(() => {
        interposed = true;
        unlinkSync(output);
        if (kind === "directory") mkdirSync(output);
        else writeFileSync(output, blue);
      });
    });
    const result = await preview(pi, output);
    expect(interposed).toBe(true);
    assertFailure(result, "Export failed:");
    expect(text(result)).not.toMatch(/image attached below/i);
  });

  it("retires tracked preview files across pages and final export, but not transcript images or pre-restart files", async () => {
    const pi = await register();
    const p1 = join(session, "p1.png"), p2 = join(session, "p2.png"), before = join(session, "before-restart.png"), after = join(session, "after-restart.png");
    const first = await preview(pi, p1, 1, "vision", "page-one");
    assertImage(first, red);
    remember(pi, "page-one", first);
    raster = blue;
    const second = await preview(pi, p2, 2, "vision", "page-two");
    assertImage(second, blue);
    remember(pi, "page-two", second);
    expect.soft(text(second)).not.toMatch(/regressed|previous .*visible/i);
    expect(existsSync(p1)).toBe(false);
    expect(await readFile(p2)).toEqual(blue);
    const final = () => ({ input: join(session, "same.drawio"), format: "svg" });
    expect(text(await pi.call("drawio_export", final()))).toMatch(/^Exported /);
    expect(existsSync(p2)).toBe(false);
    expect(pi.history.buildSessionContext().messages.filter((message) => message.role === "toolResult").map((message) => message.content[1])).toEqual([first.content[1], second.content[1]]);
    // Start fresh at the extension and library module level. Keep the actual Pi
    // session; it can still have comparable images when artifact tracking is gone.
    const last = await preview(pi, before, 1, "vision", "before-restart");
    assertImage(last, blue);
    remember(pi, "before-restart", last);
    vi.resetModules();
    const restarted = await register(session, pi.history);
    raster = red;
    const latest = await preview(restarted, after, 1);
    assertImage(latest, red);
    expect.soft(text(latest)).toMatch(/regressed/i);
    expect(text(await restarted.call("drawio_export", final()))).toMatch(/^Exported /);
    expect(existsSync(after)).toBe(false);
    expect(await readFile(before)).toEqual(blue);
  });

  it.each([ ["vision", false], ["vision", true], ["text", true] ] as const)(
    "reports a committed storyboard truthfully for %s (oversized: %s)", async (model, tooLarge) => {
      const pi = await register(), input = join(session, "same.drawio"), board = join(session, "same.storyboard.png");
      raster = tooLarge ? oversized : red;
      const r = await pi.call("drawio_animate", { input, steps: motion }, model);
      expect(text(r)).toMatch(/^Animated /);
      expect(r.details).toMatchObject({ storyboard: board, saved: true, imageAttached: !tooLarge });
      expect((await stat(board)).isFile()).toBe(true);
      const bytes = await readFile(board);
      expect(bytes).toEqual(raster);
      expect(bytes.readUInt32BE(16)).toBe(tooLarge ? 2001 : 8);
      if (tooLarge) {
        assertTextOnly(r);
        expect(text(r)).toMatch(model === "text" ? /model.*(?:cannot|does not).*view|not attached.*model/i : /2000|2,000|(?:review|image|attachment) (?:size|limit)|too (?:large|wide)/i);
      } else {
        assertImage(r, bytes);
      }
      expect(text(await pi.call("drawio_export", { input, format: "svg" }))).toMatch(/^Exported /);
      expect(await readFile(board)).toEqual(bytes);
    },
  );
});

describe("registered reader-first /drawme", () => {
  const webRequest = "a dark web diagram of order fulfillment: show the fulfillment queue sending repeatedly failed messages to its dead-letter queue at maxReceiveCount, readable at 820 px";
  const prose = (part: string) => part.replace(/`|\*\*/g, "").replace(/\s+/g, " ");

  async function followUp(pi: Registered, request = webRequest) {
    await pi.command("drawme", request);
    const message = pi.sendUserMessage.mock.lastCall?.[0];
    if (typeof message !== "string") throw new Error("Expected a registered /drawme follow-up message");
    return message;
  }

  function step(message: string, n: number) {
    // Exclude the quoted request and packaged references, including coincidental
    // numbered lists in either. Keep nested review passes with their parent.
    const [body] = message.split(/^# Packaged references\b/m, 1);
    const start = new RegExp(`^${n}\\. \\*\\*`, "m").exec(body);
    if (!start) throw new Error(`Missing /drawme workflow step ${n}`);
    return prose(body.slice(start.index + start[0].length).split(/^\d+\. \*\*|^Failure handling:/m, 1)[0]);
  }

  function section(markdown: string, heading: RegExp) {
    const match = heading.exec(markdown);
    if (!match) throw new Error(`Missing served section: ${heading}`);
    const level = match[0].match(/^#+/)![0].length;
    const nextHeading = match[0].startsWith("## Reference:") ? /^## Reference:/m : new RegExp(`^#{1,${level}} `, "m");
    return markdown.slice(match.index + match[0].length).split(nextHeading, 1)[0];
  }

  it("plans a question, trace and width, and makes both text alternatives conditional on web publication", async () => {
    const pi = await register();
    const message = await followUp(pi);
    expect(message).toContain(webRequest);
    const plan = step(message, 2);
    expect.soft(plan, "Plan frames who will read what").toMatch(/\b(?:reader|audience|viewer)\b/i);
    expect.soft(plan, "Plan names a reader question").toMatch(/\bquestion\b/i);
    expect.soft(plan, "Plan chooses a relationship to trace").toMatch(/\btrace\b|\bfollow\b[^.]{0,60}\b(?:relationship|connection|arrow|path)\b/i);
    expect.soft(plan).toMatch(/\b(?:facts|relationships|notation)\b/i);
    expect.soft(plan, "Plan sets publication width from the request/use, not the quoted 820 px").toMatch(/\b(?:viewing|display|delivery|reading|publication|intended|target)\b[^.]{0,70}\bwidth\b|\bwidth\b[^.]{0,70}\b(?:request|use|display)\b/i);
    const unspecified = step(await followUp(pi, "Show how orders reach fulfillment"), 2);
    expect.soft(unspecified, "assume a viewing width when absent instead of using a fixed fixture width").toMatch(/\bassum(?:e|ed|ption)\b/i);
    expect.soft(unspecified).not.toMatch(/\b820\b/);

    const final = step(message, 9);
    const web = /\b(?:for|if|when)\b[^.!?]{0,60}\bweb\b[^.!?]*(?:[.!?]\s+[^.!?]*)?/i.exec(final)?.[0] ?? "";
    expect.soft(web, "web final response includes short identification").toMatch(/(?:short|brief|concise|one[- ]line)[^.]{0,55}(?:identif|description|alt[- ]?text)/i);
    expect.soft(web, "web final response includes a separate text account of essential directed relationships").toMatch(/(?:(?:text(?:ual)?|plain[- ]language) (?:account|summary|description|equivalent|explanation)|(?:account|summary|description|explanation) in (?:plain )?text)[^.]{0,110}(?:essential|key|main)[^.]{0,45}(?:relationships?|relations?|connections?)/i);
    expect.soft(web, "include relationship direction, not just component names").toMatch(/\b(?:directed|direction|source and (?:target|destination)|who[^.]{0,40}whom|from[^.]{0,40}to)\b/i);
    expect.soft(final).not.toMatch(/\b(?:always|by default)\b[^.]{0,80}\b(?:sidecar|HTML)\b/i);
  });

  it("traces the reader's connection in the attached image and repairs meaning before paths before legibility", async () => {
    const pi = await register();
    const message = await followUp(pi);
    const review = step(message, 5);
    const imageBranch = review.split(/Image NOT attached/i, 1)[0];
    const connections = /Pass 3\b.*?(?=Pass 4\b)/i.exec(imageBranch)?.[0] ?? "";
    const holistic = /Pass 4\b.*/i.exec(imageBranch)?.[0] ?? "";
    expect.soft(connections, "trace the planned reader task, not just every generic edge").toMatch(/(?:reader|named|planned|chosen|expected|specific)[^.]{0,75}\b(?:trace|connection|relationship|path|edge|arrow)\b|\b(?:trace|edge|connection|relationship|path|arrow)\b[^.]{0,75}(?:named|chosen|for the reader)/i);
    expect.soft(connections).toMatch(/\b(?:source|origin|start)\b/i);
    expect.soft(connections).toMatch(/\b(?:destination|target|recipient|endpoint)\b/i);
    expect.soft(connections).toMatch(/\b(?:action|condition|trigger)\b/i);
    const trace = `${connections} ${holistic}`;
    expect.soft(trace, "use the actual image to answer the reader task").toMatch(/\b(?:trace|read|answer|follow|identify)\b[^.!?]{0,130}\b(?:from|in|on|using) (?:the |this |an? |its )?(?:attached |fresh |actual )?(?:render(?:ed image)?|preview|image)\b/i);
    expect.soft(trace).toMatch(/\b(?:width|(?:intended|actual|target|delivery|display|reading|publication) size)\b/i);
    expect.soft(holistic, "re-read the answer then compare it against the requested facts").toMatch(/\b(?:answer|trace|reader(?:'s|’s)? (?:question|task))\b.{0,210}\b(?:compare|check|confirm|verify)\b[^.]{0,90}\b(?:facts|request(?:ed)?|correctness)\b/i);
    const fixes = step(message, 6);
    const remedy = fixes.split(/(?<=[.!?])\s+/).find((sentence) =>
      /\b(?:content|meaning|semantics|facts)\b/i.test(sentence) && /\bfirst\b/i.test(sentence),
    ) ?? "";
    const clauses = remedy.split(/\s*(?:;|→|\bthen\b)\s*/i);
    const content = clauses.findIndex((clause) => /\b(?:content|meaning|semantics|facts)\b/i.test(clause));
    const route = clauses.findIndex((clause) => /\b(?:paths?|rout(?:es?|ing)|connectors?|trace)\b/i.test(clause));
    const legibility = clauses.findIndex((clause) => /\b(?:legibility|typography|reading[- ]size|readability|labels? and roles?)\b/i.test(clause));
    expect.soft(content >= 0 && content < route && route < legibility, "repair priority is content → route → legibility").toBe(true);
    expect.soft(`${imageBranch} ${step(message, 6)} ${step(message, 9)}`, "do not claim a width that was not actually inspected").toMatch(/(?:width|size)[^.]{0,150}(?:unverified|not (?:checked|inspected|seen|reviewed)|say so)|(?:unverified|not (?:checked|inspected|seen|reviewed))[^.]{0,100}(?:width|size)/i);
  });

  it("distinguishes an attached review from structural read-back and treats an unchecked route as unknown", async () => {
    const pi = await register();
    const message = await followUp(pi);
    const input = "orders.drawio", file = join(session, input);
    await copyFile(orders, file);
    const source = xml(await readFile(file, "utf8"));
    const edge = Array.from(source.getElementsByTagName("mxCell")).find((cell) => cell.getAttribute("id") === "e-deadletter");
    const points = edge?.getElementsByTagName("Array")[0];
    if (!points?.parentNode) throw new Error("The orders seed needs an explicitly routed dead-letter edge");
    // This local-only box is on the direct line between the terminals, but
    // outside the authored elbow. Both variants have the same box and graph.
    const obstacle = xml('<mxCell id="route-obstacle" value="Unrelated" vertex="1" parent="1"><mxGeometry x="1018" y="662" width="34" height="20" as="geometry"/></mxCell>').documentElement!;
    source.getElementsByTagName("root")[0].appendChild(source.importNode(obstacle, true));
    const save = () => writeFile(file, new XMLSerializer().serializeToString(source));
    await save();
    const uncheckedRoute = expect.stringMatching(/auto-routed.*cannot be route-checked.*e-deadletter/i);
    const predictedThrough = expect.stringMatching(/e-deadletter.*route-obstacle.*predicted/i);
    const authored = await pi.call("drawio_validate", { input });
    expect(authored.details).toMatchObject({ complete: true, errors: [] });
    expect(authored.details).not.toMatchObject({ warnings: expect.arrayContaining([uncheckedRoute]) });
    points.parentNode.removeChild(points);
    await save();
    const report = await pi.call("drawio_validate", { input });
    assertTextOnly(report);
    expect(report.details).toMatchObject({
      complete: true, errors: [],
      warnings: expect.arrayContaining([uncheckedRoute]),
      observations: expect.arrayContaining([predictedThrough]),
      score: { total: expect.any(Number), through: expect.any(Number), crossings: expect.any(Number), overlaps: expect.any(Number), anchors: expect.any(Number) },
    });
    expect(report.details).not.toMatchObject({ warnings: expect.arrayContaining([predictedThrough]) });
    expect(text(report)).toMatch(/[1-9]\d* unresolved warning\(s\)/i);

    const options = { input, mode: "preview", width: 820 };
    // The test renderer supplies a PNG so we can test the attachment gate, not
    // whether someone could actually read a label from the mock pixels.
    raster = png(820, 4, 240);
    const attached = await pi.call("drawio_export", options, "vision");
    assertImage(attached, raster);
    expect(text(attached)).toMatch(/image attached/i);
    for (const model of ["text", "unknown"] as const) {
      const unattached = await pi.call("drawio_export", options, model);
      assertTextOnly(unattached);
      expect(text(unattached)).toMatch(/not attached/i);
      const readBack = await pi.call("drawio_explain", { input }, model);
      assertTextOnly(readBack);
      expect(text(readBack)).toMatch(/fulfillment queue[^\n]*maxReceiveCount[^\n]*dead\\?-letter queue/i);
    }

    const review = step(message, 5);
    const fallback = review.split(/Image NOT attached\b/i)[1] ?? "";
    expect.soft(fallback).toMatch(/\bdrawio_validate\b/);
    expect.soft(fallback).toMatch(/\bdrawio_explain\b/);
    expect.soft(fallback).toMatch(/\bunknown\b/i);
    expect.soft(fallback).toMatch(/(?:render(?:ed)? (?:inspection|review)|visual (?:inspection|review))[^.]{0,100}(?:unverified|skipped|not (?:performed|verified|inspected))/i);
    const fixes = `${review} ${step(message, 6)}`;
    expect.soft(fixes, "unchecked does not mean detected crossing").toMatch(/unchecked[^.]{0,150}(?:not (?:proof|that|a measured|a detected)|unknown|cannot (?:inspect|check|verify))/i);
    expect.soft(fixes, "a predicted obstruction requires visual verification").toMatch(/predicted[^.]{0,150}(?:not (?:proof|measured|verified)|hint|verify|confirm)/i);
    expect.soft(fixes, "C2 comparisons require complete validation of the same graph").toMatch(/\bcomplete(?:ly|ness)?\b[^.!?]{0,180}\b(?:same|identical) graph\b|\b(?:same|identical) graph\b[^.!?]{0,180}\bcomplete(?:ly|ness)?\b/i);
    expect.soft(fixes, "hold other factors fixed in geometry comparisons").toMatch(/\b(?:fixed|unchanged|constant|identical|only)\b[^.]{0,100}\b(?:settings|content|theme|scale|width|geometry|placement|routing)\b|\b(?:settings|content|theme|scale|width|geometry|placement|routing|other factors|variables)\b[^.]{0,100}\b(?:fixed|unchanged|constant|identical|only)\b/i);
    expect.soft(fixes, "a structural score alone is not a visual verdict").toMatch(/\bscore\b[^.]{0,140}(?:not (?:proof|enough|a substitute|show|tell)|alone|secondary|never)|\b(?:never|do not)\b[^.]{0,110}\bscore\b/i);
    expect.soft(`${step(message, 3)} ${fixes}`, "do not relayout Mermaid conversion").toMatch(/\b(?:never|do not|don’t|don't|no|skip)\b[^.]{0,100}\b(?:drawio_layout|layout|relayout|re-layout|reorder)\b[^.]{0,100}\bMermaid\b|\bMermaid\b[^.]{0,100}\b(?:never|do not|don’t|don't|no|skip)\b[^.]{0,100}\b(?:drawio_layout|layout|relayout|re-layout|reorder)\b/i);
  });

  it("serves notation and routing choices under the matching type and XML sections", async () => {
    const message = await followUp(await register());
    const types = section(message, /^## Reference: diagram types\b.*$/mi);
    const er = prose(section(types, /^## ERD\b.*$/m));
    const sequence = prose(section(types, /^## Sequence Diagram\b.*$/m));
    const c4 = prose(section(types, /^## C4 Model\b.*$/m));
    expect.soft(er).toMatch(/\b(?:PK|primary keys?)\b.*\b(?:FK|foreign keys?)\b/i);
    expect.soft(er).toMatch(/\b(?:cardinality|crow.s[- ]foot)\b/i);
    expect.soft(er, "relationships attach at the relevant column rows").toMatch(/\brow[- ]level\b[^.]{0,80}\b(?:terminals?|anchors?|endpoints?)\b|\b(?:terminals?|anchors?|endpoints?)\b[^.]{0,80}\brows?\b|\bFK row\b[^.]{0,80}\b(?:key|PK) row\b/i);
    expect.soft(sequence).toMatch(/\blifelines?\b/i);
    expect.soft(sequence).toMatch(/\b(?:order|time)\b[^.]{0,65}top(?:[- ]to[- ]|\s*→\s*)bottom|top(?:[- ]to[- ]|\s*→\s*)bottom[^.]{0,65}\b(?:order|time)\b/i);
    expect.soft(sequence, "trace a message from sender to recipient").toMatch(/\b(?:sender|source)\b[^.]{0,100}\b(?:recipient|receiver|destination|target)\b/i);
    expect.soft(c4, "select the C4 level for the reader, rather than showing all levels").toMatch(/\b(?:reader|audience|question)\b[^.]{0,100}\b(?:view|level)\b|\b(?:view|level)\b[^.]{0,100}\b(?:reader|audience|question)\b/i);

    const authoring = section(message, /^## Reference: XML authoring\b.*$/mi);
    const repairs = prose(section(authoring, /^### Fix recipes\b.*$/m));
    const layout = prose(section(authoring, /^### Layout tips\b.*$/m));
    const routing = `${repairs} ${layout}`;
    expect.soft(routing, "separate parallel paths locally before moving good endpoints").toMatch(/(?:parallel|waypoints?)[^.]{0,160}(?:before mov|keep|without mov|unchanged)|(?:good|correct|keep|without mov)[^.]{0,160}(?:parallel|waypoints?)/i);
    expect.soft(`${repairs} ${layout}`, "reserve layered reordering for interleaved branches").toMatch(/\binterleav\w*\b[^.]{0,140}\blayer(?:ed|s)?\b|\blayer(?:ed|s)?\b[^.]{0,140}\binterleav\w*\b/i);
  });

  it("serves separate reading-size contrast thresholds and secondary cues without promising conformance", async () => {
    const message = await followUp(await register());
    const styles = section(message, /^## Reference: style presets\b.*$/mi);
    const theme = prose(section(styles, /^## Applying a theme\b.*$/m));
    expect.soft(theme).toMatch(/\b(?:actual|adjacent)\b[^.]{0,70}\b(?:fills?|backgrounds?|surfaces?|colou?rs?)\b/i);
    expect.soft(theme).toMatch(/\b(?:muted|secondary)\b[^.]{0,100}\b(?:text|labels?|details?)\b/i);
    function threshold(topic: string, ratio: string) {
      // Associate each ratio with its own subject, not a nearby different rule.
      const value = String.raw`\b${ratio.replace(".", "\\.")}\s*:\s*1\b`;
      return new RegExp([
        String.raw`\b${topic}\b(?:\s*\([^)]*\))?(?:(?!\band\b|\bfor\b)[^\d.;]){0,80}${value}`,
        String.raw`${value}\s*(?:for\s+|\(\s*|[—–:-]\s*)?${topic}\b`,
      ].join("|"), "i");
    }
    expect.soft(theme, "ordinary text: 4.5:1").toMatch(threshold("(?:ordinary|normal|regular|body) text", "4.5"));
    expect.soft(theme, "qualifying large text: 3:1").toMatch(threshold("(?:qualifying )?large (?:text|type)", "3"));
    expect.soft(theme).toMatch(/\b18\s*(?:pt|points?)\b/i);
    expect.soft(theme).toMatch(/\b14\s*(?:pt|points?)\b[^.]{0,35}\bbold\b|\bbold\b[^.]{0,35}\b14\s*(?:pt|points?)\b/i);
    expect.soft(theme, "essential graphics against adjacent colors: 3:1").toMatch(threshold("(?:essential|meaningful) (?:graphical objects?|graphics?|non-text (?:objects?|graphics?)|arrows?|strokes?|connectors?)", "3"));
    expect.soft(theme, "pair role colors with a second cue").toMatch(/\b(?:pair|reinforce|supplement)\b[^.]{0,70}\b(?:colou?r|hue)\b[^.]{0,110}\b(?:labels?|names?|shapes?|patterns?|dash(?:es|ed)?)\b/i);
    expect.soft(theme, "roles can be distinguished without hue").toMatch(/\bwithout (?:relying on )?(?:colou?r|hue)\b|\bgr[ae]yscale\b|\b(?:colou?r|hue) alone\b/i);
    expect.soft(theme, "design guidance, not file conformance").toMatch(/(?:not|rather than|no)\b[^.]{0,130}\b(?:conformance|compliance|certif|guarantee)\w*/i);
  });
});

describe("registered schemas, commands and diagnostics", () => {
  it("enforces public width/page and shape-limit schemas without exposing height", async () => {
    const { tools } = await register();
    const exp = tools.get("drawio_export")!.parameters, animate = tools.get("drawio_animate")!.parameters;
    const search = tools.get("drawio_shapesearch")!.parameters;
    expect(exp).toHaveProperty("properties.width");
    expect(exp).not.toHaveProperty("properties.height");
    for (const [schema, key] of [[exp, "width"], [exp, "pageIndex"], [animate, "pageIndex"]] as const) {
      expect(Value.Check(schema, { input: "x", [key]: 1 })).toBe(true);
      for (const value of [0, -1, 1.9]) expect(Value.Check(schema, { input: "x", [key]: value })).toBe(false);
    }
    for (const value of [0, 1, 2]) expect(Value.Check(search, { query: "ec2", limit: value })).toBe(true);
    for (const value of [-1, 1.9]) expect(Value.Check(search, { query: "ec2", limit: value })).toBe(false);
  });

  it("rejects invalid page selections before rendering and preserves an existing destination", async () => {
    const pi = await register(), output = join(session, "previous.svg"), before = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    await writeFile(output, before);
    for (const pageIndex of [0, 1.9, 3]) {
      const r = await pi.call("drawio_export", { input: join(session, "same.drawio"), output, format: "svg", pageIndex });
      assertFailure(r, "Export failed:", /page/i);
      expect(await readFile(output, "utf8")).toBe(before);
      expect(renderCount).toBe(0);
    }
    const valid = await pi.call("drawio_export", { input: join(session, "same.drawio"), output, format: "svg", pageIndex: 2 });
    expect(text(valid)).toMatch(/^Exported /);
    expect(await readFile(output, "utf8")).toContain("PageTwoControl");
  });

  it("honors the registered shape limit and ranks exact alphanumeric titles first", async () => {
    const pi = await register(), query = "ec2";
    expect((await pi.call("drawio_shapesearch", { query, limit: 0 })).details).toMatchObject({ matches: [] });
    expect((await pi.call("drawio_shapesearch", { query, limit: 1 })).details).toMatchObject({ matches: [{ title: expect.stringMatching(/^ec2$/i) }] });
  });

  it("returns structured complete/incomplete states and representative resolved tool failures", async () => {
    const pi = await register();
    expect.soft((await pi.call("drawio_validate", { input: join(session, "same.drawio") })).details).toMatchObject({ complete: true, errors: [] });
    const large = join(session, "large.drawio");
    await writeFile(large, Buffer.alloc(8 * 1024 * 1024 + 1, 32));
    const limited = await pi.call("drawio_validate", { input: large });
    expect.soft(limited.details).toMatchObject({ complete: false, limit: "bytes" });
    expect.soft(text(limited)).toMatch(/incomplete|not complete|limit/i);
    const input = join(session, "absent.drawio");
    for (const [tool, params, prefix] of [
      ["drawio_export", { input, format: "svg" }, "Export failed:"],
      ["drawio_animate", { input }, "Animate failed:"],
      ["drawio_fit_canvas", { input }, "Fit canvas failed:"],
      ["drawio_layout", { input, preset: "verticalFlow" }, "Layout failed:"],
      ["drawio_from_mermaid", { input }, "Mermaid conversion failed:"],
      ["drawio_explain", { input }, "Explain failed:"],
      ["drawio_open", { path: input }, "Open failed:"],
    ] as const) assertFailure(await pi.call(tool, params), prefix);
  });

  it.each([["30.2.4", true], ["30.0.4", false], [undefined, false]] as const)(
    "reports the discovered capability consistently (renderer: %s)", async (fixtureVersion, capable) => {
      version = fixtureVersion;
      const pi = await register();
      await pi.command("drawme-check");
      expect(pi.notify).toHaveBeenCalledTimes(1);
      const [notice, severity] = pi.notify.mock.calls[0] as [string, string];
      const check = await pi.call("drawio_check", {});
      expect(check.details).toMatchObject({ available: !!fixtureVersion });
      if (fixtureVersion === undefined) {
        expect(severity).toBe("error");
        expect(notice).toMatch(/install|configure/i);
        expect(notice).not.toMatch(/\bsupported\b/i);
      } else {
        expect(severity).toBe("info");
        expect(notice).toContain(fixtureVersion);
        expect(notice).toContain(renderer);
        expect.soft(notice).toMatch(/Mermaid/i);
        expect.soft(notice).toMatch(/layout/i);
        expect.soft(notice).toMatch(capable ? /\bsupported\b/i : /unsupported|not supported|unavailable/i);
        expect.soft(check.details).toMatchObject({ supportsMermaid: capable, supportsLayout: capable });
      }
      await pi.command("drawme", "Map the order workflow");
      const message = String(pi.sendUserMessage.mock.lastCall?.[0]);
      for (const [title, file] of [["diagram types", "diagram-types"], ["XML authoring", "xml-authoring"], ["style presets", "style-presets"]]) {
        expect.soft(message).toMatch(new RegExp(`^## Reference: ${title} \\(pre-loaded from .*${file}\\.md`, "m"));
      }
      const body = message.split(/^# Packaged references\b/m, 1)[0];
      if (capable) {
        expect.soft(message).toMatch(/^## Reference: Mermaid authoring \(pre-loaded from/m);
      } else {
        expect.soft(message).not.toMatch(/^## Reference: Mermaid authoring\b/m);
        if (fixtureVersion) {
          const fallback = body.split(/^Failure handling:/m)[1] ?? "";
          expect.soft(fallback, "author XML by hand instead of converting").toMatch(/[,.;]\s*hand[- ]author(?:\s+and\s+place)?\s+(?:the\s+)?XML\b/i);
          expect.soft(fallback, "place the XML without native layout").toMatch(/[,.;]\s*(?:hand[- ]author\s+and\s+place|manually\s+place)\s+(?:the\s+)?XML\b|[,.;]\s*place\s+(?:the\s+)?XML\s+(?:manually|by hand)\b/i);
          expect.soft(fallback, "continue ordinary rendering with the older Desktop").toMatch(/[.;]\s*(?:keep|continue)\s+validation,\s*(?:(?:pass[- ]based|visual)\s+)?review,?\s+and\s+final exports?\b/i);
          expect.soft(body).not.toContain("`drawio_from_mermaid`");
          for (const use of body.matchAll(/[^.\n]*`drawio_layout`[^.\n]*/g)) {
            expect.soft(use[0], "direct native layout only when supported").toMatch(/\bonly\b[^.]*\bCLI supports\b/i);
          }
        } else {
          const status = body.split("\n").find((line) => line.startsWith("1. **"));
          expect.soft(status).toMatch(/author and validate the editable .*XML/i);
          expect.soft(status).toMatch(/drawio_explain.*render is unverified/i);
          expect.soft(status).toMatch(/skip conversion, layout, previews, visual review, and exports/i);
        }
      }
      const converted = await pi.call("drawio_from_mermaid", { mermaid: "flowchart LR\n INLINE-->B" });
      const laidOut = await pi.call("drawio_layout", { input: join(session, "same.drawio"), preset: "verticalFlow" });
      if (capable) {
        expect(text(converted)).toMatch(/^Converted /);
        expect(text(laidOut)).toMatch(/^Laid out /);
        expect(renderCount).toBe(2);
      } else {
        assertFailure(converted, "Mermaid conversion failed:");
        assertFailure(laidOut, "Layout failed:");
        expect(renderCount).toBe(0);
      }
    },
  );

  it.each([true, false])("sends exactly one follow-up when /drawme is invoked (idle: %s)", async (idle) => {
    const pi = await register(session, undefined, idle);
    await pi.command("drawme", "Map the order workflow");
    expect(pi.sendUserMessage).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Map the order workflow"), { deliverAs: "followUp" });
  });

  it("distinguishes packaged stored motion from native animations in /drawme-export help and errors", async () => {
    const pi = await register(), input = "orders.drawio";
    const file = join(session, input);
    // A mirrored source lets this case reach the stored-motion diagnostic even
    // before cwd anchoring lands. The next test independently pins cwd behavior.
    await Promise.all([copyFile(orders, file), copyFile(orders, join(host, input))]);
    const before = await readFile(file);
    const stored = Array.from(xml(before.toString("utf8")).getElementsByTagName("UserObject")).find((cell) => cell.hasAttribute("drawmeMotion"))!;
    expect(JSON.parse(stored.getAttribute("drawmeMotion")!).steps).toHaveLength(12);
    await pi.command("drawme-export", `${input} animated-svg`);
    expect(pi.notify).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Export failed:/), "error");
    const failure = String(pi.notify.mock.calls[0][0]);
    expect(failure).toMatch(/stored|DrawMe motion/i);
    expect(failure).toMatch(/drawio_animate/);
    expect(failure).toMatch(/omit(?:ting)? .*steps|without .*steps/i);
    expect(await readFile(file)).toEqual(before);
    expect(existsSync(join(session, "orders.svg"))).toBe(false);
    pi.notify.mockClear();
    await pi.command("drawme-export");
    const help = `${pi.commands.get("drawme-export")!.description}\n${String(pi.notify.mock.calls[0]?.[0])}`;
    expect(help).toMatch(/drawio_animate/);
    expect(help).toMatch(/omit .*steps|without .*steps/i);
  });

  it("keeps native animated /drawme-export working with the session's input and implicit output", async () => {
    const pi = await register(), input = "native.drawio";
    await writeFile(join(host, input), graph("HostNativeDecoy"));
    await writeFile(join(session, input), graph("SessionNative", { flow: true }));
    await pi.command("drawme-export", `${input} animated-svg`);
    const output = join(session, "native.svg");
    expect(pi.notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(output), "info");
    expect(pi.notify.mock.calls[0][0]).toMatch(/animation verified/i);
    const svg = await readFile(output, "utf8");
    expect(svg).toContain("SessionNative");
    expect(svg).toContain("prefers-reduced-motion");
    expect(existsSync(join(host, basename(output)))).toBe(false);
  });
});
