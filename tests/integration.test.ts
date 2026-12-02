/** End-to-end checks at the Pi registration boundary using controlled renderer fixtures. */
import { isolateRendererDiscovery, makePortableCli, renderImage } from "./portable-cli";
import { afterEach, describe, it, expect, vi } from "vitest";
import { writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createReadTool, createWriteTool } from "@earendil-works/pi-coding-agent";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import drawme from "../src/index";
import { AUTOMATIC_CORRECTION_LIMIT } from "../src/workflow";
import { makeMockPi, SAMPLE_DIAGRAM, textOf, TINY_PNG, withTempDir } from "./fixtures";

const FAKE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100px" height="50px" viewBox="0 0 100 50"/>';
const VISION_MODEL = { input: ["text", "image"] };
const TEXT_ONLY_MODEL = { input: ["text"] };
const pngImage = { type: "image", mimeType: "image/png", data: TINY_PNG };
const operativeText = (message: string) => message.split(/^# Packaged references\b/m, 1)[0].replace(/[`*]/g, "");

afterEach(() => vi.unstubAllEnvs());

function register() {
  const mock = makeMockPi();
  const send = vi.spyOn(mock.pi, "sendUserMessage");
  drawme(mock.pi as never);
  return { ...mock, send };
}

const withRegistered = <T>(use: (dir: string, mock: ReturnType<typeof register>) => Promise<T>) =>
  withTempDir("drawme registered ", (dir) => use(dir, register()));

const withPreview = <T>(use: (dir: string, input: string, execute: ReturnType<typeof previewTool>) => Promise<T>) =>
  withRegistered(async (dir, { tools }) => {
    const input = join(dir, "sample.drawio");
    const binary = await makePortableCli(dir, { render: renderImage(FAKE_SVG) });
    await writeFile(input, SAMPLE_DIAGRAM);
    vi.stubEnv("DRAWME_DRAWIO_BINARY", binary);
    return use(dir, input, previewTool(dir, tools));
  });

function previewTool(cwd: string, tools: ReturnType<typeof register>["tools"]) {
  const tool = tools.get("drawio_export")!;
  return (id: string, params: object, model?: { input: string[] }) =>
    tool.execute(id, params, undefined, undefined, { cwd, model });
}

describe("extension registration", () => {
  it("registers all tools and commands without throwing", () => {
    const { tools, commands } = register();
    expect([...tools.keys()].sort()).toEqual([
      "drawio_animate", "drawio_check", "drawio_explain", "drawio_export", "drawio_fit_canvas",
      "drawio_from_mermaid", "drawio_layout", "drawio_open", "drawio_shapesearch", "drawio_validate",
    ]);
    expect([...commands.keys()].sort()).toEqual(["drawme", "drawme-check", "drawme-export"]);
  });

  it("/drawme injects the gated multi-pass, fully autonomous workflow", () => withRegistered(async (dir, { commands, sent }) => {
    vi.stubEnv("DRAWME_DRAWIO_BINARY", await makePortableCli(dir));
    await commands.get("drawme")!.handler("a flowchart of login", { cwd: dir });
    expect(sent).toHaveLength(1);
    const workflow = sent[0];
    expect(workflow).toContain("a flowchart of login");
    const passes = [
      "Pass 1 — fit and sizing", "Pass 2 — element placement", "Pass 3 — connections", "Pass 4 — typography, semantics, and regression",
    ];
    const order = passes.map((pass) => workflow.indexOf(pass));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));

    for (const instruction of [
      // Each pass answers its questions explicitly and gates the next one.
      "does the diagram fit its page, and does the canvas or any element need resizing?",
      "is every element positioned correctly, and is there a visibly better arrangement?",
      "anchored to the middle of the element side it faces wherever possible?",
      "re-pin an exit or entry to the suggested facing side",
      "Do not start the next pass until every finding of the current one is verified",
      "every pass must be complete before final export", "structured critique",
      // The critique narrows problems to cells and verifies fixes visually.
      "Read every label word for word", "Trace every edge from source to target", "numbered ledger",
      "what is visibly wrong and where in the image", "**fixed**", "**not fixed**", "**regressed**",
      "Never mark a finding fixed because the XML changed",
      // Multi-page files are reviewed and exported page by page.
      "for a multi-page file, export one preview per page with `pageIndex`",
      "export each page with `pageIndex` and a distinct `output`",
      "states whether the preview image is attached", "Image attached", "Image NOT attached",
      "rendered inspection was skipped",
      "call `drawio_validate` immediately after authoring and after every later XML edit",
      // Canvas fitting and motion still use the same staged workflow.
      "drawio_fit_canvas", "do NOT fix page dimensions up front", "never shrink or squeeze elements",
      "plan an animated SVG", "persistent connector flow", "portable page sequence",
      "the PNG preview is intentionally static", "`animated: true`", "`Animation verified`",
      "static PNG fallback", "`drawio_animate`", "storyboard frame by frame",
      // The style reference is pre-loaded and review is fully autonomous.
      "Pick one style preset", "## Reference: style presets", "## Light (default)",
      "Never choose Dark or Multi-color on your own", `allow at most ${AUTOMATIC_CORRECTION_LIMIT} correction retries`,
      "fully autonomous", "never pause to ask for approval",
      "<name>.review-fit.png", "<name>.review-layout.png", "<name>.review-connectors.png", "<name>.review.png",
      // The CLI check and topic references are embedded; troubleshooting stays on demand.
      "report failures as a text result", "CLI status (already checked",
      "# Packaged references (pre-loaded — do not re-read these files)",
      "## Reference: diagram types (pre-loaded from", "## Reference: XML authoring (pre-loaded from",
      "troubleshooting.md` (the one reference kept on-demand)",
    ]) expect(workflow).toContain(instruction);
    expect(workflow).not.toMatch(/approval before|explicit user approval|wait for approval|agent/i);
    // Preloaded advice must not require a second read. Project source and missing advice are different.
    expect(operativeText(workflow)).not.toMatch(/(?:^|[.!?] +|— +|\n)(?:before starting,? |first |then )?read\s+(?:the )?(?:(?:pre-?loaded|bundled|packaged)\s+references?\b|\S*(?:diagram-types|xml-authoring|style-presets|mermaid-authoring)\.md\b)/im);
    expect(workflow).toMatch(/(?:cannot|can.t) view images|image (?:support|capability)/i);
    expect.soft(/(?:auto-rout|unchecked rout)/i.test(workflow), "workflow distinguishes unchecked routes").toBe(true);
    expect.soft(/(?:process[- ]local|(?:current|running|same) (?:Pi )?process)/i.test(workflow), "workflow describes process-local preview tracking").toBe(true);
    expect(workflow.includes("only the latest review image remains"), "workflow must not promise on-disk retention").toBe(false);
  }));

  it("drawio_validate tool reports a clean sample", () => withRegistered(async (dir, { tools }) => {
    const file = join(dir, "s.drawio");
    await writeFile(file, SAMPLE_DIAGRAM);
    const res = await tools.get("drawio_validate")!.execute("t", { input: file }, undefined, undefined, { cwd: dir });
    const text = textOf(res.content[0]);
    for (const line of ["Errors (0):", "Actionable warnings (0):", "Informational observations (1):", "Readability score: 0", "anchors=0", "0 error(s), 0 unresolved warning(s)"]) {
      expect(text).toContain(line);
    }
  }));

  it("drawio_shapesearch tool returns official style strings", async () => {
    const { tools } = register();
    const res = await tools.get("drawio_shapesearch")!.execute("t", { query: "rectangle", limit: 1 });
    expect(textOf(res.content[0])).toContain("Rectangle");
  });

  it("drawio_explain tool describes a sample as Markdown", () => withRegistered(async (dir, { tools }) => {
    const file = join(dir, "s.drawio");
    await writeFile(file, SAMPLE_DIAGRAM);
    const res = await tools.get("drawio_explain")!.execute("t", { input: file }, undefined, undefined, { cwd: dir });
    expect(textOf(res.content[0])).toContain("### Components");
    expect(textOf(res.content[0])).toContain("### Relations");
  }));

  it("reports tool failures and empty search results as text", () => withRegistered(async (dir, { tools }) => {
    vi.stubEnv("DRAWME_DRAWIO_BINARY", await makePortableCli(dir));
    const missing = join(dir, "file-that-does-not-exist.drawio");
    for (const [name, params, expected] of [
      ["drawio_check", {}, "draw.io"],
      ["drawio_export", { input: missing }, "Export failed: input file not found"],
      ["drawio_from_mermaid", {}, "Mermaid conversion failed:"],
      ["drawio_layout", { input: missing, preset: "invalid" }, "Layout failed: unknown layout preset"],
      ["drawio_fit_canvas", { input: missing }, "Fit canvas failed:"],
      ["drawio_shapesearch", { query: "no-such-shape-xyz" }, "No shapes matched"],
      ["drawio_explain", { input: missing }, "Explain failed:"],
      ["drawio_animate", { input: missing }, "Animate failed: input file not found"],
      ["drawio_open", { path: missing }, "Open failed: file not found"],
    ] as const) {
      const res = await tools.get(name)!.execute("t", params, undefined, undefined, { cwd: dir });
      expect(res.content, name).toEqual([{ type: "text", text: expect.stringContaining(expected) }]);
    }
  }));

  it("handles command usage and failure notifications", () => withRegistered(async (dir, { commands }) => {
    vi.stubEnv("DRAWME_DRAWIO_BINARY", await makePortableCli(dir));
    const notifications: { message: string; level: string }[] = [];
    const ctx = { cwd: dir, ui: { notify: (message: string, level: string) => notifications.push({ message, level }) } };
    await commands.get("drawme")!.handler("   ", ctx);
    await commands.get("drawme-check")!.handler("", ctx);
    await commands.get("drawme-export")!.handler("", ctx);
    await commands.get("drawme-export")!.handler("missing.drawio", ctx);
    expect(notifications.some((n) => n.message.startsWith("Usage: /drawme ") && n.level === "info")).toBe(true);
    expect(notifications.some((n) => n.message.startsWith("draw.io "))).toBe(true);
    expect(notifications.some((n) => n.message.startsWith("Usage: /drawme-export "))).toBe(true);
    expect(notifications.some((n) => n.message.startsWith("Export failed:") && n.level === "error")).toBe(true);
  }));
});

const orderQuestion = "What happens when Place order submits a request in the implementation? Trace ui.ts through route.ts to storage.";
const diagram = "order.drawio";

async function deliveredWorkflow(dir: string, { commands, send, sent }: ReturnType<typeof register>, question: string) {
  await commands.get("drawme")!.handler(question, { cwd: dir });
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(question), { deliverAs: "followUp" });
  // Appended advice (and even the question itself) must not satisfy tests of operative instructions.
  const active = operativeText(sent[0]);
  const status = active.search(/^\d+\.\s+CLI status\b/m);
  const author = active.search(/^\d+\.\s+(?:Author(?:ing)?|Draw|Create)\b/m);
  expect(status, "CLI status before planning").toBeGreaterThanOrEqual(0);
  expect(author, "authoring after planning").toBeGreaterThan(status);
  return { plan: active.slice(status, author), review: active.slice(author) };
}

function instructions(text: string, checks: [string, RegExp][]) {
  const normalized = text.replace(/\s+/g, " ");
  for (const [label, pattern] of checks) expect.soft(pattern.test(normalized), label).toBe(true);
}

async function seedOrder(dir: string, operation = "insertOrder", withStore = true) {
  const files = {
    "ui.ts": `export const action = "Place order";
export async function placeOrder(itemId: string) {
  const response = await fetch("/orders", { method: "POST", body: JSON.stringify({ itemId }) });
  return response.status === 201 ? "Receipt" : "Try again";
}`,
    "route.ts": `import { insertOrder, saveOrder } from "./store";
export function postOrder(itemId: string) {
  const orderId = ${operation}(itemId);
  return { status: 201, body: { orderId } };
}`,
    "store.ts": `declare const orders: { insert: (row: { itemId: string }) => { id: string } };
export function insertOrder(itemId: string) { return orders.insert({ itemId }).id; }
export function saveOrder(itemId: string) { return orders.insert({ itemId }).id; }`,
    "schema.sql": `CREATE TABLE items (id TEXT PRIMARY KEY);
CREATE TABLE orders (id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES items(id));`,
    "compose.yaml": `services:
  orders-api:
    image: orders-api
    command: ["orders-api", "route.ts#postOrder"]
    environment:
      ORDERS_DB_HOST: orders-db
  orders-db:
    image: postgres`,
  };
  await Promise.all(Object.entries(files).filter(([name]) => withStore || name !== "store.ts")
    .map(([name, text]) => writeFile(join(dir, name), `${text}\n`)));
}

function observedFileTools(dir: string) {
  const read = createReadTool(dir);
  const write = createWriteTool(dir);
  const events: string[] = [];
  return {
    events,
    async read(path: string) {
      events.push(`read:${path}`);
      const { content: [first] } = await read.execute(`read:${path}`, { path });
      if (first?.type !== "text") throw new Error(`Expected readable text from ${path}`);
      return first.text;
    },
    async write(path: string, content: string) {
      events.push(`write:${path}`);
      await write.execute(`write:${path}`, { path, content });
    },
  };
}

const fixtureRequest = (ui: string) => {
  const [, endpoint, method] = /fetch\("(\/[\w/]+)", \{ method: "([A-Z]+)"/.exec(ui)!;
  return `${method} ${endpoint}`;
};

// A small acting author, not a model, source parser, or rendering engine. Labels come from the tool results.
function orderSequence(request: string, storeCall?: string) {
  const participants = ["Order UI", "Order route", ...(storeCall ? ["Order store"] : [])];
  const lifelines = participants.map((label, i) => `<mxCell id="participant-${i}" value="${label}" vertex="1" parent="1" style="shape=umlLifeline;perimeter=lifelinePerimeter;">
  <mxGeometry x="${40 + 300 * i}" y="40" width="120" height="220" as="geometry"/></mxCell>`);
  const message = (from: number, to: number, label: string, row: number) => `<mxCell id="message-${from}" value="${label}" edge="1" parent="1" source="participant-${from}" target="participant-${to}"
  style="endArrow=block;verticalAlign=bottom;exitX=0.5;entryX=0.5;exitY=${row};entryY=${row};exitPerimeter=0;entryPerimeter=0;"><mxGeometry relative="1" as="geometry"/></mxCell>`;
  return `<mxfile><diagram name="Order request"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
  ${lifelines.join("\n")}${message(0, 1, request, 0.35)}${storeCall ? message(1, 2, storeCall, 0.65) : ""}
</root></mxGraphModel></diagram></mxfile>`;
}

async function writeOrderSequence(files: ReturnType<typeof observedFileTools>) {
  const request = fixtureRequest(await files.read("ui.ts"));
  const route = await files.read("route.ts");
  const store = await files.read("store.ts");
  const [, operation, data] = /export function postOrder\(\w+: string\) \{\s*const orderId = (\w+)\((\w+)\);/.exec(route)!;
  expect(store).toContain(`function ${operation}(${data}: string) { return orders.insert({ ${data} }).id; }`);
  await files.write(diagram, orderSequence(request, `${operation}(${data})`));
}

const sessionTools = (dir: string, { tools }: ReturnType<typeof register>) => (name: string, options: object = {}) =>
  tools.get(name)!.execute(`offline-${name}`, options, undefined, undefined, { cwd: dir, model: TEXT_ONLY_MODEL });

async function fitAndValidate(tool: ReturnType<typeof sessionTools>, dir: string, input = diagram) {
  const validate = async () => expect((await tool("drawio_validate", { input })).details).toMatchObject({ complete: true, errors: [] });
  await validate();
  const fit = await tool("drawio_fit_canvas", { input });
  expect(textOf(fit.content[0])).toContain(`Wrote ${join(dir, input)}`);
  await validate();
}

const sequenceCells = (xml: string) => {
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const cells = Array.from(doc.getElementsByTagName("mxCell"));
  const edges = cells.filter((cell) => cell.getAttribute("edge") === "1");
  const endpoint = (id: string | null) => cells.find((cell) => cell.getAttribute("id") === id)?.getAttribute("value");
  return { doc, cells, edges, relations: edges.map((edge) => [endpoint(edge.getAttribute("source")), edge.getAttribute("value"), endpoint(edge.getAttribute("target"))]) };
};

const usePortableRenderer = async (dir: string) => vi.stubEnv("DRAWME_DRAWIO_BINARY", await makePortableCli(dir, { render: renderImage(FAKE_SVG) }));

async function exportOrder(tool: ReturnType<typeof sessionTools>, dir: string) {
  const output = join(dir, "order.svg");
  const result = await tool("drawio_export", { input: diagram, output: "order.svg", format: "svg", mode: "final" });
  expect(textOf(result.content[0])).toContain(`Exported ${output}`);
  expect(result.details).toMatchObject({ output, mode: "final", imageAttached: false });
  expect(new DOMParser().parseFromString(await readFile(output, "utf8"), "image/svg+xml").documentElement?.localName).toBe("svg");
}

describe("registered offline source-to-view workflow", () => {
  it("requires implementation evidence and a purpose plan before authoring, then reviews source claims", () => withRegistered(async (dir, pi) => {
    await usePortableRenderer(dir);
    const { plan, review } = await deliveredWorkflow(dir, pi, orderQuestion);
    const stages = [/^\d+\.\s+Validat\w*/im, /^\d+\.\s+(?:(?:Visual|Structural) )?(?:review|read[- ]back)\b/im, /^\d+\.\s+(?:Fix|Correct)\w*\b/im, /^\d+\.\s+Final export\b/im];
    const positions = stages.map((stage) => review.search(stage));
    expect(positions.every((position, i) => position > (positions[i - 1] ?? -1)), "validate, review and correct before final export").toBe(true);
    instructions(plan, [
      ["ground implementation questions conditionally", /\b(?:if|for|when)\b[^.]{0,135}\b(?:implement\w*|existing (?:code|system)|repo(?:sitory)?|supplied code)\b/i],
      ["actively read the actual source before authoring", /(?<!never )(?<!do not )(?<!don't )\b(?:read|inspect|open|examine)\s+(?:(?:the|actual|relevant|permitted|named|their|its|file|project|implementation|existing|source)\s+){0,7}(?:contents?|(?:source )?code|sources?|files?)\b/i],
      ["follow execution past imports to calls", /\b(?:call[- ]sites?|actual calls?|where[^.]{0,45}called|invocations?)\b/i],
      ["attach each claim to a source location", /\b(?:file|path|location|snippet|source pointer)\w*\b[^.]{0,150}\b(?:symbols?|sections?|constraints?|manifest key|line numbers?)\w*\b/i],
      ["record the data that flows, its direction and order", /\b(?:data|payloads?|what flows?|what is passed|what moves)\b/i],
      ["record direction of relations", /\b(?:direction|sender[^.]{0,80}recipient|source[^.]{0,65}target|from[^.]{0,45}to whom)\b/i],
      ["record order of relations where evidenced", /\b(?:order|chronolog\w*|sequence of (?:calls|interactions))\b/i],
      ["choose the view for the reader's question", /\b(?:primary|reader[’']?s?)\b[^.]{0,75}\b(?:question|purpose|needs? to (?:know|understand)|needs answered)\b/i],
      ["use the packaged purpose guide", /\b(?:diagram[- ]types?|purpose guide|Choose a view)\b/i],
      ["honor an explicit view or notation", /\b(?:explicit|requested|specified)\w*\b[^.]{0,100}\b(?:notation|view|diagram type)\b|\b(?:notation|view|diagram type)\b[^.]{0,100}\b(?:explicit|requested|specified|asked for)\w*\b/i],
    ]);
    instructions(review.slice(positions[1]), [["compare diagram claims with source evidence during review", /\b(?:cross[- ]check|compar\w*|verif\w*|check|match)\b[^.]{0,240}\b(?:source (?:pointers?|evidence|facts?|trace|locations?)|read (?:locations?|source)|evidence (?:plan|trail)|source they came from)\b/i]]);
  }));

  it.each([["insertOrder", "saveOrder"], ["saveOrder", "insertOrder"]])("depicts the called %s, not the unused %s import", (operation, unused) => withRegistered(async (dir, pi) => {
    await usePortableRenderer(dir);
    await seedOrder(dir, operation);
    await deliveredWorkflow(dir, pi, orderQuestion);
    const files = observedFileTools(dir);
    const tool = sessionTools(dir, pi);
    await writeOrderSequence(files);
    expect(files.events).toEqual(["read:ui.ts", "read:route.ts", "read:store.ts", `write:${diagram}`]);
    await fitAndValidate(tool, dir);
    const { relations } = sequenceCells(await files.read(diagram));
    expect(relations.filter(([from, , to]) => from === "Order route" && to === "Order store"))
      .toEqual([["Order route", `${operation}(itemId)`, "Order store"]]);
    expect(relations.some(([, label]) => label?.includes(unused))).toBe(false);
    const explanation = textOf((await tool("drawio_explain", { input: diagram })).content[0]);
    expect(explanation).toContain(`Order route —${operation}\\(itemId\\)→ Order store`);
    await exportOrder(tool, dir);
  }));

  it("requires checking message geometry against source order, or naming it unverified, without an image", () => withRegistered(async (dir, pi) => {
    await usePortableRenderer(dir);
    const { review } = await deliveredWorkflow(dir, pi, orderQuestion);
    const noImage = review.split(/^[ \t]*(?:[-+]\s+)?(?:Image NOT attached|No (?:preview )?image|Without an? (?:attached )?(?:preview )?image)\b/im)[1]
      ?.split(/^\d+\.\s+(?:Fix|Correct|Final export)/im, 1)[0] ?? "";
    instructions(noImage, [
      ["use the editable XML when explanation omits placement", /\b(?:read|inspect|check|compare|consult)\b[^.]{0,105}\b(?:XML|editable (?:source|diagram|file))\b/i],
      ["check message placement against the source call order", /\b(?:message[- ]rows?|geometry|vertical positions?|y[- ](?:positions?|coordinates?))\b[^.]{0,160}\b(?:source|trace|call order)\b|\b(?:source|trace|call order)\b[^.]{0,160}\b(?:message[- ]rows?|geometry|vertical positions?|y[- ](?:positions?|coordinates?))\b/i],
      ["the explanatory listing is not ordering evidence", /\b(?:drawio_explain|explanations?|(?:relation|cell|file) (?:list\w*|order)|listing order)\b[^.]{0,140}\b(?:not|never|cannot|only|doesn.t)\b[^.]{0,105}\b(?:order|chronolog\w*|rows?|placement|geometry)\b|\b(?:not|never|cannot|doesn.t)\b[^.]{0,80}\b(?:listing order|(?:relation|cell|file) (?:list\w*|order))\b/i],
      ["name order unverified when placement cannot establish it", /\b(?:name|list|state|report|mark|identify|tell|say|flag)\b[^.]{0,120}\b(?:unverified|not verified|could not verify|cannot (?:be )?verif\w*|not established)\b/i],
      ["disclose that rendered inspection was skipped", /\b(?:rendered|visual|pixels?)\b[^.]{0,110}\b(?:skipp\w*|not inspect\w*|not review\w*)\b|\bno pixels\b/i],
    ]);
  }));

  it("produces identical text-only explanations for opposite message-row order", () => withRegistered(async (dir, pi) => {
    await usePortableRenderer(dir);
    await seedOrder(dir);
    await deliveredWorkflow(dir, pi, orderQuestion);
    const files = observedFileTools(dir);
    const tool = sessionTools(dir, pi);
    await writeOrderSequence(files);
    await fitAndValidate(tool, dir);
    const preview = await tool("drawio_export", { input: diagram, mode: "preview", output: "order.preview.png" });
    expect(preview.details).toMatchObject({ imageAttached: false });
    expect(preview.content.map(({ type }) => type)).toEqual(["text"]);
    const explain = async () => textOf((await tool("drawio_explain", { input: diagram })).content[0]);
    const original = await explain();
    expect(original).toContain("Order UI —POST \\/orders→ Order route");
    const sequence = sequenceCells(await files.read(diagram));
    const call = (from: string, to: string) => sequence.relations.findIndex(([sender, , recipient]) => sender === from && recipient === to);
    const request = call("Order UI", "Order route");
    const storage = call("Order route", "Order store");
    const anchor = (style: string) => Number(/\bexitY=([\d.]+)/.exec(style)?.[1]);
    const row = ({ edges, cells }: typeof sequence, index: number) => {
      const edge = edges[index];
      const vertex = cells.find((cell) => cell.getAttribute("id") === edge.getAttribute("source"));
      const geometry = vertex?.getElementsByTagName("mxGeometry")[0];
      return Number(geometry?.getAttribute("y")) + Number(geometry?.getAttribute("height")) * anchor(edge.getAttribute("style")!);
    };
    expect(row(sequence, request)).toBeLessThan(row(sequence, storage));
    const styles = sequence.edges.map((edge) => edge.getAttribute("style")!);
    for (const [edge, other] of [[request, storage], [storage, request]]) {
      sequence.edges[edge].setAttribute("style", styles[edge].replace(/\b(exitY|entryY)=[\d.]+/g, `$1=${anchor(styles[other])}`));
    }
    await files.write(diagram, new XMLSerializer().serializeToString(sequence.doc));
    expect((await tool("drawio_validate", { input: diagram })).details).toMatchObject({ complete: true, errors: [] });
    const swapped = sequenceCells(await files.read(diagram));
    expect(swapped.relations).toEqual(sequence.relations); // same endpoints, labels, and file order
    expect(row(swapped, request)).toBeGreaterThan(row(swapped, storage));
    expect(await explain()).toBe(original);
  }));

  it("can draw the supported part of a trace and name its missing source", () => withRegistered(async (dir, pi) => {
    await usePortableRenderer(dir);
    await seedOrder(dir, "insertOrder", false);
    const { plan } = await deliveredWorkflow(dir, pi, orderQuestion);
    instructions(plan, [
      ["partial evidence: draw the supported subset", /\b(?:partial\w*|part of|some|only a subset)\b[^.]{0,120}\b(?:eviden\w*|ground\w*|support\w*|known|resolve\w*|available)\b[\s\S]{0,175}\b(?:draw|depict|show|diagram|include|author)\w*\b/i],
      ["partial evidence: name the missing or unverified fact", /\b(?:name|state|report|identify|call out|list)\b[^.]{0,110}\b(?:gaps?|omissions?|missing|unknown|unresolved|unsupported|unverified)\b/i],
      ["partial evidence: do not invent the rest", /\b(?:omit|leave out|do not|never|don't)\b[^.]{0,110}\b(?:speculat\w*|invent\w*|guess\w*|unsupported|unproven)\b/i],
    ]);
    const files = observedFileTools(dir);
    const tool = sessionTools(dir, pi);
    const request = fixtureRequest(await files.read("ui.ts"));
    expect(await files.read("route.ts")).toContain("function postOrder");
    await expect(files.read("store.ts")).rejects.toThrow(/store\.ts/); // named gap in this trace
    await files.write(diagram, orderSequence(request));
    await fitAndValidate(tool, dir);
    expect(sequenceCells(await files.read(diagram)).relations).toEqual([["Order UI", "POST /orders", "Order route"]]);
    await exportOrder(tool, dir);
  }));

  it("stops an implementation request when no relevant source is readable", () => withRegistered(async (dir, pi) => {
    await usePortableRenderer(dir);
    const { plan } = await deliveredWorkflow(dir, pi, orderQuestion);
    instructions(plan, [
      ["no evidence: identify what source is missing or needed", /\b(?:no|missing|unreadable|unavailable|can't read|cannot read)\b[^.]{0,90}\b(?:source|code|files?|evidence)\b|\b(?:source|code|files?|evidence)\b[^.]{0,90}\b(?:missing|unreadable|unavailable|needed)\b/i],
      ["no evidence: explicitly stop instead of drawing/exporting an implementation", /\b(?:no|without|none|cannot (?:read|access)|unreadable|unavailable)\b[^.]{0,125}\b(?:source|code|evidence|files?)\b[\s\S]{0,220}\b(?:stop|end the run|(?:no|never|do not|don't|without)\s+(?:an?\s+)?(?:implementation diagram|author\w*|draw\w*|preview\w*|export\w*))\b/i],
    ]);
    const files = observedFileTools(dir);
    await expect(files.read("ui.ts")).rejects.toThrow(/ui\.ts/);
    await expect(files.read("route.ts")).rejects.toThrow(/route\.ts/);
    expect(files.events).toEqual(["read:ui.ts", "read:route.ts"]);
    expect(existsSync(join(dir, diagram))).toBe(false);
    expect(existsSync(join(dir, "order.svg"))).toBe(false);
  }));

  it("takes a conceptual prompt without project reads and returns validated XML when the renderer is absent", () => withRegistered(async (dir, pi) => {
    isolateRendererDiscovery(dir);
    vi.stubEnv("DRAWME_DRAWIO_BINARY", undefined);
    await seedOrder(dir); // Having a checkout is not grounds for reading its source for an idea.
    const { plan } = await deliveredWorkflow(dir, pi, "Sketch a conceptual flow from Start to End");
    expect(pi.sent[0]).not.toMatch(/^## Reference: Mermaid authoring\b/m);
    instructions(plan, [
      ["conceptual requests use the description, not this implementation", /\b(?:conceptual|illustrative|proposed|non[- ]code)\b[^.]{0,170}\b(?:description|prompt|given facts|user (?:supplied|provided))\b|\b(?:description|prompt|given facts)\b[^.]{0,110}\b(?:conceptual|illustrative|proposed|non[- ]code)\b/i],
      ["a conceptual path does not require repo reads", /\b(?:do not|don't|no|skip|without)\b[^.]{0,70}\b(?:read\w*|inspect\w*|scan\w*)\b[^.]{0,65}\b(?:repo\w*|project|files?|source)\b|\b(?:no|skip|without)\b[^.]{0,45}\b(?:repo\w*|project|files?|source)\b[^.]{0,45}\b(?:read\w*|inspect\w*|scan\w*)\b/i],
      ["without a renderer, validate editable XML instead", /\bvalidat\w*\b[^.]{0,100}(?:\bXML\b|\.drawio\b)|(?:\bXML\b|\.drawio\b)[^.]{0,100}\bvalidat\w*\b/i],
      ["without a renderer, do not claim visual review/export", /\b(?:skip|no|without|do not)\b[^.]{0,120}\b(?:visual review|exports?)\b/i],
    ]);
    const tool = sessionTools(dir, pi);
    expect((await tool("drawio_check")).details).toMatchObject({ available: false });
    const files = observedFileTools(dir);
    await files.write("idea.drawio", SAMPLE_DIAGRAM);
    expect(files.events).toEqual(["write:idea.drawio"]);
    expect((await tool("drawio_validate", { input: "idea.drawio" })).details).toMatchObject({ complete: true, errors: [] });
    expect(existsSync(join(dir, "idea.drawio"))).toBe(true);
  }));
});

describe("registered preview results", () => {
  it("retires tracked preview files without assuming a previous image is in context", () => withPreview(async (dir, input, execute) => {
    const firstOutput = join(dir, "sample.review-canvas.png");
    const latestOutput = join(dir, "sample.review-nodes.png");
    const first = await execute("first", { input, mode: "preview", output: firstOutput }, VISION_MODEL);
    expect(first.content).toHaveLength(2);
    expect(first.content[1]).toEqual(pngImage);
    expect(textOf(first.content[0])).toContain("Preview image attached below");
    expect(textOf(first.content[0])).toContain("Critique it against the current review pass's checklist");

    const latest = await execute("latest", { input, mode: "preview", output: latestOutput }, VISION_MODEL);
    expect(latest.content).toHaveLength(2);
    expect(latest.content[0]).toMatchObject({ type: "text" });
    expect(latest.content[1]).toEqual(pngImage);
    expect(textOf(latest.content[0])).toContain(`Removed preview artifact(s): ${firstOutput}`);
    expect.soft(textOf(latest.content[0])).not.toMatch(/still visible|compare the two|fixed, not fixed, or regressed/i);
    expect(existsSync(firstOutput)).toBe(false);
    expect(existsSync(latestOutput)).toBe(true);

    // Re-exporting the same path replaces tracked ownership, not model-visible history.
    const samePath = await execute("same-path", { input, mode: "preview", output: latestOutput }, VISION_MODEL);
    expect(textOf(samePath.content[0])).not.toContain("Removed preview artifact(s)");
    expect.soft(textOf(samePath.content[0])).not.toMatch(/still visible|compare the two/i);
    expect(samePath.details).toMatchObject({ replacedPreview: true });

    const final = await execute("final", { input, format: "svg", mode: "final", output: join(dir, "sample.svg") }, VISION_MODEL);
    expect(final.content).toHaveLength(1);
    expect(final.content[0]).toMatchObject({ type: "text" });
    expect(existsSync(latestOutput)).toBe(false);

    const failure = await execute("missing", { input: join(dir, "missing.drawio"), mode: "preview" }, VISION_MODEL);
    expect(failure.content).toEqual([{ type: "text", text: expect.stringContaining("Export failed:") }]);
  }));

  it("reports no new preview without attaching or deleting the previous image at the same path", () => withPreview(async (dir, input, execute) => {
    const output = join(dir, "sample.review.png");
    const renderMarker = join(dir, "no output argv.json");
    const noOutputBinary = await makePortableCli(dir, { filename: "no output drawio.mjs", renderMarker });
    const params = { input, output, mode: "preview" };
    const first = await execute("first", params, VISION_MODEL);
    expect(first.content[1]).toEqual(pngImage);

    vi.stubEnv("DRAWME_DRAWIO_BINARY", noOutputBinary);
    const retry = await execute("retry", params, VISION_MODEL);
    expect(retry.content).toEqual([{ type: "text", text: expect.stringContaining(`the output was not created: ${output}`) }]);
    expect(JSON.parse(await readFile(renderMarker, "utf8"))).toContain("-o");
    expect(await readFile(output)).toEqual(Buffer.from(TINY_PNG, "base64"));
  }));

  it("attaches the preview image only when the current model can view images", () => withPreview(async (dir, input, execute) => {
    const output = join(dir, "sample.review.png");
    const textOnly = await execute("text-only", { input, mode: "preview", output }, TEXT_ONLY_MODEL);
    expect(textOnly.content).toHaveLength(1);
    expect(textOf(textOnly.content[0])).toContain("Preview image NOT attached");
    expect(textOf(textOnly.content[0])).toContain("cannot view images");
    expect(textOnly.details).toMatchObject({ imageAttached: false });
    expect(existsSync(output)).toBe(true);

    const vision = await execute("vision", { input, mode: "preview", output }, VISION_MODEL);
    expect(vision.content).toHaveLength(2);
    expect(vision.content[1]).toEqual(pngImage);
    expect(textOf(vision.content[0])).toContain("Preview image attached below");
    expect.soft(textOf(vision.content[0])).not.toMatch(/still visible|compare the two/i);
    expect(vision.details).toMatchObject({ imageAttached: true });

    const unknownModel = await execute("unknown", { input, mode: "preview", output });
    expect.soft(unknownModel.content).toEqual([{ type: "text", text: expect.stringContaining("Preview image NOT attached") }]);
    expect.soft(unknownModel.details).toMatchObject({ imageAttached: false });

    const final = await execute("final", { input, format: "svg", mode: "final", output: join(dir, "sample.svg") }, VISION_MODEL);
    expect(final.content).toHaveLength(1);
    expect(final.details).toMatchObject({ imageAttached: false });
  }));
});
