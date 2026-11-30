import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CHECKER = "scripts/check-package-contents.mjs";
const CHILD_TIMEOUT = 12_000;
const PACK_AND_CHECK_TIMEOUT = 2 * CHILD_TIMEOUT + 3_000;

interface Manifest {
  files: string[];
  pi: { extensions: string[] };
  scripts: { validate: string };
}

function npm(cwd: string, operation: "check" | "pack") {
  const args = operation === "check"
    ? ["--offline", "run", "check:pack"]
    : ["--offline", "pack", "--dry-run", "--json", "--ignore-scripts"];
  // Only fixed arguments go through cmd; the space-containing fixture path is passed as cwd.
  const result = process.platform === "win32"
    ? spawnSync("cmd.exe", ["/d", "/s", "/c", `npm.cmd ${args.join(" ")}`], {
        cwd, encoding: "utf8", timeout: CHILD_TIMEOUT,
      })
    : spawnSync("npm", args, { cwd, encoding: "utf8", timeout: CHILD_TIMEOUT });
  if (result.error) throw result.error;
  return { ...result, output: result.stdout + result.stderr };
}

function packedFiles(cwd: string): string[] {
  const result = npm(cwd, "pack");
  expect(result.status, result.output).toBe(0);
  const [{ files }] = JSON.parse(result.stdout) as [{ files: { path: string }[] }];
  return files.map((file) => file.path);
}

function expectPackFailure(cwd: string, ...diagnostics: string[]) {
  const check = npm(cwd, "check");
  expect(check.status, check.output).toBe(1);
  expect(check.output).toContain("check:pack FAILED (");
  expect(check.output.split(/\r?\n/).map((line) => line.trim())).toEqual(expect.arrayContaining(diagnostics));
}

async function writeManifest(cwd: string, manifest: Manifest) {
  await writeFile(join(cwd, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

async function readManifest(cwd: string): Promise<Manifest> {
  return JSON.parse(await readFile(join(cwd, "package.json"), "utf8")) as Manifest;
}

describe("release package contents", () => {
  it("passes the actual package gate and keeps it last in validation", async () => {
    const check = npm(ROOT, "check");
    expect(check.status, check.output).toBe(0);
    expect(check.output).toMatch(/check:pack OK \(\d+ files\)/);
    const { scripts } = await readManifest(ROOT);
    expect(scripts.validate.split(/\s*&&\s*/)).toEqual([
      "npm run check:golden", "npm run lint", "npm test", "npm run check:pack",
    ]);
  }, CHILD_TIMEOUT + 3_000);

  describe("disposable package", () => {
    let fixture: string | undefined;
    let manifest: Manifest;

    beforeAll(async () => {
      fixture = await mkdtemp(join(tmpdir(), "drawme pack closure "));
      const cwd = fixture;
      manifest = await readManifest(ROOT);
      await mkdir(join(cwd, "scripts"));
      await mkdir(join(cwd, "node_modules"));
      // Copy every explicitly shipped tree/file and the checked script, but not the working checkout.
      await Promise.all([
        "README.md", "LICENSE", "SECURITY.md", "CHANGELOG.md", "docs", "assets", "example", "src", "tsconfig.json", CHECKER,
      ].map((path) => cp(join(ROOT, path), join(cwd, path), { recursive: true })));
      const compiler = createRequire(import.meta.url).resolve("typescript/package.json");
      await symlink(dirname(compiler), join(cwd, "node_modules", "typescript"), process.platform === "win32" ? "junction" : "dir");
    }, 20_000);

    afterAll(async () => {
      if (fixture) await rm(fixture, { recursive: true, force: true });
    });

    function fixturePath(): string {
      if (!fixture) throw new Error("Pack fixture was not initialized");
      return fixture;
    }

    it.each([
      "src/animate.ts", "src/animation.ts", "src/motion.ts", "src/storyboard.ts", "src/svgexport.ts",
    ])("rejects %s omitted from the tarball even though the source still exists", async (module) => {
      const cwd = fixturePath();
      await writeManifest(cwd, { ...manifest, files: [...manifest.files, `!${module}`] });
      expect(await readFile(join(cwd, module), "utf8")).not.toBe("");
      const files = packedFiles(cwd);
      expect(files).toContain("src/index.ts");
      expect(files).not.toContain(module);
      expectPackFailure(cwd, `runtime package file is missing: ${module}`);
    }, PACK_AND_CHECK_TIMEOUT);

    it("follows a new extension's re-export and literal dynamic import, but not its type-only import", async () => {
      const cwd = fixturePath();
      const entry = "src/pack-fixture-entry.ts";
      const bridge = "src/pack-fixture-bridge.ts";
      const leaf = "src/pack-fixture-leaf.ts";
      const types = "src/pack-fixture-types.ts";
      await Promise.all([
        writeFile(join(cwd, entry), [
          'import type { Option } from "./pack-fixture-types.js";',
          'export { load } from "./pack-fixture-bridge.js";',
          "export type { Option };",
        ].join("\n")),
        writeFile(join(cwd, bridge), 'export const load = () => import("./pack-fixture-leaf.js");\n'),
        writeFile(join(cwd, leaf), 'import "./pack-fixture-entry.js";\nexport const value = true;\n'),
        writeFile(join(cwd, types), "export type Option = string;\n"),
      ]);
      const extended = {
        ...manifest,
        pi: { ...manifest.pi, extensions: [...manifest.pi.extensions, `./${entry}`] },
        files: [...manifest.files, `!${types}`],
      };
      await writeManifest(cwd, extended);
      const goodFiles = packedFiles(cwd);
      expect(goodFiles).toEqual(expect.arrayContaining([entry, bridge, leaf]));
      expect(goodFiles).not.toContain(types);
      const normal = npm(cwd, "check");
      expect(normal.status, normal.output).toBe(0);
      expect(normal.output).toContain("check:pack OK");

      await writeManifest(cwd, { ...extended, files: [...extended.files, `!${leaf}`] });
      expect(packedFiles(cwd).sort()).toEqual(goodFiles.filter((file) => file !== leaf).sort());
      expectPackFailure(cwd, `runtime package file is missing: ${leaf}`);
    }, 4 * CHILD_TIMEOUT + 3_000);

    it("still rejects a missing required asset and a forbidden packed test file", async () => {
      const cwd = fixturePath();
      const asset = "docs/reference.md";
      const forbidden = "tests/pack-fixture.txt";
      await mkdir(join(cwd, "tests"));
      await writeFile(join(cwd, forbidden), "Inert fixture.\n");
      await writeManifest(cwd, { ...manifest, files: [...manifest.files, `!${asset}`, forbidden] });
      const files = packedFiles(cwd);
      expect(files).not.toContain(asset);
      expect(files).toContain(forbidden);
      expectPackFailure(cwd, `required package file is missing: ${asset}`, `forbidden package file is present: ${forbidden}`);
    }, PACK_AND_CHECK_TIMEOUT);
  });
});
