import { makePortableCli, renderImage } from "./portable-cli";
import { describe, it, expect } from "vitest";
import { access, chmod, link, mkdir, readFile, readdir, readlink, stat, symlink, writeFile } from "node:fs/promises";
import { constants, existsSync } from "node:fs";
import { join, sep } from "node:path";
import { MAX_FINAL_RASTER_PIXELS, cappedScale, planExport, deriveOutput, exportDiagram, run, xvfbScreen } from "../src/drawio";
import { EMPTY_DIAGRAM, fileSymlinksSupported, TINY_PNG, withTempDir } from "./fixtures";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100px" height="50px" viewBox="0 0 100 50"/>';
const withExportDir = <T>(use: (dir: string) => Promise<T>) => withTempDir("drawme export ", use);
const canLinkFiles = await fileSymlinksSupported();
const fakeDrawio = (dir: string, render = renderImage(SVG)) => makePortableCli(dir, { render });

const flag = (args: string[], name: string) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;

async function killRemainingWorker(pidFile: string): Promise<void> {
  if (!existsSync(pidFile)) return;
  const pid = Number(await readFile(pidFile, "utf8"));
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

describe("deriveOutput", () => {
  it("uses the .drawio.png double extension when embedding a PNG", () => {
    expect(deriveOutput("diagram.drawio", "png", true)).toBe("diagram.drawio.png");
  });
  it("uses a single extension when not embedding", () => {
    expect(deriveOutput("diagram.drawio", "png", false)).toBe("diagram.png");
    expect(deriveOutput(join("dir", "diagram.drawio"), "svg", true)).toBe(join("dir", "diagram.svg"));
    expect(deriveOutput("diagram", "pdf", true)).toBe("diagram.pdf");
  });
});

describe("xvfbScreen", () => {
  it("fits the requested raster with a margin, floored at 1280x1024 and capped at 8192", () => {
    expect(xvfbScreen(["--width", "3360"])).toBe("3616x3616x24");
    expect(xvfbScreen(["--width", "2000"])).toBe("2256x2256x24");
    expect(xvfbScreen(["-x", "-f", "svg", "-b", "0"])).toBe("1280x1024x24");
    expect(xvfbScreen(["--height", "900"])).toBe("1280x1156x24");
    expect(xvfbScreen(["--width", "20000"])).toBe("8192x8192x24");
  });
});

describe.skipIf(process.platform === "win32")("run", () => {
  it("kills the whole process group when the PID file is under a temp root with spaces", () =>
    withTempDir("drawme timeout ", async (dir) => {
      const pidFile = join(dir, "child pid");
      // Pass the path as one argv item, not as shell source. Reap the worker on TERM.
      const script = `trap 'wait "$worker"; exit' TERM
sleep 30 &
worker=$!
printf '%s\\n' "$worker" > "$1"
wait "$worker"`;
      let reaped = false;
      try {
        expect(dir).toContain("drawme timeout ");
        await expect(run("sh", ["-c", script, "fixture", pidFile], 300)).rejects.toThrow("timed out");
        const pid = Number(await readFile(pidFile, "utf8"));
        expect(pid).toBeGreaterThan(0);
        expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
        reaped = true;
      } finally {
        if (!reaped) await killRemainingWorker(pidFile);
      }
    }));
});

describe("planExport", () => {
  it("final PNG: embeds, scales x2, .drawio.png output", () => {
    const p = planExport({ input: "a.drawio" }, "darwin");
    expect(p.embed).toBe(true);
    expect(p.output).toBe("a.drawio.png");
    expect(p.args).toEqual(["-x", "-f", "png", "-e", "-s", "2", "-b", "40", "-o", "a.drawio.png"]);
    expect(p.linuxExtra).toEqual([]);
  });

  it("preview PNG: no -e even when requested, raster size capped, separate preview suffix", () => {
    const p = planExport({ input: "a.drawio", mode: "preview", embed: true }, "darwin");
    expect(p.embed).toBe(false);
    expect(p.output).toBe("a.preview.png");
    expect(Number(flag(p.args, "--width") ?? flag(p.args, "--height"))).toBeLessThanOrEqual(2000);
    expect(p.args).not.toContain("-e");
    expect(p.args).not.toContain("-s");
  });

  it("final SVG: embeds, no raster sizing flags", () => {
    const p = planExport({ input: "a.drawio", format: "svg" }, "darwin");
    expect(p.embed).toBe(true);
    expect(p.output).toBe("a.svg");
    expect(p.args).toContain("-e");
    expect(p.args).not.toContain("-s");
    expect(p.args).not.toContain("--width");
  });

  it("animated mode defaults to final SVG and rejects static formats or preview mode", () => {
    const animated = planExport({ input: "a.drawio", animated: true }, "darwin");
    expect(animated).toMatchObject({ format: "svg", mode: "final", animated: true });
    expect(animated.args).toContain("-e");
    expect(() => planExport({ input: "a.drawio", format: "png", animated: true }, "darwin")).toThrow("animated export requires format='svg'");
    expect(() => planExport({ input: "a.drawio", mode: "preview", animated: true }, "darwin")).toThrow("animated export requires mode='final'");
  });

  it("JPG defaults to unembedded and does not pass -e", () => {
    const p = planExport({ input: "a.drawio", format: "jpg" }, "darwin");
    expect(p.embed).toBe(false);
    expect(p.args).not.toContain("-e");
  });

  it("an explicit width overrides scale and they are never combined", () => {
    const p = planExport({ input: "a.drawio", width: 1200 }, "darwin");
    expect(flag(p.args, "--width")).toBe("1200");
    expect(p.args).not.toContain("-s");
  });

  it("sizes scaled raster exports by width so the margin is even, and pads SVG itself", () => {
    const png = planExport({ input: "a.drawio" }, "darwin", false, 1000, 500);
    expect(png.args).toEqual(["-x", "-f", "png", "-e", "--width", "2160", "-b", "80", "-o", "a.drawio.png"]);
    const jpg = planExport({ input: "a.drawio", format: "jpg", scale: 3, border: 10 }, "darwin", false, 500, 300);
    expect(jpg.args).toEqual(["-x", "-f", "jpg", "--width", "1560", "-b", "30", "-o", "a.jpg"]);
    const svg = planExport({ input: "a.drawio", format: "svg" }, "darwin", false, 1000, 500);
    expect(flag(svg.args, "-b")).toBe("0");
    expect(svg.svgMargin).toBe(40);
    const preview = planExport({ input: "a.drawio", mode: "preview" }, "darwin", false, 1000, 500);
    expect(Number(flag(preview.args, "--width") ?? flag(preview.args, "--height"))).toBeLessThanOrEqual(2000);
    expect(preview.args).not.toContain("-e");
  });

  it("caps the final raster at about MAX_FINAL_RASTER_PIXELS by lowering scale", () => {
    const scale = cappedScale(2, 40, 3000, 2000);
    expect(scale).toBeLessThan(2);
    expect(scale * 3080 * (scale * 2080)).toBeLessThanOrEqual(MAX_FINAL_RASTER_PIXELS);
    expect(scale * 3080 * (scale * 2080)).toBeGreaterThan(MAX_FINAL_RASTER_PIXELS * 0.97);
    const big = planExport({ input: "a.drawio" }, "darwin", false, 3000, 2000);
    expect(Number(flag(big.args, "--width"))).toBeCloseTo(Math.round(3080 * scale), -1);

    const one = planExport({ input: "a.drawio", scale: 1 }, "darwin", false, 4000, 3000);
    expect(one.args).toContain("--width");
    expect(one.args).not.toContain("-s");
    expect(cappedScale(2, 40, 1000, 800)).toBe(2);
    expect(cappedScale(2, 40, 3000)).toBe(2);
  });

  it("does not pass through an explicit width that would exceed the raster budget", () => {
    let plan;
    try {
      plan = planExport({ input: "a.drawio", width: 5000 }, "darwin", false, 3000, 2000);
    } catch (error) {
      expect((error as Error).message).toMatch(/pixels|dimensions|budget/i);
      return;
    }
    const border = Number(flag(plan.args, "-b") ?? 0);
    const width = Number(flag(plan.args, "--width"));
    const height = Math.round((width - 2 * border) * 2 / 3) + 2 * border;
    expect(width * height).toBeLessThanOrEqual(MAX_FINAL_RASTER_PIXELS);
  });

  it("supports explicit height, scale, border, and embed options", () => {
    const sized = planExport({ input: "a.drawio", height: 900, border: 0, embed: false }, "darwin");
    expect(flag(sized.args, "--height")).toBe("900");
    expect(flag(sized.args, "-b")).toBe("0");
    expect(sized.args).not.toContain("-e");
    expect(flag(planExport({ input: "a.drawio", scale: 3 }, "darwin").args, "-s")).toBe("3");
  });

  it("transparent adds -t for PNG only", () => {
    expect(planExport({ input: "a.drawio", transparent: true }, "darwin").args).toContain("-t");
    expect(planExport({ input: "a.drawio", format: "svg", transparent: true }, "darwin").args).not.toContain("-t");
  });

  it("page index is passed through (1-based)", () => {
    expect(flag(planExport({ input: "a.drawio", pageIndex: 2 }, "darwin").args, "--page-index")).toBe("2");
  });

  it("never plans a sandbox-disabling flag on Linux, including for root", () => {
    const normal = planExport({ input: "a.drawio" }, "linux", false);
    expect([...normal.args, ...normal.linuxExtra]).not.toContain("--no-sandbox");
    let root;
    try {
      root = planExport({ input: "a.drawio" }, "linux", true);
    } catch (error) {
      expect((error as Error).message).toMatch(/root|sandbox/i);
      return;
    }
    expect([...root.args, ...root.linuxExtra]).not.toContain("--no-sandbox");
  });
});

describe("exportDiagram source protection", () => {
  it.for(["same path", "file symlink", "directory symlink", "hard link"])(
    "rejects an output alias (%s) before starting the CLI",
    async (alias, { skip }) => {
      if (alias === "file symlink" && !canLinkFiles) skip("file symlinks are unavailable on this host");
      await withExportDir(async (dir) => {
        // Extensionless so this case exercises alias protection rather than suffix/format validation.
        const input = join(dir, "source");
        const marker = join(dir, "started");
        const binary = await makePortableCli(dir, { probeMarker: marker, renderMarker: marker });
        await writeFile(input, EMPTY_DIAGRAM);
        let output = input;
        if (alias === "file symlink") {
          output = join(dir, "symlink.png");
          await symlink(input, output, "file");
        } else if (alias === "directory symlink") {
          const directoryAlias = join(dir, "alias");
          await symlink(dir, directoryAlias, "junction");
          output = join(directoryAlias, "source");
        } else if (alias === "hard link") {
          output = join(dir, "hardlink.png");
          await link(input, output);
        }
        await expect(exportDiagram({ input, output, mode: "preview", binary })).rejects.toThrow("output aliases the input");
        expect(existsSync(marker)).toBe(false);
        expect(await readFile(input, "utf8")).toBe(EMPTY_DIAGRAM);
        expect(await readFile(output, "utf8")).toBe(EMPTY_DIAGRAM);
      });
    },
  );
});

describe("exportDiagram publication", () => {
  it.skipIf(!canLinkFiles).each([
    { name: "explicit final", mode: "final", derived: false, existing: true },
    { name: "derived final", mode: "final", derived: true, existing: true },
    { name: "explicit final with a missing target", mode: "final", derived: false, existing: false },
    { name: "explicit preview", mode: "preview", derived: false, existing: true },
  ] as const)("publishes through the $name symlink without replacing it", ({ mode, derived, existing }) => withExportDir(async (dir) => {
    const input = join(dir, "source.drawio");
    const output = join(dir, derived ? "source.svg" : "linked.svg");
    const linkTarget = join("artifacts", "final.svg");
    const target = join(dir, linkTarget);
    const binary = await fakeDrawio(dir);
    await mkdir(join(dir, "artifacts"));
    await writeFile(input, EMPTY_DIAGRAM);
    if (existing) await writeFile(target, SVG);
    await symlink(linkTarget, output, "file");
    const originalLink = await readlink(output);

    const result = await exportDiagram({ input, output: derived ? undefined : output, mode, format: "svg", binary });
    expect(result.output).toBe(output);
    expect(await readlink(output)).toBe(originalLink);
    const published = await readFile(target, "utf8");
    expect(published).toContain("data-drawme-margin");
    if (mode === "preview") {
      const final = await exportDiagram({ input, format: "svg", binary });
      expect(final.removedPreviews).toEqual([]);
      expect(await readlink(output)).toBe(originalLink);
      expect(await readFile(target, "utf8")).toBe(published);
    }
  }));

  it("rejects an output ending in a directory separator without creating the stripped path", () => withExportDir(async (dir) => {
    const input = join(dir, "source.drawio");
    const output = join(dir, "missing.svg");
    const binary = await fakeDrawio(dir);
    await writeFile(input, EMPTY_DIAGRAM);
    await expect(exportDiagram({ input, output: `${output}${sep}`, format: "svg", binary })).rejects.toThrow("must name a file");
    expect(existsSync(output)).toBe(false);
  }));

  it.skipIf(!canLinkFiles).each([
    { change: "the output link is retargeted", error: "export destination changed" },
    { change: "the target becomes a hard link to the source", error: "output aliases the input" },
  ])("does not publish when $change during rendering", ({ change, error }) => withExportDir(async (dir) => {
    const input = join(dir, "source.drawio");
    const output = join(dir, "linked.svg");
    const target = join(dir, "final.svg");
    const other = join(dir, "other.svg");
    const retarget = change === "the output link is retargeted";
    const update = retarget
      ? `unlinkSync(${JSON.stringify(output)}); symlinkSync("other.svg", ${JSON.stringify(output)}, "file");`
      : `unlinkSync(${JSON.stringify(target)}); linkSync(${JSON.stringify(input)}, ${JSON.stringify(target)});`;
    const binary = await fakeDrawio(dir, `${renderImage(SVG)}\n${update}`);
    await writeFile(input, EMPTY_DIAGRAM);
    await writeFile(target, SVG);
    await writeFile(other, SVG);
    await symlink("final.svg", output, "file");

    await expect(exportDiagram({ input, output, format: "svg", binary })).rejects.toThrow(error);
    expect(await readlink(output)).toBe(retarget ? "other.svg" : "final.svg");
    expect(await readFile(input, "utf8")).toBe(EMPTY_DIAGRAM);
    expect(await readFile(target, "utf8")).toBe(retarget ? SVG : EMPTY_DIAGRAM);
    expect(await readFile(other, "utf8")).toBe(SVG);
  }));

  it.skipIf(process.platform === "win32")("preserves the private mode of a refreshed export", () => withExportDir(async (dir) => {
    const input = join(dir, "source.drawio");
    const output = join(dir, "private.svg");
    const binary = await fakeDrawio(dir, `${renderImage(SVG)}\nchmodSync(output, 0o664);`);
    await writeFile(input, EMPTY_DIAGRAM);
    await writeFile(output, SVG);
    await chmod(output, 0o600);
    await exportDiagram({ input, output, format: "svg", binary });
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    expect(await readFile(output, "utf8")).toContain("data-drawme-margin");
  }));

  // Root can write a mode-0444 file; Windows does not use POSIX access modes.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("does not replace an unwritable export", () => withExportDir(async (dir) => {
    const input = join(dir, "source.drawio");
    const output = join(dir, "unwritable.svg");
    const binary = await fakeDrawio(dir);
    await writeFile(input, EMPTY_DIAGRAM);
    await writeFile(output, SVG);
    await chmod(output, 0o444);
    await expect(access(output, constants.W_OK)).rejects.toMatchObject({ code: "EACCES" });
    await expect(exportDiagram({ input, output, format: "svg", binary })).rejects.toMatchObject({ code: "EACCES" });
    expect(await readFile(output, "utf8")).toBe(SVG);
    expect((await stat(output)).mode & 0o777).toBe(0o444);
  }));

  it.each([
    { name: "no new output", format: "png", render: "", error: "output was not created" },
    { name: "a directory instead of a file", format: "pdf", render: "mkdirSync(output);", error: "not a regular file" },
    { name: "a partial PDF", format: "pdf", render: 'writeFileSync(output, "%PDF-1.7");', error: "not a complete PDF" },
    { name: "a partial JPG", format: "jpg", render: 'writeFileSync(output, Buffer.from([255, 216, 1, 2, 3]));', error: "not a complete JPG" },
    { name: "an empty PNG", format: "png", render: 'writeFileSync(output, "");', error: "not a complete PNG" },
    { name: "an incomplete PNG body", format: "png", render: `writeFileSync(output, Buffer.from("${TINY_PNG}", "base64").subarray(0, 49));`, error: "not a complete PNG" },
    { name: "non-SVG text at zero margin", format: "svg", render: 'writeFileSync(output, "<mxfile/>");', error: "SVG post-processing failed" },
    { name: "partial output followed by CLI failure", format: "png", render: 'writeFileSync(output, "partial"); process.exit(1);', error: "draw.io export failed" },
  ] as const)("keeps the old output when the renderer produces $name", ({ format, render, error }) => withExportDir(async (dir) => {
    const input = join(dir, "source.drawio");
    const output = join(dir, `existing.${format}`);
    const good = format === "png" ? Buffer.from(TINY_PNG, "base64") : Buffer.from(SVG);
    const binary = await fakeDrawio(dir, render);
    await writeFile(input, EMPTY_DIAGRAM);
    await writeFile(output, good);
    const entries = await readdir(dir);
    await expect(exportDiagram({ input, output, format, border: 0, binary })).rejects.toThrow(error);
    expect(await readFile(output)).toEqual(good);
    expect(await readdir(dir)).toEqual(entries);
  }));
});

describe("exportDiagram animated SVG", () => {
  it("compiles and verifies a portable sequence after CLI export", () => withExportDir(async (dir) => {
    const input = join(dir, "sequence.drawio");
    const output = join(dir, "sequence.svg");
    const animation = JSON.stringify({
      animation: { loop: false, steps: [{ opacity: { cells: ["a"], value: 0 } }, { fadeIn: { cells: ["a"], delay: 500 } }] },
    }).replaceAll('"', "&quot;");
    await writeFile(input, `<mxfile><diagram name="Animated"><mxGraphModel><root>
      <UserObject label="" id="0" animation="${animation}"><mxCell/></UserObject>
      <mxCell id="1" parent="0"/>
      <mxCell id="a" vertex="1" parent="1"><mxGeometry x="0" y="0" width="80" height="40" as="geometry"/></mxCell>
    </root></mxGraphModel></diagram></mxfile>`);
    const binary = await fakeDrawio(dir, renderImage('<svg xmlns="http://www.w3.org/2000/svg" width="80px" height="40px" viewBox="0 0 80 40"><defs/><g data-cell-id="a"><rect width="80" height="40"/></g></svg>'));
    const result = await exportDiagram({ input, output, animated: true, binary });
    expect(result).toMatchObject({ format: "svg", animated: true });
    expect(result.animation).toMatchObject({ sequenceCompiled: true, verified: true, sequenceDurationMs: 500 });
    expect(await readFile(output, "utf8")).toContain("data-drawme-animation");
  }));

  it("does not publish a misleading static result when animation verification fails", () => withExportDir(async (dir) => {
    const input = join(dir, "static.drawio");
    const output = join(dir, "static.svg");
    const binary = await fakeDrawio(dir);
    await writeFile(input, EMPTY_DIAGRAM);
    await expect(exportDiagram({ input, output, animated: true, binary })).rejects.toThrow("animated SVG verification failed");
    expect(existsSync(output)).toBe(false);

    const preview = await exportDiagram({ input, mode: "preview", binary });
    const oldPreview = await readFile(preview.output);
    await writeFile(output, SVG);
    await expect(exportDiagram({ input, output, animated: true, binary })).rejects.toThrow("animated SVG verification failed");
    expect(await readFile(output, "utf8")).toBe(SVG);
    expect(await readFile(preview.output)).toEqual(oldPreview);
  }));
});
