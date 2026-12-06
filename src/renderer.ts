import { spawn } from "node:child_process";
import { addAbortListener } from "node:events";
import { existsSync, realpathSync, statSync } from "node:fs";
import { platform, release } from "node:os";
import { extname, isAbsolute, win32 } from "node:path";
import type { Readable } from "node:stream";
import { sessionPath } from "./diagram-files";

export interface DrawioInfo {
  available: boolean;
  binary?: string;
  version?: string;
  major?: number;
  supportsMermaid?: boolean;
  supportsLayout?: boolean;
  unavailableReason?: "root" | "wsl-windows" | "not-found";
}

export const FEATURE_MIN = "30.2.4";
export const INDEX_MIN = "32.4.1";

const PIPE_BYTES = 8192;
const RENDER_TIMEOUT = 120_000;
const PROBE_TIMEOUT = 15_000;
const TERMINATION_GRACE = 5_000;
const LAUNCH_OBSERVATION = 500;

class ProcessFailure extends Error {
  constructor(message: string, readonly code?: number | "ENOENT") {
    super(message);
  }
}

function startFailure(operation: string, error: unknown): ProcessFailure {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const why = code === "ENOENT" ? "executable not found"
    : code === "EACCES" || code === "EPERM" ? "permission denied" : "could not execute the program";
  return new ProcessFailure(`${operation} could not start: ${why}`, code === "ENOENT" ? code : undefined);
}

function exitFailure(operation: string, code: number | null, signal: NodeJS.Signals | null): ProcessFailure {
  const why = signal ?? (code === null ? "an unknown status" : `code ${code}`);
  return new ProcessFailure(`${operation} exited with ${why}`, code ?? undefined);
}

function abortError(operation: string): DOMException {
  return new DOMException(`${operation} canceled`, "AbortError");
}

function checkAborted(signal: AbortSignal | undefined, operation: string): void {
  if (signal?.aborted) throw abortError(operation);
}

interface CapturedPipe {
  bytes: Buffer;
  truncated: boolean;
}

function drainPipe(pipe: Readable): () => CapturedPipe {
  const bytes = Buffer.allocUnsafe(PIPE_BYTES);
  let length = 0;
  let truncated = false;
  pipe.on("data", (chunk: Buffer) => {
    const count = Math.min(chunk.length, bytes.length - length);
    length += chunk.copy(bytes, length, 0, count);
    if (count < chunk.length) truncated = true;
  });
  return () => ({ bytes: bytes.subarray(0, length), truncated });
}

function pipeText({ bytes }: CapturedPipe): string {
  const text = bytes.toString("utf8");
  if (Buffer.byteLength(text) <= PIPE_BYTES) return text;
  // Invalid UTF-8 (including a code point cut by the cap) can expand when decoded.
  const bounded = Buffer.allocUnsafe(PIPE_BYTES);
  return bounded.toString("utf8", 0, bounded.write(text));
}

function killTree(pid: number | undefined, group: boolean, signal: NodeJS.Signals): void {
  if (pid === undefined) return;
  try {
    process.kill(group ? -pid : pid, signal);
  } catch {
    // Already gone.
  }
}

async function captureCommand(
  bin: string,
  args: string[],
  timeout: number,
  signal: AbortSignal | undefined,
  operation: string,
): Promise<{ stdout: CapturedPipe; stderr: CapturedPipe }> {
  checkAborted(signal, operation);
  const group = platform() !== "win32";
  let child;
  try {
    child = spawn(bin, args, { detached: group, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    throw startFailure(operation, error);
  }
  const stdout = drainPipe(child.stdout);
  const stderr = drainPipe(child.stderr);

  return new Promise((resolve, reject) => {
    let settled = false;
    let stopped: Error | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const forceKill = () => {
      if (killTimer === undefined) return;
      clearTimeout(killTimer);
      killTimer = undefined;
      // On early close the leader is reaped, but its process group may still have members.
      killTree(child.pid, group, "SIGKILL");
    };
    const stop = (error: Error) => {
      if (settled || stopped) return;
      stopped = error;
      killTimer = setTimeout(forceKill, TERMINATION_GRACE);
      killTree(child.pid, group, "SIGTERM");
    };
    const timer = setTimeout(() => stop(new Error(`${operation} timed out after ${timeout / 1000}s`)), timeout);
    const abort = signal && addAbortListener(signal, () => stop(abortError(operation)));
    const finish = (error: Error | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      abort?.[Symbol.dispose]();
      if (group) forceKill();
      else clearTimeout(killTimer);
      if (error) reject(error);
      else resolve({ stdout: stdout(), stderr: stderr() });
    };
    child.on("error", (error) => finish(stopped ?? startFailure(operation, error)));
    child.once("close", (code, exitSignal) => finish(stopped ?? (code === 0 ? undefined : exitFailure(operation, code, exitSignal))));
  });
}

/** Drain both pipes, with a bounded prefix per pipe. On POSIX, cancellation targets the full process group. */
export async function run(
  bin: string,
  args: string[],
  timeout = RENDER_TIMEOUT,
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  const result = await captureCommand(bin, args, timeout, signal, "command");
  checkAborted(signal, "command");
  return { stdout: pipeText(result.stdout), stderr: pipeText(result.stderr) };
}

type VersionParts = [number, number, number];

function versionParts(version: string): VersionParts | undefined {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version);
  if (!match || match[0] !== version) return undefined;
  const parts: VersionParts = [Number(match[1]), Number(match[2]), Number(match[3])];
  return parts.every(Number.isSafeInteger) ? parts : undefined;
}

function versionAtLeast(current: VersionParts, floor: string): boolean {
  const min = versionParts(floor)!;
  for (const [i, part] of current.entries()) {
    if (part !== min[i]) return part > min[i];
  }
  return true;
}

export function supportsPageIndex(version: string | undefined): boolean {
  const parts = version && versionParts(version);
  return !!parts && versionAtLeast(parts, INDEX_MIN);
}

/** Startup logs may precede the version; don't guess from a partial or ambiguous line. */
function probeVersion(stdout: CapturedPipe): { version: string; parts: VersionParts } | undefined {
  if (stdout.truncated) return undefined;
  let found: { version: string; parts: VersionParts } | undefined;
  for (const version of stdout.bytes.toString("utf8").split(/\r?\n/)) {
    const parts = versionParts(version);
    if (parts) {
      if (found) return undefined;
      found = { version, parts };
    }
  }
  return found;
}

export function rendererUnavailable(info: DrawioInfo): string {
  if (info.unavailableReason === "root") {
    return "DrawMe will not run draw.io as root on Linux. Run Pi as an unprivileged user to keep the renderer sandbox enabled.";
  }
  if (info.unavailableReason === "wsl-windows") {
    return "DrawMe cannot use the Windows draw.io renderer from WSL. Install native Linux draw.io in WSL and use Xvfb when headless.";
  }
  return "draw.io CLI not found or could not start. Install draw.io Desktop (macOS: `brew install --cask drawio`; " +
    "other platforms: https://github.com/jgraph/drawio-desktop/releases). On headless Linux install Xvfb, " +
    "or select an installed renderer with an absolute DRAWME_DRAWIO_BINARY path in Pi's launch environment.";
}

export function assertRendererUser(plat: string, isRoot: boolean): void {
  if (plat === "linux" && isRoot) throw new Error(rendererUnavailable({ available: false, unavailableReason: "root" }));
}

function isRootUser(): boolean {
  return process.getuid?.() === 0 || process.geteuid?.() === 0;
}

function isWsl(plat: string): boolean {
  return plat === "linux" && (!!process.env.WSL_INTEROP || !!process.env.WSL_DISTRO_NAME || /microsoft/i.test(release()));
}

/** Floor at 1280x1024; leave room for the larger requested raster axis, capped at 8192. */
export function xvfbScreen(args: string[]): string {
  const want = Math.max(flagNumber(args, "--width"), flagNumber(args, "--height"));
  const side = want > 0 ? Math.min(8192, want + 256) : 0;
  return `${Math.max(1280, side)}x${Math.max(1024, side)}x24`;
}

function flagNumber(args: string[], flag: string): number {
  const i = args.indexOf(flag);
  return i >= 0 ? Number(args[i + 1]) || 0 : 0;
}

/** The same preparation for probes and real work. The display command is never executed. */
async function executeRenderer(
  binary: string,
  args: string[],
  timeout: number,
  signal: AbortSignal | undefined,
  operation: string,
): Promise<{ command: string; stdout: CapturedPipe }> {
  if (platform() === "linux" && !process.env.DISPLAY) {
    const screen = `-screen 0 ${xvfbScreen(args)}`;
    try {
      const { stdout } = await captureCommand("xvfb-run", ["-a", `--server-args=${screen}`, binary, ...args], timeout, signal, operation);
      return { command: `xvfb-run -a --server-args="${screen}" ${binary} ${args.join(" ")}`, stdout };
    } catch (error) {
      // A present wrapper that failed isn't permission to launch directly.
      if (!(error instanceof ProcessFailure && error.code === "ENOENT")) throw error;
    }
  }
  const { stdout } = await captureCommand(binary, args, timeout, signal, operation);
  return { command: `${binary} ${args.join(" ")}`, stdout };
}

function candidatesFor(plat: string): string[] {
  const candidates = ["drawio", "draw.io"];
  if (plat === "darwin") candidates.push("/Applications/draw.io.app/Contents/MacOS/draw.io");
  if (plat === "win32") {
    candidates.push(String.raw`C:\Program Files\draw.io\draw.io.exe`, String.raw`C:\Program Files (x86)\draw.io\draw.io.exe`);
  }
  return candidates;
}

/** Only trusted code or an absolute path configured in Pi's launch environment can override discovery. */
export async function resolveBinary(trustedOverride?: string, signal?: AbortSignal): Promise<DrawioInfo> {
  const operation = "draw.io version probe";
  checkAborted(signal, operation);
  const plat = platform();
  if (plat === "linux" && isRootUser()) return { available: false, unavailableReason: "root" };
  const wsl = isWsl(plat);
  const configured = process.env.DRAWME_DRAWIO_BINARY;
  const preferred = trustedOverride || (configured && isAbsolute(configured) ? configured : undefined);
  const candidates = new Set(preferred ? [preferred, ...candidatesFor(plat)] : candidatesFor(plat));
  for (const bin of candidates) {
    checkAborted(signal, operation);
    if (wsl && /\.exe$/i.test(bin)) continue;
    if ((bin.includes("/") || bin.includes("\\")) && !existsSync(bin)) continue;
    try {
      const { stdout } = await executeRenderer(bin, ["--version"], PROBE_TIMEOUT, signal, operation);
      checkAborted(signal, operation);
      const found = probeVersion(stdout);
      if (found) {
        const supportsFeatures = versionAtLeast(found.parts, FEATURE_MIN);
        return {
          available: true, binary: bin, version: found.version, major: found.parts[0],
          supportsMermaid: supportsFeatures, supportsLayout: supportsFeatures,
        };
      }
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
      // Didn't identify this candidate; try the next one unless canceled.
    }
  }
  checkAborted(signal, operation);
  return { available: false, unavailableReason: wsl ? "wsl-windows" : "not-found" };
}

/** Run a selected renderer. Callers must anchor local file operands, not flags or inline content. */
export async function invokeRenderer(binary: string, args: string[], signal?: AbortSignal): Promise<string> {
  const operation = "draw.io renderer";
  checkAborted(signal, operation);
  const plat = platform();
  assertRendererUser(plat, isRootUser());
  if (isWsl(plat) && /\.exe$/i.test(binary)) {
    throw new Error(rendererUnavailable({ available: false, unavailableReason: "wsl-windows" }));
  }
  const { command } = await executeRenderer(binary, args, RENDER_TIMEOUT, signal, operation);
  checkAborted(signal, operation);
  return command;
}

const DOCUMENT_EXTENSIONS = new Set([".drawio", ".png", ".svg", ".pdf", ".jpg", ".jpeg"]);

function launchXdgOpen(document: string): Promise<void> {
  const operation = "xdg-open";
  const failure = (error: Error) => new Error(`${error.message}. Check that xdg-open and a desktop file association are available.`);
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn("/usr/bin/xdg-open", [document], { detached: true, stdio: "ignore" });
    } catch (error) {
      reject(failure(startFailure(operation, error)));
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    child.once("spawn", () => {
      timer = setTimeout(() => {
        // A foreground viewer is legitimate. Keep no Node handle and never signal it.
        child.unref();
        resolve();
      }, LAUNCH_OBSERVATION);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(failure(startFailure(operation, error)));
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(failure(exitFailure(operation, code, signal)));
    });
  });
}

/** Hand an existing diagram or export to its default application; no renderer or version gate. */
export async function openFile(path: string): Promise<{ opener: string }> {
  const input = sessionPath(process.cwd(), path);
  if (!existsSync(input)) throw new Error(`file not found: ${path}`);
  const document = realpathSync.native(input);
  if (!statSync(document).isFile()) throw new Error(`not a regular file: ${path}`);
  if (!DOCUMENT_EXTENSIONS.has(extname(document).toLowerCase())) {
    throw new Error(`not a supported diagram or export: ${path}`);
  }

  const plat = platform();
  if (plat === "darwin") {
    await captureCommand("open", [document], PROBE_TIMEOUT, undefined, "open");
    return { opener: "open" };
  }
  if (plat === "win32") {
    const root = process.env.SystemRoot;
    if (!root || !win32.isAbsolute(root)) throw new Error("Windows SystemRoot is not configured");
    // Call the system's file-association helper directly, not cmd.exe's start command.
    await captureCommand(win32.join(root, "System32", "rundll32.exe"),
      ["shell32.dll,ShellExec_RunDLL", document], PROBE_TIMEOUT, undefined, "rundll32");
    return { opener: "rundll32" };
  }
  await launchXdgOpen(document);
  return { opener: "xdg-open" };
}
