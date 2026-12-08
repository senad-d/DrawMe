import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { copyFile, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resizeImage } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { elements } from "./motion-artifacts";
import { boardTiles, cellByLabel, geometry, point } from "./registered-board";
import {
  active, assertFailure, assertImage, assertTextOnly, blue, boardInputs, digest, journeyPage, makeRendererFail, motion, oversized,
  pauseRenderer, preview, privateMarker, red, register, remember, renameMock, renderCount, session, text, useRaster,
  type Result,
} from "./registered-fixture";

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
    const barrier = pauseRenderer();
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
    makeRendererFail();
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

describe("registered storyboard geometry", () => {
  it("does not present a bounding-box corner as the source port of an elliptical perimeter", async () => {
    const pi = await register(), input = "ellipse.drawio";
    const source = journeyPage().replace('value="Browser" style="', 'value="Browser" style="ellipse;')
      .replace("exitX=1;exitY=0.5;", "exitX=1;exitY=0;");
    await writeFile(join(session, input), source);
    const result = await pi.call("drawio_animate", { input, loop: false, steps: [{ effect: "drawIn", cells: ["hop1"], duration: 800, ease: "linear" }] });
    expect(text(result)).toMatch(/^Animated /);
    const tile = boardTiles(boardInputs[0]).find(({ ms }) => ms === 400);
    if (!tile) throw new Error("Missing the 400ms draw tile");
    const start = tile.cells.flatMap((cell) => elements(cell, "mxPoint")).find((p) => p.getAttribute("as") === "sourcePoint");
    if (/playback-only/i.test(tile.caption)) {
      expect(start, "an unresolved route must not contain a synthetic shaft").toBeUndefined();
      return;
    }
    expect(start, "a supported route must contain the partial shaft").toBeDefined();
    const ellipse = point(geometry(cellByLabel(tile.cells, "Browser")));
    const pin = point(start!);
    // The corner constraint projects radially to the perimeter of a 60×40 ellipse.
    expect(pin.x - ellipse.x).toBeCloseTo(30 + 30 / Math.SQRT2, 1);
    expect(pin.y - ellipse.y).toBeCloseTo(20 - 20 / Math.SQRT2, 1);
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
    useRaster(blue);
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
    useRaster(blue);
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
      useRaster(blue);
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
    useRaster(blue);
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
    useRaster(red);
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
      const expectedRaster = tooLarge ? oversized : red;
      useRaster(expectedRaster);
      const r = await pi.call("drawio_animate", { input, steps: motion }, model);
      expect(text(r)).toMatch(/^Animated /);
      expect(r.details).toMatchObject({ storyboard: board, saved: true, imageAttached: !tooLarge });
      expect((await stat(board)).isFile()).toBe(true);
      const bytes = await readFile(board);
      expect(bytes).toEqual(expectedRaster);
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
