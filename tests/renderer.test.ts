import { ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { platform, release, tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionPath } from "../src/diagram-files";
import { invokeRenderer, rendererUnavailable, resolveBinary, run, supportsPageIndex, xvfbScreen } from "../src/renderer";

vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  spawn: vi.fn(),
}));
vi.mock("node:os", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:os")>(),
  platform: vi.fn(),
  release: vi.fn(),
}));

const spawnMock = vi.mocked(spawn);
const actualSpawn = (await vi.importActual<typeof import("node:child_process")>("node:child_process")).spawn;
const identities = ["getuid", "geteuid"] as const;
const uidDescriptors = identities.map((key) => Object.getOwnPropertyDescriptor(process, key));

function mockUid(uid: number) {
  for (const key of identities) Object.defineProperty(process, key, { configurable: true, value: () => uid });
}

function fakeChild() {
  return Object.assign(new ChildProcess(), { stdout: new PassThrough(), stderr: new PassThrough() });
}

function finishChild(stdout: string, exitCode = 0) {
  const child = fakeChild();
  queueMicrotask(() => {
    child.stdout.end(stdout);
    child.stderr.end();
    child.emit("close", exitCode, null);
  });
  return child;
}

function missingChild() {
  const child = fakeChild();
  queueMicrotask(() => child.emit("error", Object.assign(new Error("not found"), { code: "ENOENT" })));
  return child;
}

beforeEach(() => {
  vi.stubEnv("DRAWME_DRAWIO_BINARY", undefined);
  vi.stubEnv("WSL_INTEROP", undefined);
  vi.stubEnv("WSL_DISTRO_NAME", undefined);
  vi.stubEnv("DISPLAY", ":0");
  mockUid(1000);
  vi.mocked(platform).mockReturnValue("linux");
  vi.mocked(release).mockReturnValue("6.12.0");
  spawnMock.mockReset().mockImplementation(() => finishChild("32.4.1\n"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  identities.forEach((key, index) => {
    const descriptor = uidDescriptors[index];
    if (descriptor) Object.defineProperty(process, key, descriptor);
    else Reflect.deleteProperty(process, key);
  });
});

describe("renderer discovery", () => {
  it("uses Xvfb for both the headless version probe and work, ignoring Electron startup logs", async () => {
    vi.stubEnv("DISPLAY", undefined);
    const input = sessionPath(process.cwd(), "-Team Plan.drawio");
    const output = sessionPath(process.cwd(), "-Team Plan.png");
    spawnMock.mockImplementation((bin, args) => {
      if (bin !== "xvfb-run") return finishChild("", 1);
      return finishChild(args?.includes("--version") ? "[Electron] Startup warning at 12:31\r\n32.4.1\r\n" : "");
    });

    const info = await resolveBinary();
    expect(info).toMatchObject({ available: true, binary: "drawio", version: "32.4.1", major: 32 });
    const args = ["-x", "--width", "2000", "-o", output, input];
    await expect(invokeRenderer(info.binary!, args)).resolves.toMatch(/^xvfb-run -a /);
    expect(spawnMock.mock.calls.map(([bin, argv]) => [bin, argv])).toEqual([
      ["xvfb-run", ["-a", "--server-args=-screen 0 1280x1024x24", "drawio", "--version"]],
      ["xvfb-run", ["-a", "--server-args=-screen 0 2256x2256x24", "drawio", ...args]],
    ]);
  });

  it("uses a direct call with a display and preserves the Xvfb screen bounds", async () => {
    await expect(resolveBinary()).resolves.toMatchObject({ available: true, binary: "drawio" });
    expect(spawnMock).toHaveBeenCalledExactlyOnceWith("drawio", ["--version"], expect.anything());
    expect(xvfbScreen(["--height", "900"])).toBe("1280x1156x24");
    expect(xvfbScreen(["--width", "20000"])).toBe("8192x8192x24");
  });

  it("tries direct mode when the Xvfb executable is missing", async () => {
    vi.stubEnv("DISPLAY", undefined);
    spawnMock.mockImplementationOnce(missingChild);
    await expect(resolveBinary()).resolves.toMatchObject({ available: true, binary: "drawio" });
    expect(spawnMock.mock.calls.map(([bin]) => bin)).toEqual(["xvfb-run", "drawio"]);
  });

  it("does not try direct mode when an installed Xvfb wrapper exits unsuccessfully", async () => {
    vi.stubEnv("DISPLAY", undefined);
    spawnMock.mockImplementation(() => finishChild("", 127));
    await expect(resolveBinary()).resolves.toEqual({ available: false, unavailableReason: "not-found" });
    expect(spawnMock.mock.calls.map(([bin]) => bin)).toEqual(["xvfb-run", "xvfb-run"]);
  });

  it("reports missing renderer candidates as unavailable", async () => {
    spawnMock.mockImplementation(missingChild);
    const info = await resolveBinary();
    expect(info).toEqual({ available: false, unavailableReason: "not-found" });
    expect(rendererUnavailable(info)).toContain("Install draw.io Desktop");
  });

  it.each([
    ["only diagnostic numbers", "Electron 30.2.4\nCode 1\n"],
    ["ambiguous complete lines", "32.4.1\n30.2.4\n"],
    ["a cap-truncated version line", `${"x".repeat(8185)}\n32.4.100\n`],
  ])("rejects %s instead of guessing the version", async (_label, stdout) => {
    spawnMock.mockImplementation(() => finishChild(stdout));
    await expect(resolveBinary()).resolves.toMatchObject({ available: false });
  });

  it.each([["30.0.4", false], ["30.2.4", true]])("reports capabilities according to the verified floor (%s)", async (version, supported) => {
    spawnMock.mockImplementation(() => finishChild(`${version}\n`));
    await expect(resolveBinary()).resolves.toMatchObject({
      available: true, version, supportsMermaid: supported, supportsLayout: supported,
    });
  });

  it("permits explicit page indices only at or after the one-based baseline", () => {
    expect([undefined, "26.2.15", "27.0.2", "32.4.0", "32.4.1", "32.10.0"].map(supportsPageIndex))
      .toEqual([false, false, false, false, true, true]);
  });

  it("refuses root before either probing or starting a renderer, even with an explicit override", async () => {
    mockUid(0);
    const info = await resolveBinary("trusted-drawio");
    expect(info).toEqual({ available: false, unavailableReason: "root" });
    expect(rendererUnavailable(info)).toMatch(/unprivileged user.*sandbox/i);
    await expect(invokeRenderer("trusted-drawio", ["-x"])).rejects.toThrow(/unprivileged user.*sandbox/i);
    expect(spawnMock).not.toHaveBeenCalled();

    mockUid(1000);
    await expect(resolveBinary("trusted-drawio")).resolves.toMatchObject({ available: true, binary: "trusted-drawio" });
    await invokeRenderer("trusted-drawio", ["-x"]);
    expect(spawnMock.mock.calls.map(([, argv]) => argv)).toEqual([["--version"], ["-x"]]);
  });

  it("does not use a Windows .exe on WSL for detection, mounted-drive export or inline conversion", async () => {
    vi.mocked(release).mockReturnValue("5.15.167.4-microsoft-standard-WSL2");
    const dir = await mkdtemp(join(tmpdir(), "drawme-wsl-"));
    try {
      const windows = join(dir, "Windows draw.io.EXE");
      await writeFile(windows, "");
      spawnMock.mockImplementation(missingChild);
      const info = await resolveBinary(windows);
      for (const input of ["/mnt/c/Team Plan.drawio", "/tmp/scratch/diagram.mmd"]) {
        await expect(invokeRenderer(windows, ["-x", input])).rejects.toThrow(/install native Linux draw\.io in WSL/i);
      }
      expect(spawnMock.mock.calls.map(([bin]) => bin)).toEqual(["drawio", "draw.io"]);
      expect(info).toEqual({ available: false, unavailableReason: "wsl-windows" });
      expect(rendererUnavailable(info)).toMatch(/install native Linux draw\.io in WSL/i);

      spawnMock.mockImplementation(() => finishChild("32.4.1\n"));
      const native = await resolveBinary(windows);
      expect(native).toMatchObject({ available: true, binary: "drawio" });
      await invokeRenderer(native.binary!, ["-x", "/mnt/c/Team Plan.drawio"]);
      expect(spawnMock).toHaveBeenLastCalledWith("drawio", ["-x", "/mnt/c/Team Plan.drawio"], expect.anything());

      vi.mocked(platform).mockReturnValue("win32");
      await expect(resolveBinary(windows)).resolves.toMatchObject({ available: true, binary: windows });
      expect(spawnMock).toHaveBeenLastCalledWith(windows, ["--version"], expect.anything());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("stops discovery on abort instead of trying another binary", async () => {
    const controller = new AbortController();
    spawnMock.mockImplementationOnce(() => {
      queueMicrotask(() => controller.abort(new Error("private abort reason")));
      return finishChild("", 1);
    });
    await expect(resolveBinary(undefined, controller.signal)).rejects.toMatchObject({
      name: "AbortError", message: "draw.io version probe canceled",
    });
    expect(spawnMock).toHaveBeenCalledExactlyOnceWith("drawio", ["--version"], expect.anything());
  });
});

describe("renderer processes", () => {
  const noise = `
    for (const stream of [process.stdout, process.stderr]) {
      stream.write("private-fixture-marker:" + "x".repeat(262144));
    }
    process.exitCode = Number(process.argv[1]);
  `;

  it("drains large writes to completion while retaining at most 8192 bytes per pipe", async () => {
    vi.mocked(platform).mockReturnValue(process.platform);
    spawnMock.mockImplementation(actualSpawn);
    const { stdout, stderr } = await run(process.execPath, ["-e", noise, "0"], 5000);
    expect([stdout, stderr].map((pipe) => Buffer.byteLength(pipe))).toEqual([8192, 8192]);
    expect(stdout).toMatch(/^private-fixture-marker:/);
    expect(stderr).toMatch(/^private-fixture-marker:/);
  });

  it("reports the renderer exit without exposing child output or argv", async () => {
    vi.mocked(platform).mockReturnValue(process.platform);
    spawnMock.mockImplementation(actualSpawn);
    const error: unknown = await invokeRenderer(process.execPath, ["-e", noise, "7", "private-argv-marker"])
      .catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ message: "draw.io renderer exited with code 7" });
    expect(error).not.toHaveProperty("stderr");
    expect(error).not.toHaveProperty("stdout");
    expect(error).not.toHaveProperty("cause");
    expect(JSON.stringify(error)).not.toMatch(/private-(fixture|argv)-marker/);
  });

  it("does not start an already canceled renderer invocation", async () => {
    await expect(invokeRenderer("drawio", ["-x"], AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32")("cancels the live renderer group and waits until the leader has reaped its child", async () => {
    const controller = new AbortController();
    let child: ChildProcess | undefined;
    let ready!: Promise<unknown[]>;
    let closed!: Promise<unknown[]>;
    spawnMock.mockImplementationOnce((bin, args, options) => {
      child = actualSpawn(bin, args, options);
      ready = once(child.stdout!, "data", { signal: AbortSignal.timeout(3000) });
      closed = once(child, "close");
      return child;
    });
    const script = `
      const subprocess = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {stdio: "ignore"});
      process.on("SIGTERM", () => {});
      subprocess.once("exit", () => process.exit());
      subprocess.once("spawn", () => console.log(process.pid + " " + subprocess.pid));
    `;
    const result = invokeRenderer(process.execPath, ["-e", script], controller.signal).catch((error: unknown) => error);
    try {
      const [pids] = await Promise.race([ready, closed.then(() => { throw new Error("fixture closed before readiness"); })]);
      const [leaderPid, subprocessPid] = String(pids).trim().split(" ").map(Number);
      expect(leaderPid).toBe(child?.pid);
      expect(subprocessPid).toBeGreaterThan(0);
      controller.abort();
      const limit = once(AbortSignal.timeout(2500), "abort").then(() => new Error("renderer did not cancel promptly"));
      await expect(Promise.race([result, limit])).resolves.toMatchObject({ name: "AbortError" });
      expect(() => process.kill(leaderPid, 0)).toThrow(/ESRCH/);
      expect(() => process.kill(subprocessPid, 0)).toThrow(/ESRCH/);
      await expect(invokeRenderer("drawio", ["-x"])).resolves.toBe("drawio -x");
    } finally {
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          // The process group may already have exited.
        }
      }
      await closed;
    }
  }, 8000);

  it("escalates timeout termination and settles after the child closes once", async () => {
    vi.useFakeTimers();
    const child = Object.assign(fakeChild(), { pid: 12345 });
    const kill = vi.spyOn(process, "kill").mockReturnValue(true);
    spawnMock.mockReturnValueOnce(child);
    const settled = vi.fn();
    const result = run("drawio", [], 20);
    void result.then(settled, settled);

    await vi.advanceTimersByTimeAsync(20);
    expect(kill).toHaveBeenCalledExactlyOnceWith(-12345, "SIGTERM");
    await vi.advanceTimersByTimeAsync(5000);
    expect(kill).toHaveBeenLastCalledWith(-12345, "SIGKILL");
    expect(settled).not.toHaveBeenCalled();

    child.emit("close", null, "SIGKILL");
    await expect(result).rejects.toThrow("timed out after 0.02s");
    expect(settled).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
