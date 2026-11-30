import { makePortableCli, renderImage } from "./portable-cli";
import { describe, it, expect } from "vitest";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { exportDiagram } from "../src/drawio";
import { EMPTY_DIAGRAM, withTempDir } from "./fixtures";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100px" height="50px" viewBox="0 0 100 50"/>';
const fakeDrawio = (dir: string, render = renderImage(SVG)) => makePortableCli(dir, { render });

const withPreview = <T>(use: (dir: string, input: string, binary: string) => Promise<T>) =>
  withTempDir("drawme preview ", async (dir) => {
    const input = join(dir, "drawing.drawio");
    await writeFile(input, EMPTY_DIAGRAM);
    return use(dir, input, await fakeDrawio(dir));
  });

describe("exportDiagram preview cleanup", () => {
  it("keeps default previews separate from existing final exports", () => withPreview(async (dir, input, binary) => {
    const png = await exportDiagram({ input, binary });
    const pngBytes = await readFile(png.output);
    const svg = await exportDiagram({ input, format: "svg", binary });
    const svgBytes = await readFile(svg.output);

    const pngPreview = await exportDiagram({ input, mode: "preview", embed: true, binary });
    expect(pngPreview.embed).toBe(false);
    expect(pngPreview.output).not.toBe(png.output);
    const svgPreview = await exportDiagram({ input, mode: "preview", format: "svg", binary });
    expect(svgPreview.output).not.toBe(svg.output);
    const final = await exportDiagram({ input, format: "svg", output: join(dir, "another.svg"), binary });
    expect(final.removedPreviews).toEqual([svgPreview.output]);
    expect(await readFile(png.output)).toEqual(pngBytes);
    expect(await readFile(svg.output)).toEqual(svgBytes);
  }));

  it("refuses a default preview that would take another source's default final path", () => withPreview(async (dir, input, binary) => {
    const otherInput = join(dir, "drawing.preview.drawio");
    const otherSvg = SVG.replace("100px", "175px");
    await fakeDrawio(dir, `writeFileSync(output, ${JSON.stringify(otherSvg)});`);
    await writeFile(otherInput, EMPTY_DIAGRAM);
    const otherFinal = await exportDiagram({ input: otherInput, format: "svg", binary });
    const delivered = await readFile(otherFinal.output);
    await fakeDrawio(dir);

    await expect(exportDiagram({ input, mode: "preview", format: "svg", binary })).rejects.toThrow("preview destination is already in use");
    expect(await readFile(otherFinal.output)).toEqual(delivered);
    const final = await exportDiagram({ input, format: "svg", binary });
    expect(final.removedPreviews).not.toContain(otherFinal.output);
    expect(await readFile(otherFinal.output)).toEqual(delivered);
  }));

  it("does not delete another source's final at a previous preview path, including through aliases", () => withPreview(async (dir, a, binary) => {
    const b = join(dir, "b.drawio");
    const shared = join(dir, "shared.png");
    const alias = join(dir, "alias");
    await symlink(dir, alias, "junction");
    await writeFile(b, EMPTY_DIAGRAM);
    await exportDiagram({ input: a, mode: "preview", output: shared, binary });
    await exportDiagram({ input: b, output: join(alias, "shared.png"), binary });
    const finalBytes = await readFile(shared);

    const next = await exportDiagram({ input: a, mode: "preview", binary });
    expect(next.removedPreviews).toEqual([]);
    expect(await readFile(shared)).toEqual(finalBytes);
  }));

  it("keeps only the latest predictable focused-review preview", () => withPreview(async (dir, input, binary) => {
    const previews = ["canvas", "nodes", "connectors", "semantics"].map((pass) => join(dir, `example.review-${pass}.png`));
    previews.push(join(dir, "example.review.png"));
    const finalOutput = join(dir, "example.svg");

    for (let index = 0; index < previews.length; index++) {
      const result = await exportDiagram({ input, mode: "preview", output: previews[index], binary });
      expect(existsSync(previews[index])).toBe(true);
      expect(previews.slice(0, index).every((output) => !existsSync(output))).toBe(true);
      expect(result.removedPreviews).toEqual(index === 0 ? [] : [previews[index - 1]]);
      expect(result.replacedPreview).toBe(index > 0);
      expect(result.previewCleanupWarnings).toEqual([]);
    }

    // A same-path re-export removes nothing but still counts as a replacement.
    const samePath = await exportDiagram({ input, mode: "preview", output: previews.at(-1)!, binary });
    expect(samePath.removedPreviews).toEqual([]);
    expect(samePath.replacedPreview).toBe(true);

    const result = await exportDiagram({ input, format: "svg", mode: "final", output: finalOutput, binary });
    expect(existsSync(finalOutput)).toBe(true);
    expect(previews.every((output) => !existsSync(output))).toBe(true);
    expect(result.removedPreviews).toEqual([previews.at(-1)]);
    expect(result.replacedPreview).toBe(false);
    expect(result.previewCleanupWarnings).toEqual([]);
  }));

  it("serializes concurrent same-source previews and leaves only the last committed output", () => withPreview(async (dir, input) => {
    const events: string[] = [];
    const binary = await makePortableCli(dir, {
      render: renderImage(SVG),
      onChild(args, child) {
        if (args.includes("--version")) return;
        events.push("start");
        child.once("close", () => events.push("finish"));
      },
    });
    const outputs = ["canvas", "nodes", "connectors"].map((pass) => join(dir, `example.review-${pass}.png`));
    const results = await Promise.all(outputs.map((output) => exportDiagram({ input, mode: "preview", output, binary })));
    expect(events).toEqual(["start", "finish", "start", "finish", "start", "finish"]);

    // Reservations are acquired after resolving filesystem identities; call order alone is not admission order.
    const first = results.filter((result) => result.removedPreviews.length === 0);
    expect(first).toHaveLength(1);
    const second = results.find((result) => result.removedPreviews.includes(first[0].output));
    expect(second?.removedPreviews).toEqual([first[0].output]);
    const third = results.find((result) => result.removedPreviews.includes(second!.output));
    expect(third?.removedPreviews).toEqual([second!.output]);
    expect(outputs.filter(existsSync)).toEqual([third!.output]);
  }));

  it("preserves the final output when it resolves to the latest preview path", () => withPreview(async (dir, input, binary) => {
    const sharedOutput = join(dir, "example.review.png");
    await exportDiagram({ input, mode: "preview", output: sharedOutput, binary });
    const result = await exportDiagram({ input, mode: "final", output: sharedOutput, embed: false, binary });

    expect(existsSync(sharedOutput)).toBe(true);
    expect(result.output).toBe(sharedOutput);
    expect(result.removedPreviews).toEqual([]);
    expect(result.previewCleanupWarnings).toEqual([]);
  }));

  it.each(["preview", "final"] as const)("reports a cleanup failure without invalidating the successful %s", (mode) => withPreview(async (dir, input, binary) => {
    const previous = join(dir, "example.review-canvas.png");
    const output = join(dir, mode === "preview" ? "example.review-nodes.png" : "example.svg");
    await exportDiagram({ input, mode: "preview", output: previous, binary });
    await rm(previous);
    await mkdir(previous);

    const result = await exportDiagram({ input, mode, format: mode === "preview" ? "png" : "svg", output, binary });
    expect(existsSync(output)).toBe(true);
    expect(result.output).toBe(output);
    expect(result.removedPreviews).toEqual([]);
    expect(result.previewCleanupWarnings).toHaveLength(1);
    expect(result.previewCleanupWarnings[0]).toContain(previous);
  }));

  it("keeps a preview path that the user edited in place", () => withPreview(async (_dir, input, binary) => {
    const preview = await exportDiagram({ input, mode: "preview", binary });
    await writeFile(preview.output, "user edit");

    const final = await exportDiagram({ input, format: "svg", binary });
    expect(final.removedPreviews).toEqual([]);
    expect(await readFile(preview.output, "utf8")).toBe("user edit");
  }));

  it("does not reclaim a user replacement after a prior cleanup warning", () => withPreview(async (dir, input, binary) => {
    const first = join(dir, "first.png");
    const second = join(dir, "second.png");
    const latest = join(dir, "latest.png");
    await exportDiagram({ input, mode: "preview", output: first, binary });
    await rm(first);
    await mkdir(first);
    await exportDiagram({ input, mode: "preview", output: second, binary });
    await rm(first, { recursive: true });
    await writeFile(first, "retained preview");
    const result = await exportDiagram({ input, mode: "preview", output: latest, binary });
    expect(result.removedPreviews).toEqual([second]);
    expect(result.previewCleanupWarnings).toEqual([]);
    expect(await readFile(first, "utf8")).toBe("retained preview");
    expect(existsSync(second)).toBe(false);
    expect(existsSync(latest)).toBe(true);
  }));

  it("keeps the previous preview when its replacement export fails", () => withPreview(async (dir, input, binary) => {
    const previous = join(dir, "example.review-canvas.png");
    const failed = join(dir, "example.review-fails.png");
    await exportDiagram({ input, mode: "preview", output: previous, binary });
    await fakeDrawio(dir, 'writeFileSync(output, "partial"); process.exit(1);');
    await expect(exportDiagram({ input, mode: "preview", output: failed, binary })).rejects.toThrow("draw.io export failed");
    expect(existsSync(previous)).toBe(true);
    expect(existsSync(failed)).toBe(false);
  }));
});
