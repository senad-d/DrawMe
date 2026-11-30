import type { ChildProcess, SpawnOptions } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { EMPTY_DIAGRAM, TINY_PNG } from "./fixtures";

const adapter = vi.hoisted(() => ({
  scripts: new Map<string, ((args: readonly string[], child: ChildProcess) => void) | undefined>(),
  missingBinary: undefined as string | undefined,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const spawn = ((command: string, args?: string[] | SpawnOptions, options?: SpawnOptions) => {
    if (!Array.isArray(args)) return args ? actual.spawn(command, args) : actual.spawn(command);
    // The stand-in does not need a display. Leave all real/native argv untouched.
    const xvfb = command === "xvfb-run" && args[0] === "-a" && args[1]?.startsWith("--server-args=");
    const script = xvfb ? args[2] : command;
    if (adapter.scripts.has(script)) {
      const scriptArgs = xvfb ? args.slice(3) : args;
      const child = actual.spawn(process.execPath, [script, ...scriptArgs], { ...options, shell: false });
      adapter.scripts.get(script)?.(scriptArgs, child);
      return child;
    }
    return actual.spawn(adapter.missingBinary ?? command, args, options ?? {});
  }) as typeof actual.spawn;
  return { ...actual, spawn };
});

afterEach(() => {
  adapter.scripts.clear();
  adapter.missingBinary = undefined;
});

/** Exercise discovery without observing a system installation (including absolute fallback paths). */
export function isolateRendererDiscovery(dir: string): void {
  adapter.missingBinary = join(dir, "no installed renderer");
}

type CliFixture = {
  filename?: string;
  version?: string;
  probeMarker?: string;
  renderMarker?: string;
  render?: string;
  onChild?: (args: readonly string[], child: ChildProcess) => void;
};

/** Only scripts created by this helper are dispatched through Node, never arbitrary tool parameters. */
export async function makePortableCli(dir: string, fixture: CliFixture = {}): Promise<string> {
  const { filename = "fake drawio.mjs", version = "32.4.1", probeMarker, renderMarker, render = "" } = fixture;
  const script = join(dir, filename);
  const mark = (path?: string) => path ? `writeFileSync(${JSON.stringify(path)}, JSON.stringify(args));` : "";
  await writeFile(script, `
import { chmodSync, linkSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
const args = process.argv.slice(2);
if (args.includes("--version")) {
  ${mark(probeMarker)}
  console.log(${JSON.stringify(version)});
} else {
  ${mark(renderMarker)}
  const output = args[args.indexOf("-o") + 1];
  const input = args[args.indexOf("-o") + 2];
  const svg = args[args.indexOf("-f") + 1] === "svg";
  ${render}
}
`);
  adapter.scripts.set(script, fixture.onChild);
  return script;
}

/** Fixture artifacts follow the renderer's SVG and embedded/unembedded PNG argv contract. */
export function renderImage(renderedSvg: string): string {
  return `
if (svg) {
  writeFileSync(output, ${JSON.stringify(renderedSvg)});
} else {
  const png = Buffer.from(${JSON.stringify(TINY_PNG)}, "base64");
  if (!args.includes("-e")) {
    writeFileSync(output, png);
  } else {
    const data = Buffer.concat([Buffer.from("mxGraphModel\\0\\0"), deflateSync(Buffer.from(${JSON.stringify(encodeURIComponent(EMPTY_DIAGRAM))}))]);
    const chunk = Buffer.alloc(data.length + 12);
    chunk.writeUInt32BE(data.length);
    chunk.write("zTXt", 4);
    data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    writeFileSync(output, Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]));
  }
}`;
}
