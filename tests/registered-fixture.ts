import { ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { crc32, deflateSync } from "node:zlib";
import { SessionManager, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { DOMParser, XMLSerializer, type Element } from "@xmldom/xmldom";
import { afterEach, beforeEach, expect, vi } from "vitest";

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
const privateMarker = "drawme-fixture-private-marker";
const red = png(8, 4, 240);
const blue = png(8, 4, 20);
const oversized = png(2001, 4, 90);
const motion = [{ effect: "fadeOut", cells: ["a"], duration: 250 }];
let sandbox: string, host: string, session: string, renderer: string;
let version: string | undefined, raster: Buffer, noisy: boolean;
let renderCount: number, nextPid: number;
const boardInputs: string[] = [];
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

// Seed a pinned, straight route with three individually identifiable painted shafts.
// This same fixture drives the legacy 140-unit shaft and enhanced chain checks.
function journeyPage(stored?: unknown) {
  const root = stored === undefined
    ? '<mxCell id="0"/>'
    : `<UserObject id="0" drawmeMotion="${escapeXml(JSON.stringify(stored))}"><mxCell/></UserObject>`;
  const nodes = ["Browser", "CDN", "Gateway", "Auth Service"].map((label, i) =>
    `<mxCell id="${"abcd"[i]}" parent="1" vertex="1" value="${label}" style="strokeColor=#334155;"><mxGeometry x="${40 + i * 200}" y="100" width="60" height="40" as="geometry"/></mxCell>`);
  const edges = Array.from({ length: 3 }, (_, i) =>
    `<mxCell id="hop${i + 1}" parent="1" edge="1" source="${"abcd"[i]}" target="${"abcd"[i + 1]}" value="Hop ${i + 1}" style="edgeStyle=none;endArrow=block;startArrow=none;exitX=1;exitY=0.5;entryX=0;entryY=0.5;strokeWidth=2;strokeColor=#60A5FA;"><mxGeometry relative="1" as="geometry"/></mxCell>`);
  return `<mxfile><diagram id="journey" name="Journey"><mxGraphModel page="1" pageWidth="800" pageHeight="240" background="#0B1220"><root>${root}<mxCell id="1" parent="0"/>${nodes.join("")}${edges.join("")}</root></mxGraphModel></diagram></mxfile>\n`;
}

function paintedCell(page: Element, id: string, label: string, flow: boolean | undefined): string {
  const hop = /^hop([1-3])$/.exec(id);
  if (page.getAttribute("id") !== "journey") {
    return `<text>${escapeXml(label)}</text><path d="M20 20L40 40"${flow ? ' style="animation: fixture-flow 1s linear infinite"' : ""}/>`;
  }
  if (!hop) {
    const index = ["a", "b", "c", "d"].indexOf(id);
    if (index < 0) return "";
    return `<rect x="${40 + index * 200}" y="100" width="60" height="40" fill="#111827" stroke="#334155"/><text>${escapeXml(label)}</text>`;
  }
  const from = 100 + (Number(hop[1]) - 1) * 200, to = from + 140;
  return `<g><path fill="none" stroke="#60A5FA" stroke-width="2" d="M ${from} 120 L ${to} 120"/><path fill="#60A5FA" stroke="#60A5FA" d="M ${to} 120 l -8 -4 l 0 8 Z"/></g><g><text>${escapeXml(label)}</text></g>`;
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
      return `<g data-cell-id="${escapeXml(id)}">${paintedCell(page, id, label, flow)}</g>`;
    });
    const area = page.getAttribute("id") === "journey" ? [800, 240] : [300, 100];
    writeFileSync(output, `<svg xmlns="http://www.w3.org/2000/svg" width="${area[0]}px" height="${area[1]}px" viewBox="0 0 ${area.join(" ")}">${cells.join("")}</svg>`);
  } else {
    // Export only what these tests request; native byte policies have their own suite.
    if (arg(args, "-f") !== "png" || args.includes("-e")) throw new Error("fixture expected an unembedded PNG");
    if (doc.getElementsByTagName("diagram").item(0)?.getAttribute("name") === "Storyboard") boardInputs.push(source);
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
  boardInputs.length = 0;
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

export { active, assertFailure, assertImage, assertTextOnly, blue, boardInputs, digest, graph, host, journeyPage, motion, oversized, preview,
  privateMarker, red, register, remember, renameMock, renderer, renderCount, sandbox, session, spawnMock, text, xml };
export type { Registered, Result };

export function useRaster(image: Buffer) { raster = image; }
export function useRendererVersion(value: string | undefined) { version = value; }
export function makeRendererFail() { noisy = true; }
export function pauseRenderer() { return hold = renderBarrier(); }
