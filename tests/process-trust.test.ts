import { ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openFile, resolveBinary } from "../src/renderer";
import drawme from "../src/index";
import { makeMockPi } from "./fixtures";

vi.mock("node:child_process", async (importOriginal) => ({
  ChildProcess: (await importOriginal<typeof import("node:child_process")>()).ChildProcess,
  spawn: vi.fn(),
}));
vi.mock("node:os", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:os")>(),
  platform: vi.fn(),
}));

const spawnMock = vi.mocked(spawn);
let dir: string;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "drawme-process-")));
  vi.stubEnv("DRAWME_DRAWIO_BINARY", undefined);
  vi.mocked(platform).mockReturnValue("darwin");
  spawnMock.mockReset().mockImplementation((_bin, args) => {
    const child = Object.assign(new ChildProcess(), { stdout: new PassThrough(), stderr: new PassThrough() });
    queueMicrotask(() => {
      child.emit("spawn");
      child.stdout.end(Array.isArray(args) && args[0] === "--version" ? "30.2.4\n" : "");
      child.stderr.end();
      child.emit("exit", 0, null);
      child.emit("close", 0, null);
    });
    return child;
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe("CLI discovery trust", () => {
  it.each([
    ["drawio_check", "drawio", {}],
    ["drawio_export", "png", { format: "png" }],
    ["drawio_animate", "svg", { steps: [{ effect: "highlight", cells: ["a"], duration: 400 }], storyboard: false }],
    ["drawio_from_mermaid", "drawio", { input: undefined, mermaid: "graph TD\n  A --> B" }],
    ["drawio_layout", "drawio", { preset: "verticalFlow" }],
  ])("does not probe an unconfigured executable from %s", async (name, extension, options) => {
    const input = join(dir, "diagram.drawio");
    await writeFile(input, `<mxfile><diagram><mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="a" parent="1" vertex="1"><mxGeometry width="10" height="10" as="geometry"/></mxCell>
    </root></mxGraphModel></diagram></mxfile>`);
    const binary = join(dir, "Other Renderer");
    await writeFile(binary, "");
    const { pi, tools } = makeMockPi();
    drawme(pi as never);
    await tools.get(name)!.execute(
      "t", { input, output: join(dir, `output.${extension}`), ...options, binary }, undefined, undefined, { cwd: dir },
    );

    expect(spawnMock.mock.calls.map(([bin]) => bin)).not.toContain(binary);
    expect(spawnMock).toHaveBeenCalledWith("drawio", ["--version"], expect.anything());
    expect(tools.get(name)!.parameters.properties).not.toHaveProperty("binary");
  });

  it("probes a custom CLI selected in Pi's launch environment before default candidates", async () => {
    const binary = join(dir, "Custom Drawio");
    await writeFile(binary, "");
    vi.stubEnv("DRAWME_DRAWIO_BINARY", binary);

    await expect(resolveBinary()).resolves.toMatchObject({ available: true, binary, version: "30.2.4", supportsMermaid: true });
    expect(spawnMock).toHaveBeenCalledExactlyOnceWith(binary, ["--version"], expect.anything());
  });

  it("uses default discovery when the configured CLI is not an absolute path", async () => {
    vi.stubEnv("DRAWME_DRAWIO_BINARY", "other-drawio");

    await expect(resolveBinary()).resolves.toMatchObject({ available: true, binary: "drawio" });
    expect(spawnMock).toHaveBeenCalledExactlyOnceWith("drawio", ["--version"], expect.anything());
  });
});

describe("desktop opener trust", () => {
  it("passes one literal Windows document path to the system association helper without a command interpreter", async () => {
    vi.mocked(platform).mockReturnValue("win32");
    vi.stubEnv("SystemRoot", String.raw`C:\Windows`);
    const document = join(dir, "Team Plan (Q1), draft.DRAWIO");
    await writeFile(document, "");

    await openFile(document);

    expect(spawnMock).toHaveBeenCalledExactlyOnceWith(
      String.raw`C:\Windows\System32\rundll32.exe`, ["shell32.dll,ShellExec_RunDLL", document],
      expect.not.objectContaining({ shell: true }),
    );
  });

  it("hands off a dash-prefixed filename as one absolute operand after a zero exit", async () => {
    vi.mocked(platform).mockReturnValue("linux");
    const name = "-Team Plan.drawio.png";
    const document = join(dir, name);
    await writeFile(document, "");
    const cwd = vi.spyOn(process, "cwd").mockReturnValueOnce(dir);
    try {
      await expect(openFile(name)).resolves.toEqual({ opener: "xdg-open" });
    } finally {
      cwd.mockRestore();
    }
    expect(spawnMock).toHaveBeenCalledExactlyOnceWith("/usr/bin/xdg-open", [document], expect.not.objectContaining({ shell: true }));
  });

  it("reports a missing Linux launcher as an actionable failure", async () => {
    vi.mocked(platform).mockReturnValue("linux");
    const document = join(dir, "Team Plan.drawio.png");
    await writeFile(document, "");
    spawnMock.mockImplementationOnce(() => {
      const child = new ChildProcess();
      queueMicrotask(() => child.emit("error", Object.assign(new Error("private fixture"), { code: "ENOENT" })));
      return child;
    });
    await expect(openFile(document)).rejects.toThrow(/^xdg-open.*executable not found.*desktop file association/);
  });

  it.each([[7, null, "code 7"], [null, "SIGTERM", "SIGTERM"]])(
    "reports Linux launcher failure after spawn (status %s, signal %s)", async (code, signal, reason) => {
      vi.mocked(platform).mockReturnValue("linux");
      const document = join(dir, "Team Plan.drawio.png");
      await writeFile(document, "");
      spawnMock.mockImplementationOnce(() => {
        const child = new ChildProcess();
        queueMicrotask(() => {
          child.emit("spawn");
          child.emit("exit", code, signal);
          child.emit("close", code, signal);
        });
        return child;
      });
      await expect(openFile(document)).rejects.toThrow(new RegExp(`^xdg-open.*${reason}.*desktop file association`));
    },
  );

  it.skipIf(process.platform !== "linux")("acknowledges a foreground Linux viewer and leaves it alive past the old 15s limit", async () => {
    vi.mocked(platform).mockReturnValue("linux");
    const document = join(dir, "Team Plan.drawio.png");
    await writeFile(document, "");
    const { spawn: actualSpawn } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    let viewer: ChildProcess | undefined;
    let closed: Promise<void> | undefined;
    spawnMock.mockImplementationOnce((_bin, _args, options) => {
      const child = actualSpawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], options);
      viewer = child;
      closed = new Promise((resolve) => child.once("close", () => resolve()));
      return child;
    });

    const started = performance.now();
    try {
      await expect(openFile(document)).resolves.toEqual({ opener: "xdg-open" });
      const acknowledgedAt = performance.now() - started;
      expect(acknowledgedAt).toBeGreaterThanOrEqual(450);
      expect(acknowledgedAt).toBeLessThan(5000);
      await delay(Math.max(0, 15_250 - acknowledgedAt));
      expect(viewer?.exitCode).toBeNull();
      expect(viewer?.signalCode).toBeNull();
      expect(process.kill(viewer!.pid!, 0)).toBe(true);
    } finally {
      viewer?.kill();
      await closed;
    }
  }, 24_000);

  it("does not hand a file with an unsupported extension to the desktop", async () => {
    const document = join(dir, "notes.txt");
    await writeFile(document, "");

    await expect(openFile(document)).rejects.toThrow("supported diagram or export");
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("does not hand an application bundle or a supported-looking directory to the desktop", async () => {
    for (const name of ["Viewer.app", "Draft.drawio"]) {
      const directory = join(dir, name);
      await mkdir(directory);
      await expect(openFile(directory)).rejects.toThrow("regular file");
    }
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32")("checks the target of a document symlink before opening", async () => {
    const target = join(dir, "notes.txt");
    const alias = join(dir, "draft.drawio");
    await writeFile(target, "");
    await symlink(target, alias);

    await expect(openFile(alias)).rejects.toThrow("supported diagram or export");
    expect(spawnMock).not.toHaveBeenCalled();
  });
});
