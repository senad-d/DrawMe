import { isolateRendererDiscovery, makePortableCli } from "./portable-cli";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, describe, it, expect, vi } from "vitest";
import { mermaidArgs, layoutArgs, applyLayout, convertMermaid, LAYOUT_PRESETS, resolveBinary } from "../src/drawio";
import { SAMPLE_DIAGRAM, withTempDir } from "./fixtures";

const sourceSelectionError = /^(?=[^\n]*\binput\b)(?=[^\n]*\bmermaid\b)(?=[^\n]*(?:one of|either|exactly one|only one|both)).+$/i;
const writeConvertedDiagram = `writeFileSync(output, ${JSON.stringify(SAMPLE_DIAGRAM)});`;
const fromFile = "flowchart LR\nAlpha --> Beta";
const fromInline = "flowchart TD\nInline --> Different";

const withIsolatedCli = <T>(use: (dir: string) => Promise<T>) => withTempDir("drawme mermaid ", async (dir) => {
  vi.stubEnv("PATH", dir);
  vi.stubEnv("DRAWME_DRAWIO_BINARY", undefined);
  isolateRendererDiscovery(dir);
  return use(dir);
});

afterEach(() => vi.unstubAllEnvs());

describe("mermaid / layout arg builders", () => {
  it("mermaidArgs converts to xml format", () => {
    const input = resolve("-source flow.mmd");
    const output = resolve("-converted flow.drawio");
    expect(mermaidArgs(input, output)).toEqual(["-x", "-f", "xml", "-o", output, input]);
  });

  it("layoutArgs passes the preset through --layout", () => {
    const input = resolve("-source diagram.drawio");
    const output = resolve("-laid out diagram.drawio");
    expect(layoutArgs(input, "verticalTree", output)).toEqual([
      "-x",
      "-f",
      "xml",
      "--layout",
      "verticalTree",
      "-o",
      output,
      input,
    ]);
  });

  it("exposes exactly the safe ELK presets", () => {
    expect([...LAYOUT_PRESETS]).toEqual([
      "verticalFlow",
      "horizontalFlow",
      "verticalTree",
      "horizontalTree",
      "radialTree",
      "organic",
    ]);
  });
});

describe("guards (no draw.io CLI needed)", () => {
  it("applyLayout rejects an unknown preset before doing any work", async () => {
    await expect(applyLayout({ input: "whatever.drawio", preset: "bogus" as any })).rejects.toThrow(/unknown layout preset/);
  });
});

describe("Mermaid input and renderer guards", () => {
  it("probes the capable Node stand-in by its absolute script path with spaces", () => withIsolatedCli(async (dir) => {
    const probeMarker = join(dir, "probe marker.json");
    const binary = await makePortableCli(dir, { version: "30.2.4", probeMarker });
    expect(binary).toContain("fake drawio.mjs");
    await expect(resolveBinary(binary)).resolves.toMatchObject({
      available: true, binary, version: "30.2.4", supportsMermaid: true, supportsLayout: true,
    });
    expect(JSON.parse(await readFile(probeMarker, "utf8"))).toEqual(["--version"]);
  }));

  it.each(["neither", "both"])("rejects %s Mermaid input with a specific source selection error", (selection) => withIsolatedCli(async (dir) => {
    const input = join(dir, "file source.mmd");
    const output = join(dir, "should not exist.drawio");
    const renderMarker = join(dir, "unexpected conversion.json");
    const binary = await makePortableCli(dir, { version: "30.2.4", renderMarker, render: writeConvertedDiagram });
    await writeFile(input, fromFile);

    const options = selection === "both" ? { input, mermaid: fromInline } : {};
    await expect.soft(convertMermaid({ ...options, binary, output })).rejects.toThrow(sourceSelectionError);
    expect.soft(existsSync(renderMarker)).toBe(false);
    expect(existsSync(output)).toBe(false);
  }));

  it.each(["file", "inline"])("passes only the %s source to the capable renderer", (kind) => withIsolatedCli(async (dir) => {
    const input = join(dir, "file source.mmd");
    const output = join(dir, "converted graph.drawio");
    const capturedSource = join(dir, "rendered input.txt");
    const binary = await makePortableCli(dir, {
      version: "30.2.4",
      render: `writeFileSync(${JSON.stringify(capturedSource)}, readFileSync(input));\n${writeConvertedDiagram}`,
    });
    await writeFile(input, fromFile);

    const options = kind === "file" ? { input } : { mermaid: fromInline };
    await expect(convertMermaid({ ...options, binary, output })).resolves.toMatchObject({ output, binary });
    expect(await readFile(capturedSource, "utf8")).toBe(kind === "file" ? fromFile : fromInline);
    expect(await readFile(output, "utf8")).toContain("<mxGraphModel");
  }));

  it("reports an absent renderer for otherwise valid import and layout inputs", () => withIsolatedCli(async (dir) => {
    const input = join(dir, "layout.drawio");
    await writeFile(input, SAMPLE_DIAGRAM);
    await expect(convertMermaid({ mermaid: fromInline, output: join(dir, "converted.drawio") })).rejects.toThrow(/draw\.io.*not found/i);
    await expect(applyLayout({ input, preset: "verticalFlow" })).rejects.toThrow(/draw\.io.*not found/i);
  }));

  it("reports draw.io 30.0.4 as available but too early for Mermaid and layout", () => withIsolatedCli(async (dir) => {
    const input = join(dir, "layout.drawio");
    const probeMarker = join(dir, "early probe.json");
    const renderMarker = join(dir, "unexpected conversion.json");
    const binary = await makePortableCli(dir, { version: "30.0.4", probeMarker, renderMarker, render: writeConvertedDiagram });
    await writeFile(input, SAMPLE_DIAGRAM);

    const cli = await resolveBinary(binary);
    expect(JSON.parse(await readFile(probeMarker, "utf8"))).toEqual(["--version"]);
    expect.soft(cli).toMatchObject({ available: true, binary, version: "30.0.4", supportsMermaid: false, supportsLayout: false });
    const requiredVersion = /^(?=[^\n]*30\.2\.4)(?=[^\n]*(?:needs|requires|upgrade|not support)).+$/i;
    await expect.soft(convertMermaid({ mermaid: fromInline, output: join(dir, "converted.drawio"), binary })).rejects.toThrow(requiredVersion);
    await expect.soft(applyLayout({ input, preset: "verticalFlow", binary })).rejects.toThrow(requiredVersion);
    expect(existsSync(renderMarker)).toBe(false);
  }));
});

describe("test fixture lifetime", () => {
  it.each([false, true])("removes a space-containing temp root (assertion fails: %s)", async (fail) => {
    let created: string | undefined;
    const result = withTempDir("drawme cleanup ", async (dir) => {
      created = dir;
      expect(dir).toContain("drawme cleanup ");
      await writeFile(join(dir, "existing fixture"), "contents");
      if (fail) expect.fail("induced fixture assertion");
    });
    if (fail) await expect(result).rejects.toThrow("induced fixture assertion");
    else await result;
    expect(created).toBeDefined();
    expect(existsSync(created!)).toBe(false);
  });
});
