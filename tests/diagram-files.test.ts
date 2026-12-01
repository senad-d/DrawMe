import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { appendFile, link, mkdir, mkdtemp, open, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiagramLimitError, readDiagramXml, sessionPath, siblingPath, withDiagramFiles } from "../src/diagram-files";
import { fitCanvasFile } from "../src/fitcanvas";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open), writeFile: vi.fn(fs.writeFile) };
});

const realOpen = vi.mocked(open).getMockImplementation()!;
const realWrite = vi.mocked(writeFile).getMockImplementation()!;
let dir: string;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "drawme-files-")));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

function gate() {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => { release = resolve; });
  return { reached, release };
}

function contender(paths: string[], action: () => Promise<void>) {
  const controller = new AbortController();
  const { signal } = controller;
  const enteredQueue = gate();
  const addEventListener = signal.addEventListener.bind(signal);
  vi.spyOn(signal, "addEventListener").mockImplementation((...args) => {
    addEventListener(...args);
    if (args[0] === "abort") enteredQueue.release();
  });
  const done = withDiagramFiles(paths, signal, action);
  // No sleeps: the abort listener is installed only while queued.
  const queued = Promise.race([enteredQueue.reached.then(() => true), done.then(() => false)]);
  return { controller, done, queued };
}

describe("diagram path operands", () => {
  it("anchors an option-looking filename with spaces and leaves absolute operands unchanged", () => {
    const operand = `..${sep}-Plan A.drawio`;
    const anchored = sessionPath(dir, operand);
    expect(anchored).toBe(`${dir}${sep}${operand}`);
    expect(sessionPath(join(dir, "elsewhere"), anchored)).toBe(anchored);
    expect(siblingPath(anchored, "Plan A.svg")).toBe(`${dir}${sep}..${sep}Plan A.svg`);
    expect(siblingPath("Plan A.drawio", "Plan A.svg")).toBe("Plan A.svg");
  });

  it.skipIf(process.platform === "win32")("uses the physical parent after symlink/.. for both input and sibling", async () => {
    const session = join(dir, "session");
    const physical = join(dir, "physical");
    const inner = join(physical, "inner");
    await mkdir(session);
    await mkdir(inner, { recursive: true });
    await symlink(inner, join(session, "linked"), "dir");
    await writeFile(join(session, "in.drawio"), "decoy input");
    await writeFile(join(session, "out.drawio"), "decoy output");
    await writeFile(join(physical, "in.drawio"), "session input");

    const input = sessionPath(session, `linked${sep}..${sep}in.drawio`);
    expect(await readDiagramXml(input)).toBe("session input");
    await writeFile(siblingPath(input, "out.drawio"), "session output");
    expect(await readFile(join(physical, "out.drawio"), "utf8")).toBe("session output");
    expect(await readFile(join(session, "out.drawio"), "utf8")).toBe("decoy output");
  });
});

describe("bounded diagram reads", () => {
  it("accepts exact-limit UTF-8 bytes and rejects oversized stats before opening", async () => {
    const input = join(dir, "input.drawio");
    const xml = "<x>é</x>";
    const cap = Buffer.byteLength(xml);
    await writeFile(input, xml);
    await expect(readDiagramXml(input, cap)).resolves.toBe(xml);

    vi.mocked(open).mockClear();
    await expect(readDiagramXml(input, cap - 1)).rejects.toMatchObject({ reason: "bytes" });
    expect(open).not.toHaveBeenCalled();
  });

  it("reads at most the cap plus a detection byte even when the file grows after fstat", async () => {
    const input = join(dir, "growing.drawio");
    const cap = 4;
    await writeFile(input, "<x/>");
    let readCalls: unknown[][] = [];
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const handle = await realOpen(...args);
      const beforeGrowth = await handle.stat();
      vi.spyOn(handle, "stat").mockImplementationOnce(async () => {
        await appendFile(input, "extra content");
        return beforeGrowth;
      });
      readCalls = vi.spyOn(handle, "read").mock.calls;
      return handle;
    });

    await expect(readDiagramXml(input, cap)).rejects.toBeInstanceOf(DiagramLimitError);
    expect(readCalls.map((call) => call[2])).toEqual([cap + 1]);
  });

  it("rejects a nonregular path before open, not as a byte limit", async () => {
    vi.mocked(open).mockClear();
    await expect(readDiagramXml(dir)).rejects.toThrow("not a regular file");
    expect(open).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32")("opens nonblocking and rejects a FIFO swapped in before open", async () => {
    const input = join(dir, "fifo.drawio");
    await writeFile(input, "<x/>");
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      expect(Number(args[1]) & constants.O_NONBLOCK).not.toBe(0);
      await rm(input);
      execFileSync("mkfifo", [input]);
      return realOpen(...args);
    });

    await expect(readDiagramXml(input)).rejects.toThrow("not a regular file");
  });
});

describe("diagram transactions", () => {
  it("serializes hard-link aliases, promptly cancels only the waiter, and releases on failure", async () => {
    const input = join(dir, "in.drawio");
    const alias = join(dir, "alias.drawio");
    const spare = join(dir, "spare.drawio");
    await writeFile(input, "<x/>");
    await link(input, alias);
    const acquired = gate();
    const release = gate();
    let ownerFinished = false;
    const owner = withDiagramFiles([input], undefined, async () => {
      acquired.release();
      await release.reached;
      ownerFinished = true;
      throw new Error("owner failed");
    });
    const tasks: Promise<unknown>[] = [owner];
    try {
      await acquired.reached;
      const canceledAction = vi.fn(async () => {});
      const canceled = contender([spare, alias], canceledAction);
      tasks.push(canceled.done);
      expect(await canceled.queued).toBe(true);
      const successor = contender([alias], async () => { expect(ownerFinished).toBe(true); });
      tasks.push(successor.done);
      expect(await successor.queued).toBe(true);

      canceled.controller.abort();
      await expect(canceled.done).rejects.toMatchObject({ name: "AbortError" });
      await withDiagramFiles([spare], undefined, async () => { expect(ownerFinished).toBe(false); });
      expect(canceledAction).not.toHaveBeenCalled();

      release.release();
      await expect(owner).rejects.toThrow("owner failed");
      await successor.done;
    } finally {
      release.release();
      await Promise.allSettled(tasks);
    }
  });

  it.skipIf(process.platform === "win32")("keeps the resolved entry reserved as a dangling link's target is created", async () => {
    const physical = join(dir, "physical");
    const inner = join(physical, "inner");
    const shortcut = join(dir, "shortcut");
    await mkdir(inner, { recursive: true });
    await symlink(inner, shortcut, "dir");
    await symlink("target.drawio", join(physical, "alias.drawio"));
    const alias = `${shortcut}${sep}..${sep}alias.drawio`;
    const target = join(physical, "target.drawio");
    const acquired = gate();
    const release = gate();
    const owner = withDiagramFiles([alias], undefined, async () => {
      await writeFile(alias, "owner content");
      acquired.release();
      await release.reached;
    });
    try {
      await acquired.reached;
      const next = contender([target], async () => {});
      expect(await next.queued).toBe(true);
      release.release();
      await next.done;
      expect(await readFile(target, "utf8")).toBe("owner content");
    } finally {
      release.release();
      await owner;
    }
  });

  it("rechecks a queued inode after replacement instead of racing its new hard link", async () => {
    const input = join(dir, "in.drawio");
    const replacement = join(dir, "replacement.drawio");
    const alias = join(dir, "new-alias.drawio");
    await writeFile(input, "original");
    await writeFile(replacement, "replacement");
    await link(replacement, alias);
    const acquired = gate();
    const replace = gate();
    const owner = withDiagramFiles([input], undefined, async () => {
      acquired.release();
      await replace.reached;
      await rename(replacement, input);
    });
    const releaseAlias = gate();
    const aliasHeld = gate();
    let aliasFinished = false;
    const tasks: Promise<unknown>[] = [owner];
    try {
      await acquired.reached;
      const next = contender([input], async () => { expect(aliasFinished).toBe(true); });
      tasks.push(next.done);
      expect(await next.queued).toBe(true);
      tasks.push(withDiagramFiles([alias], undefined, async () => {
        aliasHeld.release();
        await releaseAlias.reached;
        aliasFinished = true;
      }));
      await aliasHeld.reached;
      // Once the first owner renames, the queued call must wait on the new inode.
      const requeued = gate();
      const setup = vi.mocked(next.controller.signal.addEventListener).getMockImplementation()!;
      vi.mocked(next.controller.signal.addEventListener).mockImplementation((...args) => {
        setup(...args);
        requeued.release();
      });
      replace.release();
      await owner;
      expect(await Promise.race([requeued.reached.then(() => true), next.done.then(() => false)])).toBe(true);
      releaseAlias.release();
      await next.done;
    } finally {
      replace.release();
      releaseAlias.release();
      await Promise.allSettled(tasks);
    }
  });

  it("reserves fit input before reading and the effective output until its write completes", async () => {
    const input = join(dir, "fit.drawio");
    const output = join(dir, "fitted.drawio");
    const xml = '<?xml version="1.0"?>\n<mxGraphModel page="0"><root/></mxGraphModel>\n';
    await writeFile(input, xml);
    const reading = gate();
    const allowRead = gate();
    const writing = gate();
    const allowWrite = gate();
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      reading.release();
      await allowRead.reached;
      return realOpen(...args);
    });
    vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
      writing.release();
      await allowWrite.reached;
      return realWrite(...args);
    });
    const fit = fitCanvasFile({ input, output });
    const tasks: Promise<unknown>[] = [fit];
    try {
      await reading.reached;
      const reader = contender([input], async () => {});
      tasks.push(reader.done);
      expect(await reader.queued).toBe(true);
      allowRead.release();
      await writing.reached;
      const writer = contender([output], async () => { expect(await readFile(output, "utf8")).toBe(xml); });
      tasks.push(writer.done);
      expect(await writer.queued).toBe(true);
      allowWrite.release();
      await expect(fit).resolves.toMatchObject({ output, changed: false, pages: [{ status: "skipped" }] });
      await writer.done;
    } finally {
      allowRead.release();
      allowWrite.release();
      await Promise.allSettled(tasks);
    }
  });
});
