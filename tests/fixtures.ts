import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A complete 1×1 PNG for draw.io renderer stand-ins. */
export const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

export const EMPTY_DIAGRAM = '<mxfile><diagram><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';

export const SAMPLE_DIAGRAM = `<mxfile><diagram name="Page-1"><mxGraphModel><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="a" value="Start" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>
  <mxCell id="b" value="End" vertex="1" parent="1"><mxGeometry x="320" y="40" width="120" height="60" as="geometry"/></mxCell>
  <mxCell id="e1" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="240" y="70"/></Array></mxGeometry></mxCell>
</root></mxGraphModel></diagram></mxfile>`;

export async function withTempDir<T>(prefix: string, use: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await use(await realpath(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Windows file symlinks may require Developer Mode or an elevated account. Junctions do not. */
export async function fileSymlinksSupported(): Promise<boolean> {
  if (process.platform !== "win32") return true;
  return withTempDir("drawme-symlink-", async (dir) => {
    const source = join(dir, "source");
    await writeFile(source, "");
    try {
      await symlink(source, join(dir, "link"), "file");
      return true;
    } catch (error) {
      if (["EPERM", "EACCES", "ENOSYS", "ENOTSUP"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
      throw error;
    }
  });
}

export type ResultContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export const textOf = (content: ResultContent): string => content.type === "text" ? content.text : "";

type ToolDef = {
  name: string;
  parameters: { properties: object };
  outputSchema?: unknown;
  execute: (...a: unknown[]) => Promise<{ content: ResultContent[]; details: unknown; structuredContent?: unknown }>;
};

/** Minimal mock of the bits of ExtensionAPI the extension touches. */
export function makeMockPi() {
  const tools = new Map<string, ToolDef>();
  const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
  const sent: string[] = [];
  const pi = {
    registerTool: (t: ToolDef) => tools.set(t.name, t),
    registerCommand: (name: string, opts: { handler: (a: string, c: unknown) => Promise<void> }) => commands.set(name, opts),
    sendUserMessage: (content: string) => sent.push(content),
  };
  return { pi, tools, commands, sent };
}
