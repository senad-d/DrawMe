import { ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { marked, type Tokens } from "marked";
import { afterEach, describe, expect, it, vi } from "vitest";
import drawme from "../src/index";
import { MAX_FINAL_RASTER_PIXELS } from "../src/drawio";
import { drawmeWorkflow } from "../src/workflow";
import manifest from "../package.json";
import { makeMockPi, TINY_PNG } from "./fixtures";

vi.mock("node:child_process", async (load) => ({ ...await load<typeof import("node:child_process")>(), spawn: vi.fn() }));
vi.mock("node:os", async (load) => ({ ...await load<typeof import("node:os")>(), platform: vi.fn() }));

const read = (file: string) => readFileSync(file, "utf8");
const readme = read("README.md");
const reference = read("docs/reference.md");
const exampleReadme = read("example/README.md");
const prose = (text: string) => text.replace(/[`*]/g, "").replace(/\s+/g, " ");
const canonicalRepo = new URL(manifest.repository.url.replace(/^git\+/, "").replace(/\.git$/, ""));

function section(markdown: string, title: RegExp): string {
  const tokens = marked.lexer(markdown);
  const start = tokens.findIndex((token) => token.type === "heading" && title.test(token.text));
  if (start < 0) throw new Error(`Missing section ${title}`);
  const { depth } = tokens[start] as Tokens.Heading;
  const end = tokens.findIndex((token, i) => i > start && token.type === "heading" && token.depth <= depth);
  return tokens.slice(start + 1, end < 0 ? undefined : end).map((token) => token.raw).join("");
}

function links(markdown: string): string[] {
  const targets: string[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type === "link" || token.type === "image") targets.push(token.href);
    if (token.type === "html") {
      for (const attr of token.raw.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
        targets.push((attr[1] ?? attr[2] ?? attr[3]).replaceAll("&amp;", "&"));
      }
    }
  });
  return targets;
}

function availableTarget(href: string, from: string, packed: Set<string>): boolean {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) {
    const url = new URL(href, canonicalRepo);
    const prefix = `${canonicalRepo.pathname}/`;
    if (!url.pathname.startsWith(prefix)) return true;
    const location = url.pathname.slice(prefix.length);
    const target = url.hostname === "raw.githubusercontent.com" ? /^[^/]+\/(.+)$/.exec(location)?.[1]
      : url.hostname === canonicalRepo.hostname ? /^(?:blob|tree|raw)\/[^/]+\/(.+)$/.exec(location)?.[1]
      : undefined;
    if (!target) return true; // Repository landing pages, CI badges, etc. are not links to checkout files.
    const path = posix.normalize(decodeURIComponent(target));
    if (path === ".." || path.startsWith("../") || path.startsWith("/")) return false;
    const entry = statSync(resolve(path), { throwIfNoEntry: false });
    return (url.hostname === canonicalRepo.hostname && location.startsWith("tree/")) ? !!entry?.isDirectory() : !!entry?.isFile();
  }
  const target = decodeURIComponent(href.split(/[?#]/, 1)[0]);
  if (!target) return true; // An in-page anchor, not a file operand.
  const path = posix.normalize(posix.join(posix.dirname(from), target)).replace(/\/$/, "");
  return !target.startsWith("/") && (packed.has(path) || [...packed].some((file) => file.startsWith(`${path}/`)));
}

describe("installed and packed documentation", () => {
  it("documents a Git install source whose actual Pi clone origin is the manifest repository", async () => {
    // Resolve beside Pi's installed entry; use the same parser as its package manager, not a reimplementation.
    const moduleUrl = new URL("./utils/git.js", import.meta.resolve("@earendil-works/pi-coding-agent"));
    const { parseGitUrl } = await import(moduleUrl.href) as { parseGitUrl(source: string): { repo: string } | null };
    const cloneOrigin = (source: string) => parseGitUrl(source)?.repo.replace(/\.git$/, "");
    expect(cloneOrigin("git:senad-d/DrawMe")).not.toBe(canonicalRepo.href);
    const sources = [...section(readme, /^Installation$/i).matchAll(/\bpi install\s+(git:[^\s`]+)/g)];
    expect(sources.length).toBeGreaterThan(0);
    for (const [, source] of sources) expect(cloneOrigin(source), source).toBe(canonicalRepo.href);
  });

  it("resolves Markdown and HTML file targets from every packed README and example page", () => {
    const args = ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"];
    const npm = process.env.npm_execpath;
    const options = { encoding: "utf8" as const, timeout: 30_000 };
    const json = npm ? execFileSync(process.execPath, [npm, ...args], options)
      : process.platform === "win32" ? execFileSync("cmd.exe", ["/d", "/c", "npm", ...args], options)
      : execFileSync("npm", args, options);
    const [result] = JSON.parse(json) as [{ files: { path: string }[] }];
    const packed = new Set(result.files.map((file) => file.path));
    const docs = [...packed].filter((file) => /(?:^|\/)README\.md$|^example\/.*\.md$/i.test(file));
    expect(docs).toContain("README.md");
    expect(availableTarget("drawme-installation-guide.drawio", "example/README.md", packed)).toBe(true);
    expect(availableTarget("not-a-diagram.drawio", "example/README.md", packed)).toBe(false);
    expect(availableTarget(`${canonicalRepo.href}/blob/main/example/not-a-diagram.drawio.png`, "README.md", packed)).toBe(false);
    const broken = docs.flatMap((file) => links(read(file))
      .filter((target) => !availableTarget(target, file, packed)).map((target) => `${file}: ${target}`));
    expect(broken).toEqual([]);
  }, 35_000);

  it("discloses local rendering and the model-provider data boundary before installation", () => {
    const introduction = prose(readme.split(/^## Quick Start/m, 1)[0]);
    expect(introduction).not.toMatch(/entirely on your machine|everything runs locally/i);
    expect(introduction).toMatch(/render(?:ing|s)?[^.]{0,80}\blocal(?:ly)?\b|\blocal(?:ly)?\b[^.]{0,80}render/i);
    expect(introduction).toMatch(/hosted[^.]{0,100}(?:model|provider)|(?:model|provider)[^.]{0,100}hosted/i);
    expect(introduction).toMatch(/\b(?:requests?|prompts?)\b/i);
    expect(introduction).toMatch(/attach[^.]{0,120}(?:images?|previews?|storyboards?)/i);
    expect(introduction).toMatch(/\bpreviews?\b/i);
    expect(introduction).toMatch(/\bstoryboards?\b/i);
  });
});

let work: string | undefined;
function scratch() {
  return work ??= mkdtempSync(join(tmpdir(), "drawme-docs-"));
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  if (work) rmSync(work, { recursive: true, force: true });
  work = undefined;
});

// Stand in only for the desktop child process. The actual registered handlers, policies and files are used.
function desktop(version: string | null = "32.4.1") {
  vi.mocked(platform).mockReturnValue("darwin");
  vi.stubEnv("DRAWME_DRAWIO_BINARY", undefined);
  vi.mocked(spawn).mockImplementation((_bin, args) => {
    const argv = Array.isArray(args) ? args : [];
    const child = Object.assign(new ChildProcess(), { stdout: new PassThrough(), stderr: new PassThrough() });
    queueMicrotask(() => {
      const output = argv.indexOf("-o");
      if (output >= 0 && argv.includes("-x")) {
        const path = argv[output + 1];
        writeFileSync(path, path.endsWith(".png") ? Buffer.from(TINY_PNG, "base64") : path.endsWith(".drawio")
          ? `<mxfile>${page(1)}</mxfile>`
          : '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="200" viewBox="0 0 500 200"/>');
      }
      child.emit("spawn");
      child.stdout.end(argv.includes("--version") && version ? `${version}\n` : "");
      child.stderr.end();
      child.emit("exit", 0, null);
      child.emit("close", 0, null);
    });
    return child;
  });
}

function registered(cwd = scratch()) {
  const { pi, tools, commands } = makeMockPi();
  const notices: { text: string; level: string }[] = [];
  drawme(pi as never);
  const ctx = { cwd, model: { input: ["text", "image"] }, ui: { notify: (text: string, level: string) => notices.push({ text, level }) } };
  return {
    tools,
    notices,
    tool: (name: string, options: object = {}) => tools.get(name)!.execute(`docs-${name}`, options, undefined, undefined, ctx),
    command: (name: string, args = "") => commands.get(name)!.handler(args, ctx),
  };
}

const page = (index: number) => `<diagram name="Page ${index}"><mxGraphModel><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="a" vertex="1" parent="1"><mxGeometry x="20" y="20" width="40" height="20" as="geometry"/></mxCell>
  <mxCell id="b" vertex="1" parent="1"><mxGeometry x="120" y="20" width="40" height="20" as="geometry"/></mxCell>
  <mxCell id="edge" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell>
</root></mxGraphModel></diagram>`;
const textOf = (result: { content: { type: string; text?: string }[] }) => result.content[0]?.text ?? "";
function source() {
  const input = join(scratch(), "two-pages.drawio");
  writeFileSync(input, `<mxfile>${page(1)}${page(2)}</mxfile>`);
  return input;
}

const storedAlternative = (text: string) => {
  expect(text).toMatch(/drawio_animate/i);
  expect(text).toMatch(/(?:omit|without|leave out)[^.\n]{0,80}steps|steps[^.\n]{0,50}(?:omit|unset)/i);
};

describe("documented renderer and registered tool contracts", () => {
  it.each([["30.0.4", false], ["30.2.4", true]] as const)("reports both renderer capabilities accurately on %s", async (version, supported) => {
    desktop(version);
    const pi = registered();
    const check = await pi.tool("drawio_check");
    expect(check.details).toMatchObject({ available: true, version });
    await pi.command("drawme-check");
    const notice = pi.notices[0];
    expect(notice?.level).toBe("info");
    expect(notice?.text).toContain(version);
    expect(notice?.text).toContain((check.details as { binary: string }).binary);
    expect(notice?.text).toMatch(/Mermaid/i);
    expect(notice?.text).toMatch(/layout/i);
    const capabilityText = /(?:Mermaid|layout)[\s\S]*/i.exec(notice?.text ?? "")?.[0];
    if (supported) {
      expect(capabilityText).toMatch(/\bsupported\b|\bavailable\b|\byes\b/i);
      expect(capabilityText).not.toMatch(/unsupported|not supported/i);
    } else expect(capabilityText).toMatch(/unsupported|not supported|(?:requires|needs).*30\.2\.4|\bno\b/i);
    expect(check.details).toMatchObject({ supportsMermaid: supported, supportsLayout: supported });
  });

  it("reports an unavailable renderer without claiming Mermaid or layout is supported", async () => {
    desktop(null);
    const pi = registered();
    expect((await pi.tool("drawio_check")).details).toMatchObject({ available: false });
    await pi.command("drawme-check");
    expect(pi.notices).toEqual([{ level: "error", text: expect.stringMatching(/not found|unavailable/i) }]);
    expect(pi.notices[0].text).toMatch(/install|brew|releases/i);
    expect(pi.notices[0].text).not.toMatch(/\bsupported\b/i);
  });

  it("describes the tested feature versions and what the check reports", () => {
    const availability = prose(section(reference, /^Functional availability$/i));
    const compatibility = prose(section(readme, /^Requirements and Compatibility$/i));
    for (const text of [availability, compatibility]) {
      expect(text).toMatch(/30\.2\.4/);
      expect(text).toMatch(/32\.4\.1/);
      expect(text).not.toMatch(/\bv?30\s*\+/i);
    }
    for (const doc of [readme, reference, exampleReadme]) {
      const checkLine = doc.split("\n").find((line) => /\/drawme-check/.test(line) && /version/i.test(line));
      expect(checkLine).toMatch(/path|binary/i);
      expect(checkLine).toMatch(/capabilit|feature|mermaid|layout/i);
    }
  });

  it("keeps width and page selection positive integers and never exposes height", () => {
    const { properties } = registered().tools.get("drawio_export")!.parameters;
    expect(properties).not.toHaveProperty("height");
    for (const key of ["width", "pageIndex"]) expect(properties).toHaveProperty(key, expect.objectContaining({ type: "integer", minimum: 1 }));
  });

  it("documents actual raster, vector, page selection, padding and file destination contracts", () => {
    const exportSection = section(reference, /^`?drawio_export`?$/);
    const exportDoc = prose(exportSection);
    const raster = exportDoc.replace(/(\d)[,_](?=\d)/g, "$1").replace(/\b(?:six|6)[ -]million\b/gi, String(6_000_000));
    expect(raster).toMatch(new RegExp(`\\b${MAX_FINAL_RASTER_PIXELS}(?:[- ]*pixels?|\\s*px)`, "i"));
    expect(exportDoc).toMatch(/scale[^.]{0,100}(?:request|reduc|lower|cap|budget)|(?:reduc|lower|cap)[^.]{0,60}scale/i);
    const svgSizing = exportSection.split("\n").map(prose).find((line) => /^- SVG:/.test(line)) ?? "";
    expect(svgSizing).toMatch(/\bwidth\b[^.]{0,80}\bbefore\s+(?:padding|margins?)\b/i);
    expect(svgSizing).toMatch(/\bwidth\b[^.]{0,80}\bincludes\s+both\s+margins\b/i);
    expect(exportDoc).toMatch(/PDF[^.]{0,100}(?:authored|print)[^.]{0,80}page|(?:authored|print)[^.]{0,80}page[^.]{0,100}PDF/i);
    expect(exportDoc).toMatch(/height[^.]{0,80}(?:internal|not (?:part|public|exposed|available))|internal[^.]{0,60}height|(?:no|not a) public height/i);
    const types = Object.fromEntries([...exportDoc.matchAll(/\|\s*(width|pageIndex|height)\s*\|\s*([^|]+)\|/g)].map(([, key, type]) => [key, type.trim()]));
    expect(types).toEqual({ width: expect.stringMatching(/\binteger\b/i), pageIndex: expect.stringMatching(/\binteger\b/i) });
    expect(exportDoc).toMatch(/(?:one|1)[- ]based/i);
    expect(exportDoc).toMatch(/\bdirector(?:y|ies)\b/i);
    expect(exportDoc).toMatch(/preview[^.]{0,100}\b2000\s*(?:px|pixels?)\b/i);
    expect(exportDoc).toMatch(/\b(?:both axes|long(?:er|est)? side|long edge|width and height)\b/i);
    expect(exportDoc).toMatch(/preview[^.]{0,160}(?:never embed|unembedded|no editable)/i);
    expect(prose(section(read("CHANGELOG.md"), /^\[?0\.1\.11\]?/))).not.toMatch(/explicit width and height requests/i);
  });

  it("requires a newer renderer for explicit indices but not unindexed exports, and rejects directory destinations", async () => {
    const input = source();
    const output = join(scratch(), "output.svg");
    desktop("30.2.4");
    const pi = registered();
    const options = { input, output, format: "svg", border: 0, embed: false };
    expect((await pi.tool("drawio_export", options)).details).toMatchObject({ output });
    expect(statSync(output).isFile()).toBe(true);
    const old = await pi.tool("drawio_export", { ...options, pageIndex: 2 });
    expect(textOf(old)).toMatch(/^Export failed:.*32\.4\.1/is);
    desktop();
    const directory = await pi.tool("drawio_export", { ...options, output: scratch() });
    expect(textOf(directory)).toMatch(/^Export failed:.*(?:file|directory)/is);
  });

  it("documents and reports the actionable stored-motion alternative rather than calling the example static", async () => {
    desktop();
    // Use the packaged, whitespace-free path. This is a refusal case: the stand-in writes only a staged static SVG.
    const pi = registered(resolve("."));
    await pi.command("drawme-export");
    await pi.command("drawme-export", "example/event-driven-orders.drawio animated-svg");
    expect(pi.notices.map((notice) => notice.level)).toEqual(["info", "error"]);
    storedAlternative(pi.notices[0].text);
    storedAlternative(pi.notices[1].text);
    const guide = section(reference, /^Commands$/);
    const exportCommand = prose(guide.split("\n").find((line) => /^\| `\/drawme-export\s/.test(line)) ?? "");
    expect(exportCommand).toMatch(/animated-svg[^.]{0,120}native[^.]{0,120}(?:flow|sequence)/i);
    expect(exportCommand).toMatch(/stored DrawMe motion/i);
    storedAlternative(exportCommand);
  });

  it("reports an input conflict when file and inline Mermaid disagree", async () => {
    const input = join(scratch(), "one.mmd");
    writeFileSync(input, "flowchart LR\nFile --> Only");
    const inline = "flowchart LR\nInline --> Only";
    desktop("30.2.4");
    const pi = registered();
    const output = join(scratch(), "converted.drawio");
    const conversion = () => vi.mocked(spawn).mock.calls.filter(([, argv]) => Array.isArray(argv) && argv.includes("xml"));
    const result = await pi.tool("drawio_from_mermaid", { input, mermaid: inline, output });
    expect(textOf(result)).toMatch(/^Mermaid conversion failed:.*(?:exactly one|not both|mutually exclusive)/is);
    expect(textOf(result)).toMatch(/\binput\b/i);
    expect(textOf(result)).toMatch(/\bmermaid\b/i);
    expect(conversion()).toHaveLength(0);
    expect(existsSync(output)).toBe(false);
    expect((await pi.tool("drawio_from_mermaid", { input, output })).details).toMatchObject({ output });
    expect(conversion()).toHaveLength(1);
    expect(prose(section(reference, /^`?drawio_from_mermaid`?$/))).toMatch(/exactly one|not both|mutually exclusive/i);
  });
});

const currentReview = () => drawmeWorkflow("a small sketch", "assets/references", { available: false }, {
  diagramTypes: null, xmlAuthoring: null, stylePresets: null, mermaidAuthoring: null,
});

describe("reader-first workflow guidance", () => {
  const body = currentReview().split("# Packaged references", 1)[0];
  const step = (start: string, end: string) => prose(body.slice(body.indexOf(start), body.indexOf(end)));

  it("sets the reading task and delivery width before authoring", () => {
    const plan = step("2. **Plan**", "3. **Author**");
    expect(plan).toMatch(/\bsubject\b.*\baudience\b.*\breader question\b.*\bexpected trace\b.*\bdisplay width\b/i);
    expect(plan).toMatch(/assum\w+.*proceed/i);
    expect(plan).not.toMatch(/\b820\b/);
  });

  it("preserves requested facts and notation when fixing meaning", () => {
    const author = step("3. **Author**", "4. **Validate");
    expect(author).toMatch(/title.*type and scope.*responsibility.*ambiguous arrows.*action/i);
    expect(author).toMatch(/C4 level.*ER keys and cardinality.*sequence order.*requested facts/i);
    const fix = step("6. **Fix", "7. **Correction limit**");
    expect(fix).toMatch(/content or notation first.*lost.*path.*label or role.*legibility/i);
  });

  it("keeps the native graph editable without a second layout after Mermaid", () => {
    const author = step("3. **Author**", "4. **Validate");
    expect(author).toMatch(/editable.*native cells|native cells.*editable/i);
    expect(author).toMatch(/drawio_layout.*only.*hand-authored XML/i);
    expect(author).toMatch(/never.*second layout.*Mermaid/i);
    expect(author).toMatch(/do not.*arbitrary.*settings.*native styles/i);
  });

  it("fixes a lost connection locally unless branch order causes interleaving", () => {
    const routing = step("Pass 2 —", "Pass 4 —");
    expect(routing).toMatch(/align peers.*channels.*lines and labels/i);
    expect(routing).toMatch(/local.*parallel.*waypoint.*before moving/i);
    expect(routing).toMatch(/only.*interleav.*layered/i);
    expect(routing).toMatch(/bend.*rather than.*through.*unrelated/i);
  });

  it("repairs label and role legibility without abandoning the requested theme", () => {
    const sizing = step("Pass 1 —", "Pass 2 —");
    expect(sizing).toMatch(/grow.*boxes.*before.*canvas/i);
    const holistic = step("Pass 4 —", "**Image NOT attached**");
    expect(holistic).toMatch(/actual.*backgrounds.*muted.*secondary/i);
    expect(holistic).toMatch(/size and weight.*hierarchy.*(?:name|shape|line pattern).*theme/i);
  });

  it("reads the rendered answer at delivery width before checking the facts", () => {
    const visual = step("5. **Visual review", "**Image NOT attached**");
    expect(visual).toMatch(/attached.*intended (?:display )?width/i);
    const connections = step("Pass 3 —", "Pass 4 —");
    expect(connections).toMatch(/from the image.*source.*destination.*action or condition/i);
    const holistic = step("Pass 4 —", "**Image NOT attached**");
    expect(holistic).toMatch(/read every label.*trace.*only then.*requested facts/i);
  });

  it("compares complete same-graph layouts without mistaking validation for a reading verdict", () => {
    const fix = step("6. **Fix", "7. **Correction limit**");
    expect(fix).toMatch(/complete.*same graph.*hold.*fixed/i);
    expect(fix).toMatch(/route-through.*crossing.*overlap.*anchor.*separate.*render/i);
    expect(fix).toMatch(/symmetry.*node count.*lower score.*\balone\b/i);
    expect(fix).toMatch(/retain the original validated source/i);
  });

  it("reports missing image or actual-size inspection as unverified, with a structural read-back", () => {
    const visual = step("5. **Visual review", "6. **Fix");
    expect(visual).toMatch(/width.*cannot.*assess.*drawio_validate.*drawio_explain.*unverified/i);
    const noImage = step("**Image NOT attached**", "6. **Fix");
    expect(noImage).toMatch(/unknown.*skip the visual passes.*drawio_validate.*drawio_explain.*unverified/i);
  });

  it("shares only editable source and recovery guidance when Desktop is absent", () => {
    const cli = step("1. **CLI status", "2. **Plan**");
    expect(cli).toMatch(/author and validate.*\.drawio.*drawio_explain.*recovery guidance.*source path/i);
    expect(cli).toMatch(/skip conversion, layout, previews, visual review, and exports/i);
  });

  it("adds companion prose to the final response only for requested web publication", () => {
    const final = step("9. **Final export**", "Failure handling:");
    expect(final).toMatch(/only (?:when|if).*web publication.*final response.*identification.*essential directed relationships/i);
  });
});

describe("review and maintenance guidance", () => {
  it("documents the text failure indicators seen at the tool boundary", async () => {
    desktop();
    const input = join(scratch(), "missing.drawio");
    const pi = registered();
    const cases = [
      ["drawio_export", { input }], ["drawio_animate", { input }], ["drawio_fit_canvas", { input }],
      ["drawio_from_mermaid", {}], ["drawio_layout", { input, preset: "verticalFlow" }],
      ["drawio_explain", { input }], ["drawio_open", { path: input }],
    ] as const;
    const prefixes = await Promise.all(cases.map(async ([name, options]) => {
      const message = textOf(await pi.tool(name, options));
      const prefix = /^([^:\n]+ failed):/i.exec(message)?.[1];
      expect(prefix, `${name}: ${message}`).toBeTruthy();
      return prefix!;
    }));
    const workflow = currentReview();
    expect(prefixes.filter((prefix) => !reference.includes(prefix) || !workflow.includes(prefix))).toEqual([]);
  });

  it("does not present an unchecked auto-route warning as a detected crossing", async () => {
    const result = await registered().tool("drawio_validate", { input: source() });
    expect(result.details).toMatchObject({ warnings: expect.arrayContaining([expect.stringMatching(/auto-routed.*cannot be route-checked/i)]), score: { crossings: 0 } });
    const guidance = prose(section(reference, /^Functional limitations$/i));
    expect(guidance).toMatch(/auto-rout[^.]{0,120}(?:uncheck|cannot be (?:checked|verified)|warn)|(?:uncheck|warn)[^.]{0,100}auto-rout/i);
    expect(guidance).not.toMatch(/auto-routed graphs can validate without connector-route warnings/i);
    expect(guidance).toMatch(/crossing[^.]{0,140}(?:explicit|waypoint)|(?:explicit|waypoint)[^.]{0,120}crossing/i);
  });

  it("distinguishes an attached image from on-disk, process-local preview ownership", async () => {
    desktop();
    const input = source();
    const pi = registered();
    const old = join(scratch(), "from-old-process.preview.png");
    const previews = [old, join(scratch(), "page-one.png"), join(scratch(), "page-two.png")];
    writeFileSync(old, Buffer.from(TINY_PNG, "base64"));
    for (const pageIndex of [1, 2]) {
      const result = await pi.tool("drawio_export", { input, pageIndex, mode: "preview", output: previews[pageIndex] });
      expect(result.content.map(({ type }) => type)).toEqual(["text", "image"]);
      expect(existsSync(previews[pageIndex])).toBe(true);
    }
    expect(existsSync(previews[1])).toBe(false);
    const result = await pi.tool("drawio_export", { input, format: "svg", output: join(scratch(), "final.svg") });
    expect(result.details).toMatchObject({ removedPreviews: [previews[2]] });
    expect(existsSync(old)).toBe(true); // An on-disk preview does not itself establish ownership.
    const guidance = prose(section(reference, /^`?drawio_export`?$/));
    expect(guidance).toMatch(/restart|fresh process/i);
    expect(guidance).toMatch(/same source|per[- ]source/i);
    expect(guidance).toMatch(/(?:transcript|conversation|context)[^.]{0,140}(?:image|attach|file)|(?:image|attach|file)[^.]{0,140}(?:transcript|conversation|context)/i);
  });

  it("lists the actual validation steps in order and points to real single-test paths", () => {
    const steps = manifest.scripts.validate.split(/\s*&&\s*/);
    const commandNames = steps.map((step) => step.replace(/^npm (?:run )?/, ""));
    for (const command of commandNames) expect(manifest.scripts).toHaveProperty(command);
    const contributing = read("CONTRIBUTING.md");
    const list = [...section(contributing, /^The validation gate$/).matchAll(/^\d+\. `(npm (?:run )?[\w:-]+)`/gm)];
    const maintainer = read("CLAUDE.md");
    const testPaths = [...maintainer.matchAll(/\bvitest run (tests\/[\w./-]+\.test\.ts)/g)].map(([, path]) => path);
    expect(testPaths.length).toBeGreaterThan(0);
    const problems = testPaths.filter((path) => !existsSync(path));
    expect({ order: list.map(([, step]) => step), missingTests: problems }).toEqual({ order: steps, missingTests: [] });
    for (const doc of [section(readme, /^Development$/), section(contributing, /^Development setup$/), section(maintainer, /^Commands$/)]) {
      const line = doc.split("\n").find((row) => row.includes("npm run validate"));
      expect(line).toMatch(/golden.*lint.*tests?.*pack/i);
    }
  });

  it("describes what the real golden checker hashes: asset paths and file content, not the example tree", () => {
    const cwd = scratch();
    mkdirSync(join(cwd, "assets"));
    mkdirSync(join(cwd, "scripts"));
    const script = manifest.scripts["check:golden"].replace(/^node /, "");
    writeFileSync(join(cwd, script), read(script));
    const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", timeout: 3_000 });
    const asset = join(cwd, "assets", "reference.md");
    writeFileSync(asset, "guide");
    expect(run("--update")).toMatchObject({ status: 0 });
    writeFileSync(join(cwd, "example.drawio"), "outside the golden tree");
    expect(run()).toMatchObject({ status: 0, stdout: expect.stringMatching(/golden check OK/) });
    writeFileSync(asset, "edited guide");
    expect(run()).toMatchObject({ status: 1, stderr: expect.stringMatching(/bundled assets\/ changed/) });
    writeFileSync(asset, "guide");
    renameSync(asset, join(cwd, "assets", "same bytes.md"));
    expect(run()).toMatchObject({ status: 1, stderr: expect.stringMatching(/bundled assets\/ changed/) });
    const docs = prose(section(read("CLAUDE.md"), /^Commands$/));
    expect(docs).toMatch(/SHA-256/i);
    expect(docs).toMatch(/assets\//i);
    expect(docs).not.toMatch(/immutable golden agent example/i);
  });

  it("marks the old review checklist historical and links current eight-retry, no-approval guidance", () => {
    const old = read("docs/visual-review-implementation-tasks.md").split(/^## Goal/m, 1)[0];
    for (const guidance of [section(readme, /^The \/drawme Workflow$/), currentReview()]) {
      expect(prose(guidance)).toMatch(/\b(?:eight|8)\b[^.]{0,100}\bretr/i);
      expect(prose(guidance)).toMatch(/no human gate|never pause[^.]{0,100}approval|no approval pauses/i);
    }
    expect(old).toMatch(/historical|archived/i);
    expect(links(old)).toEqual(expect.arrayContaining([expect.stringMatching(/(?:reference\.md|src\/workflow\.ts|README\.md#the-drawme-workflow)/i)]));
  });
});
