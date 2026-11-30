import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inflateRawSync, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import drawme from "../src/index";
import { resolveBinary } from "../src/drawio";
import { makeMockPi, TINY_PNG } from "./fixtures";

const NATIVE_TIMEOUT = 120_000; // Several cases launch the desktop renderer more than once.
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const DISPLAY_ATTRS = { page: "1", pageScale: "1", pageWidth: "640", pageHeight: "480", background: "#182332", grid: "0" };
const PAGE_ATTRIBUTES = Object.entries(DISPLAY_ATTRS).map(([name, value]) => `${name}="${value}"`).join(" ");
const escapeAttr = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

function vertex(id: string, label: string, x: number, y: number, width: number, height: number, style = "", parent = "1") {
  return `<mxCell id="${id}" value="${label}" vertex="1" parent="${parent}" style="${escapeAttr(style)}"><mxGeometry x="${x}" y="${y}" width="${width}" height="${height}" as="geometry"/></mxCell>`;
}
function pair(label: string, { x = 270, wrapped = false, flow = false } = {}) {
  const a = vertex("a", label, 60, 60, 110, 50);
  return (wrapped ? `<object id="a" label="${label}">${a.replace(` id="a" value="${label}"`, "")}</object>` : a) +
    vertex("b", "Destination", x, 60, 110, 50) +
    `<mxCell id="edge-ab" edge="1" parent="1" source="a" target="b"${flow ? ' style="flowAnimation=1;"' : ""}><mxGeometry relative="1" as="geometry"/></mxCell>`;
}
function page(id: string, cells: string) {
  return `<diagram id="${id}" name="${id} sheet"><mxGraphModel ${PAGE_ATTRIBUTES}><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells}</root></mxGraphModel></diagram>`;
}
const graph = (...pages: string[]) => `<mxfile>${pages.join("")}</mxfile>`;
const parse = (xml: string) => new DOMParser().parseFromString(xml, "text/xml");
// Ignore pretty printing between tags in our uncompressed sibling fixture.
const compact = (node: Parameters<XMLSerializer["serializeToString"]>[0]) => new XMLSerializer().serializeToString(node).replace(/>\s+</g, "><");
const elements = (xml: ReturnType<typeof parse>, tag: string) => Array.from(xml.getElementsByTagName(tag));

function pageModel(xml: ReturnType<typeof parse>, index = 0) {
  if (xml.documentElement?.tagName === "mxGraphModel") return xml.documentElement;
  const diagram = elements(xml, "diagram")[index];
  expect(diagram, `diagram page ${index + 1}`).toBeDefined();
  return diagram.getElementsByTagName("mxGraphModel")[0] ?? parse(
    decodeURIComponent(inflateRawSync(Buffer.from(diagram.textContent!.trim(), "base64")).toString("utf8")),
  ).documentElement!;
}
type GraphElement = ReturnType<typeof pageModel>;
function cells(model: GraphElement) {
  const root = model.getElementsByTagName("root")[0];
  return Array.from(root.childNodes).filter((node) => node.nodeType === 1).map((node) => node as GraphElement);
}
function position(entry: GraphElement) {
  const box = entry.getElementsByTagName("mxGeometry")[0];
  return { x: Number(box.getAttribute("x")), y: Number(box.getAttribute("y")), w: Number(box.getAttribute("width")), h: Number(box.getAttribute("height")) };
}

function expectFittedMargins(model: GraphElement, nodeIds: (string | null | undefined)[], margin: number) {
  expect(model.getAttribute("page")).toBe("1");
  const shapes = nodeIds.map((id) => position(cells(model).find((entry) => entry.getAttribute("id") === id)!));
  expect(Math.min(...shapes.map(({ x }) => x))).toBeCloseTo(margin, 1);
  expect(Math.min(...shapes.map(({ y }) => y))).toBeCloseTo(margin, 1);
  expect(Number(model.getAttribute("pageWidth")) - Math.max(...shapes.map(({ x, w }) => x + w))).toBeCloseTo(margin, 0);
  expect(Number(model.getAttribute("pageHeight")) - Math.max(...shapes.map(({ y, h }) => y + h))).toBeCloseTo(margin, 0);
}

// Read bytes independently of DrawMe's PNG repair/inspection implementation. A
// valid PNG envelope alone says nothing about whether it is an editable export.
function png(bytes: Buffer) {
  expect(bytes.subarray(0, 8)).toEqual(PNG_SIGNATURE);
  const chunks: Partial<Record<string, Buffer[]>> = {};
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const size = bytes.readUInt32BE(offset);
    const kind = bytes.toString("ascii", offset + 4, offset + 8);
    const end = offset + 12 + size;
    expect(end, `complete ${kind} chunk`).toBeLessThanOrEqual(bytes.length);
    (chunks[kind] ??= []).push(bytes.subarray(offset + 8, end - 4));
    offset = end;
    if (kind === "IEND") break;
  }
  expect(chunks.IEND).toEqual([Buffer.alloc(0)]);
  expect(offset).toBe(bytes.length);
  const header = chunks.IHDR![0];
  return { chunks, header, width: header.readUInt32BE(0), height: header.readUInt32BE(4) };
}
function editablePayload({ chunks }: ReturnType<typeof png>) {
  const matches: string[] = [];
  for (const kind of ["tEXt", "zTXt", "iTXt"]) {
    for (const data of chunks[kind] ?? []) {
      const split = data.indexOf(0);
      if (split < 0) continue;
      const key = data.toString("latin1", 0, split);
      let text = data.subarray(split + 1);
      if (kind === "zTXt") text = inflateSync(text.subarray(1));
      if (kind === "iTXt") {
        const languageEnd = text.indexOf(0, 2);
        const translatedKeyEnd = text.indexOf(0, languageEnd + 1);
        const value = text.subarray(translatedKeyEnd + 1);
        text = text[0] === 1 ? inflateSync(value) : value;
      }
      let value = text.toString("utf8").trim();
      if (/^%3c/i.test(value)) value = decodeURIComponent(value);
      if (/^(mxGraphModel|mxfile)$/i.test(key) || /<(?:mxfile|mxGraphModel)\b/.test(value)) matches.push(value);
    }
  }
  return matches;
}

// Count the authored draft fill, not ID strings from the storyboard generator.
// Chromium raster output here is non-interlaced RGB(A), 8-bit per channel.
function countDraftPixels({ chunks, header, width, height }: ReturnType<typeof png>) {
  expect(header[8]).toBe(8);
  expect([2, 6]).toContain(header[9]);
  expect(header[12]).toBe(0);
  const channels = header[9] === 2 ? 3 : 4;
  const stride = width * channels;
  const scanlines = inflateSync(Buffer.concat(chunks.IDAT!));
  expect(scanlines).toHaveLength((stride + 1) * height);
  let above = Buffer.alloc(stride);
  let row = Buffer.alloc(stride);
  let pixels = 0;
  for (let start = 0; start < scanlines.length; start += stride + 1) {
    const filter = scanlines[start];
    if (filter > 4) throw new Error(`Unknown PNG scanline filter ${filter}`);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels] : 0;
      const b = above[i];
      const c = i >= channels ? above[i - channels] : 0;
      let predictor = filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : 0;
      if (filter === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[i] = scanlines[start + i + 1] + predictor;
    }
    for (let i = 0; i < stride; i += channels) {
      if (row[i] === 255 && row[i + 1] === 0 && row[i + 2] === 217 && (channels === 3 || row[i + 3] === 255)) pixels++;
    }
    [above, row] = [row, above];
  }
  return pixels;
}

function jpegSize(bytes: Buffer) {
  expect(bytes.readUInt16BE(0)).toBe(0xffd8);
  expect(bytes.readUInt16BE(bytes.length - 2)).toBe(0xffd9);
  // Baseline/extended/progressive JPEG frame headers carry real dimensions.
  for (let i = 2; i + 9 < bytes.length;) {
    expect(bytes[i++]).toBe(0xff);
    while (bytes[i] === 0xff) i++;
    const marker = bytes[i++];
    if ([0xc0, 0xc1, 0xc2].includes(marker)) return { width: bytes.readUInt16BE(i + 5), height: bytes.readUInt16BE(i + 3) };
    if (marker === 0xda) break;
    i += bytes.readUInt16BE(i);
  }
  throw new Error("JPEG has no supported start-of-frame marker");
}

function meetsVersion(version: string | undefined, floor: number[]) {
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  const parts = version.split(".").map(Number);
  const difference = parts.findIndex((part, i) => part !== floor[i]);
  return difference < 0 || parts[difference] > floor[difference];
}

async function inWorkspace(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "drawme-native-artifacts-"));
  try { await run(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
function registerTools(cwd: string) {
  const { pi, tools } = makeMockPi();
  drawme(pi as never);
  let id = 0;
  return (tool: string, params: object) => tools.get(tool)!.execute(`native-${++id}`, params, undefined, undefined, { cwd, model: { input: ["text", "image"] } });
}
type ToolResult = Awaited<ReturnType<ReturnType<typeof registerTools>>>;
function receipt(result: ToolResult, details: object) {
  const text = result.content[0];
  expect(result.details, text?.type === "text" ? text.text : "missing tool result text").toMatchObject(details);
}
async function artifact(path: string) {
  expect((await lstat(path)).isFile(), `${path} is a regular file`).toBe(true);
  return readFile(path);
}

function responsiveUrls(srcset: string): string[] {
  // The URL is the first non-space token, so the comma in a data URI isn't a separator.
  const urls: string[] = [];
  let rest = srcset.replace(/^[\s,]+/, "");
  while (rest) {
    const [url] = rest.split(/\s/, 1);
    urls.push(url.replace(/,+$/, ""));
    const descriptors = rest.slice(url.length);
    const separator = descriptors.indexOf(",");
    rest = (url.endsWith(",") ? descriptors : separator < 0 ? "" : descriptors.slice(separator + 1)).replace(/^[\s,]+/, "");
  }
  return urls;
}

function assertStandaloneLogo(svg: string) {
  const imageTags = ["image", "img", "source"];
  const refs = elements(parse(svg), "*").filter(({ localName }) => imageTags.includes(localName ?? "")).flatMap((element) => [
    element.getAttribute("href")?.trim(),
    element.getAttributeNS("http://www.w3.org/1999/xlink", "href")?.trim(),
    element.getAttribute("src")?.trim(),
    ...responsiveUrls(element.getAttribute("srcset") ?? ""),
  ].filter((value): value is string => !!value));
  const external = refs.filter((ref) => !/^(data:|#)/i.test(ref));
  expect(external, "standalone SVG retains an external image reference").toEqual([]);
  expect(refs.some((ref) => /^data:image\/png[;,]/i.test(ref)), "no embedded PNG logo in the copied SVG").toBe(true);
}

it.each(["img", "source"])("isolated logo check rejects a local responsive candidate on <%s>", (tag) => {
  const data = `data:image/png;base64,${TINY_PNG}`;
  const svg = (candidate: string) => `<svg xmlns="http://www.w3.org/2000/svg"><foreignObject>
    <picture xmlns="http://www.w3.org/1999/xhtml"><img src="${data}"/><${tag} srcset="${data} 1x, ${candidate} 2x"/></picture>
  </foreignObject></svg>`;
  expect(() => assertStandaloneLogo(svg(data))).not.toThrow();
  expect(() => assertStandaloneLogo(svg("missing-logo.png"))).toThrow(/retains an external image reference/);
});

// Skip only for unavailable native capability (normal on CI). With the audited
// stock CLI the merged verification must execute, not skip, all of these cases.
const cli = await resolveBinary();
describe("stock draw.io artifact contracts", () => {
  const available = cli.available;
  const indexed = available && meetsVersion(cli.version, [32, 4, 1]);
  const featureVersion = available && meetsVersion(cli.version, [30, 2, 4]);
  const nativeReason = "native draw.io discovery unavailable";
  const indexReason = available ? "explicit pages need draw.io 32.4.1+" : nativeReason;
  const native = (name: string, run: (dir: string) => Promise<void>, enabled = available, reason = nativeReason) =>
    it.skipIf(!enabled)(enabled ? name : `${name} [${reason}]`, () => inWorkspace(run), NATIVE_TIMEOUT);

  native("final PNG metadata recovers the actual editable graph", async (dir) => {
    const input = join(dir, "editable.drawio");
    const output = join(dir, "editable.drawio.png");
    await writeFile(input, graph(page("editable", pair("StartEditable"))));
    const result = await registerTools(dir)("drawio_export", { input, output, mode: "final", format: "png" });
    receipt(result, { output, format: "png", embed: true, imageAttached: false });
    const payload = editablePayload(png(await artifact(output)));
    expect(payload, "final PNG has no embedded editable diagram; a valid PNG signature and IEND are not sufficient").toHaveLength(1);
    const byId = Object.fromEntries(cells(pageModel(parse(payload[0]))).map((entry) => [entry.getAttribute("id"), entry]));
    expect(Object.keys(byId).sort()).toEqual(["0", "1", "a", "b", "edge-ab"]);
    expect(byId.a.getAttribute("value")).toBe("StartEditable");
    expect(byId.b.getAttribute("value")).toBe("Destination");
    expect([byId["edge-ab"].getAttribute("source"), byId["edge-ab"].getAttribute("target")]).toEqual(["a", "b"]);
  });

  for (const [scenario, w, h, width] of [["landscape", 900, 600], ["portrait", 600, 800], ["explicit oversized", 900, 600, 2400]] as const) {
    const name = width ? "oversized preview is safely bounded or refused before publication" : `${scenario} preview fits both review axes without editable XML`;
    native(name, async (dir) => {
      const input = join(dir, "review.drawio");
      const output = join(dir, "review.preview.png");
      await writeFile(input, graph(page("review", vertex("shape", "Preview", 0, 0, w, h))));
      const result = await registerTools(dir)("drawio_export", { input, output, mode: "preview", embed: true, border: 0, width });
      const reply = result.content[0];
      if (width && reply?.type === "text" && reply.text.startsWith("Export failed:")) {
        expect(result.content).toHaveLength(1);
        expect(reply.text).toMatch(/width|dimensions?|limit|budget|size|2000/i);
        await expect(lstat(output)).rejects.toMatchObject({ code: "ENOENT" });
        return;
      }
      receipt(result, { output, format: "png", embed: false, imageAttached: true });
      const image = result.content.find((block) => block.type === "image");
      expect(image?.mimeType).toBe("image/png");
      const attached = Buffer.from(image!.data, "base64");
      expect(attached.equals(await artifact(output)), "attachment must use the exact exported bytes").toBe(true);
      const rendered = png(attached);
      expect(editablePayload(rendered)).toEqual([]);
      expect(rendered.width / rendered.height).toBeCloseTo(w / h, 2);
      expect(Math.max(rendered.width, rendered.height)).toBeLessThanOrEqual(2000);
    });
  }

  native("final scale 2 stays within six million real pixels without stretching", async (dir) => {
    const input = join(dir, "large.drawio");
    const output = join(dir, "large.png");
    await writeFile(input, graph(page("large", vertex("shape", "Large", 0, 0, 2500, 1800))));
    const result = await registerTools(dir)("drawio_export", { input, output, format: "png", scale: 2, border: 0, embed: false });
    receipt(result, { output, format: "png", embed: false });
    const { width, height } = png(await artifact(output));
    expect(width).toBeGreaterThan(2500);
    expect(width * height).toBeLessThanOrEqual(6_000_000);
    expect(width / height).toBeCloseTo(2500 / 1800, 2);
  });

  native("SVG width 500 has margins added and PDF retains the finite authored print page", async (dir) => {
    const input = join(dir, "paper.drawio");
    const svgPath = join(dir, "paper.svg");
    const pdfPath = join(dir, "paper.pdf");
    // Deliberately much smaller than the authored page, so cropping is detectable.
    await writeFile(input, graph(page("paper", vertex("shape", "TinyPrintContent", 60, 60, 120, 45))));
    const execute = registerTools(dir);
    receipt(await execute("drawio_export", { input, output: svgPath, format: "svg", width: 500, border: 40, embed: false }), { output: svgPath, format: "svg" });
    const svg = parse((await artifact(svgPath)).toString("utf8")).documentElement!;
    expect(svg.localName).toBe("svg");
    expect(Math.abs(Number.parseFloat(svg.getAttribute("width")!) - 580)).toBeLessThanOrEqual(2);
    const viewBox = svg.getAttribute("viewBox")!.trim().split(/\s+/).map(Number);
    expect(Math.abs(viewBox[2] - 580)).toBeLessThanOrEqual(2);

    receipt(await execute("drawio_export", { input, output: pdfPath, format: "pdf", embed: false }), { output: pdfPath, format: "pdf" });
    const pdf = (await artifact(pdfPath)).toString("latin1");
    expect(pdf).toMatch(/^%PDF-/);
    expect(pdf.trimEnd()).toMatch(/%%EOF$/);
    const mediaBox = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(pdf);
    expect(mediaBox, "PDF has a page MediaBox").not.toBeNull();
    const [left, bottom, right, top] = mediaBox!.slice(1).map(Number);
    // Draw.io print units are 100/in, not CSS 96/in. PDF is 72 pt/in.
    expect(Math.abs(right - left - 640 * 72 / 100)).toBeLessThanOrEqual(2);
    expect(Math.abs(top - bottom - 480 * 72 / 100)).toBeLessThanOrEqual(2);
  });

  native("a valid JPG receipt is unembedded and the file is a real JPEG", async (dir) => {
    const input = join(dir, "photo.drawio");
    const output = join(dir, "photo.jpeg");
    await writeFile(input, graph(page("photo", vertex("photo", "JPEG", 0, 0, 300, 150))));
    const result = await registerTools(dir)("drawio_export", { input, output, format: "jpg", border: 0 });
    receipt(result, { output, format: "jpg", embed: false, imageAttached: false });
    const { width, height } = jpegSize(await artifact(output));
    expect(width / height).toBeCloseTo(2, 1);
  });

  native("conflicting suffix, editable JPG and PDF directory requests do not publish artifacts", async (dir) => {
    const input = join(dir, "bad-options.drawio");
    await writeFile(input, graph(page("source", pair("BadOptions"))));
    const execute = registerTools(dir);
    const wrongSuffix = join(dir, "requested-png.svg");
    const editableJpg = join(dir, "editable.jpg");
    const directory = join(dir, "directory.pdf");
    await mkdir(directory);
    for (const [output, format, embed, error] of [
      [wrongSuffix, "png", false, /suffix|extension|format/i],
      [editableJpg, "jpg", true, /embed|editable/i],
      [directory, "pdf", false, /directory|regular file/i],
    ] as const) {
      const result = await execute("drawio_export", { input, output, format, embed });
      expect.soft(result.content[0], output).toMatchObject({ type: "text", text: expect.stringMatching(/^Export failed:/) });
      expect.soft(result.details, output).toMatchObject({ error: expect.stringMatching(error) });
    }
    await expect.soft(lstat(wrongSuffix)).rejects.toMatchObject({ code: "ENOENT" });
    await expect.soft(lstat(editableJpg)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(directory)).toEqual([]);
  });

  native("page indices 1 and 2 render their own labels and invalid indices leave prior bytes alone", async (dir) => {
    const input = join(dir, "two-pages.drawio");
    const labels = ["FirstPageIdentity", "SecondPageIdentity"];
    await writeFile(input, graph(...labels.map((label) => page(label, pair(label)))));
    const execute = registerTools(dir);
    const outputs = [];
    for (const pageIndex of [1, 2]) {
      const output = join(dir, `page-${pageIndex}.svg`);
      receipt(await execute("drawio_export", { input, output, pageIndex, format: "svg", embed: false }), { output, format: "svg" });
      const svg = await artifact(output);
      const renderedText = parse(svg.toString("utf8")).documentElement!.textContent;
      expect(renderedText).toContain(labels[pageIndex - 1]);
      expect(renderedText).not.toContain(labels[2 - pageIndex]);
      outputs.push(svg);
    }
    const output = join(dir, "page-2.svg");
    for (const pageIndex of [0, 1.9, 3]) {
      await writeFile(output, outputs[1]);
      const result = await execute("drawio_export", { input, output, pageIndex, format: "svg", embed: false });
      expect.soft(result.details, `pageIndex=${pageIndex}`).toMatchObject({ error: expect.stringMatching(/page/i) });
      expect.soft((await artifact(output)).equals(outputs[1]), `invalid pageIndex=${pageIndex} changed the artifact`).toBe(true);
    }
  }, indexed, indexReason);

  native("Mermaid produces an editable graph that can actually fit to the requested finite margins", async (dir) => {
    const output = join(dir, "converted.drawio");
    const execute = registerTools(dir);
    receipt(await execute("drawio_from_mermaid", { mermaid: "flowchart LR\n A[StartNode] --> B[EndNode]", output }), { output });
    const readModel = async () => pageModel(parse((await artifact(output)).toString("utf8")));
    const imported = await readModel();
    const entries = cells(imported);
    const nodeIds = ["StartNode", "EndNode"].map((label) => entries.find((entry) =>
      (entry.getAttribute("value") ?? entry.getAttribute("label"))?.includes(label))?.getAttribute("id"));
    expect(nodeIds.every(Boolean), "conversion preserves both node labels").toBe(true);
    const connection = (model: GraphElement) => {
      const edge = Array.from(model.getElementsByTagName("mxCell")).find((cell) => cell.getAttribute("edge") === "1");
      return [edge?.getAttribute("source"), edge?.getAttribute("target")];
    };
    expect(connection(imported)).toEqual(nodeIds);
    const margin = 31;
    receipt(await execute("drawio_fit_canvas", { input: output, margin }), { output, pages: [{ status: "fitted" }] });
    const model = await readModel();
    expect(connection(model)).toEqual(nodeIds);
    expectFittedMargins(model, nodeIds, margin);
  }, featureVersion && !!cli.supportsMermaid, available ? "Mermaid needs a capable draw.io 30.2.4+" : nativeReason);

  native("native layout preserves the authored graph and sibling page, then the delivered layout can be fitted", async (dir) => {
    const input = join(dir, "overlap.drawio");
    const output = join(dir, "laid-out.drawio");
    const original = graph(page("authored", pair("Overlap", { x: 60, wrapped: true })), page("untouched", pair("SiblingSentinel")));
    await writeFile(input, original);
    const execute = registerTools(dir);
    receipt(await execute("drawio_layout", { input, output, preset: "horizontalFlow" }), { output, preset: "horizontalFlow" });
    expect(await readFile(input, "utf8")).toBe(original);
    const parsed = parse((await artifact(output)).toString("utf8"));
    const model = pageModel(parsed);
    const byId = Object.fromEntries(cells(model).map((entry) => [entry.getAttribute("id"), entry]));
    expect(Object.keys(byId).sort()).toEqual(["0", "1", "a", "b", "edge-ab"]);
    expect([byId["edge-ab"].getAttribute("source"), byId["edge-ab"].getAttribute("target")]).toEqual(["a", "b"]);
    const a = position(byId.a);
    const b = position(byId.b);
    expect(b.x - a.x, "ELK should separate the formerly overlapping horizontal nodes").toBeGreaterThanOrEqual(a.w);
    expect.soft(byId.a.getAttribute("label")).toBe("Overlap");
    const [first, second] = elements(parsed, "diagram");
    expect.soft([first?.getAttribute("id"), first?.getAttribute("name")]).toEqual(["authored", "authored sheet"]);
    expect.soft(Object.fromEntries(Object.keys(DISPLAY_ATTRS).map((key) => [key, model.getAttribute(key)]))).toEqual(DISPLAY_ATTRS);
    expect(second && compact(second)).toBe(compact(elements(parse(original), "diagram")[1]));

    const margin = 31;
    receipt(await execute("drawio_fit_canvas", { input: output, margin }), {
      output, pages: [{ page: "authored sheet", status: "fitted" }, expect.anything()],
    });
    const fitted = pageModel(parse((await artifact(output)).toString("utf8")));
    expect(fitted.getAttribute("background")).toBe(DISPLAY_ATTRS.background);
    expectFittedMargins(fitted, ["a", "b"], margin);
  }, featureVersion && !!cli.supportsLayout, available ? "layout needs a capable draw.io 30.2.4+" : nativeReason);

  native("storyboard omits hidden draft pixels, renders the visible control, and retains both boards", async (dir) => {
    const input = join(dir, "draft.drawio");
    const draft = vertex("draft", "", 160, 165, 100, 60, "fillColor=#ff00d9;strokeColor=none;", "draft-layer");
    function draftPage(id: string, hidden: boolean) {
      return page(id, pair(hidden ? "AnimateHidden" : "AnimateVisible") + `<mxCell id="draft-layer" parent="0" visible="${hidden ? 0 : 1}"/>` + draft);
    }
    await writeFile(input, graph(draftPage("hidden", true), draftPage("visible", false)));
    const execute = registerTools(dir);
    async function animate(index: number, svgIndex = index) {
      const output = join(dir, `draft.${svgIndex}.svg`);
      const result = await execute("drawio_animate", { input, output, pageIndex: index, steps: [{ effect: "fadeIn", cells: ["a"] }] });
      receipt(result, { output, storyboard: expect.any(String) });
      const { storyboard } = result.details as { storyboard: string };
      const bytes = await artifact(storyboard);
      const board = png(bytes);
      expect(editablePayload(board)).toEqual([]);
      return { storyboard, bytes, pixels: countDraftPixels(board) };
    }
    const hidden = await animate(1);
    const visible = await animate(2);
    expect.soft(hidden.pixels, "hidden draft fill leaked into the storyboard pixels").toBe(0);
    expect.soft(visible.pixels, "visible control did not render the draft fill").toBeGreaterThan(100);
    expect.soft((await artifact(hidden.storyboard)).equals(hidden.bytes), "second board changed the earlier artifact bytes").toBe(true);
    const otherOutput = await animate(1, 2); // Shares a page with the first and an SVG path with the second.
    expect.soft(new Set([hidden.storyboard, visible.storyboard, otherOutput.storyboard]).size).toBe(3);
    for (const board of [hidden, visible]) expect((await artifact(board.storyboard)).equals(board.bytes)).toBe(true);
  }, indexed, indexReason);

  for (const [kind, name] of [
    ["embedded", "standalone animation retains a pre-embedded logo"],
    ["direct", "standalone animation resolves a local logo or explicitly refuses publication"],
    ["responsive", "standalone animation resolves a local responsive logo or explicitly refuses publication"],
  ] as const) {
    native(name, async (dir) => {
      const input = join(dir, "logo.drawio");
      const output = join(dir, "logo.svg");
      const logo = join(dir, "local-logo.png");
      const local = kind !== "embedded";
      if (local) await writeFile(logo, Buffer.from(TINY_PNG, "base64"));
      const url = pathToFileURL(logo).href;
      const data = `data:image/png;base64,${TINY_PNG}`;
      const logoCell = kind === "responsive"
        ? vertex("logo", escapeAttr(`<img src="${data}" srcset="${data} 1x, ${url} 2x"/>`), 60, 140, 150, 100, "html=1;")
        : vertex("logo", "", 60, 140, 50, 50, `shape=image;image=${kind === "direct" ? url : `data:image/png,${TINY_PNG}`};`);
      await writeFile(input, graph(page("logo", pair("AnimatedLogo", { flow: true }) + logoCell)));
      const result = await registerTools(dir)("drawio_export", { input, output, animated: true, embed: false });
      if (local && result.content[0]?.type === "text" && result.content[0].text.startsWith("Export failed:")) {
        expect(result.content[0].text).toMatch(/(?:embed|replace).*image|image.*(?:embed|replace)/i);
        await expect(lstat(output)).rejects.toMatchObject({ code: "ENOENT" });
        return;
      }
      receipt(result, { output, format: "svg", animation: { verified: true, connectorFlows: 1 } });
      const isolated = join(dir, "isolated");
      await mkdir(isolated);
      const copy = join(isolated, "logo.svg");
      await copyFile(output, copy);
      if (local) await rm(logo);
      await expect(lstat(logo)).rejects.toMatchObject({ code: "ENOENT" });
      assertStandaloneLogo((await artifact(copy)).toString("utf8"));
    });
  }
});
