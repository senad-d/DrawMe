/** Local source and structural tools for the registered offline authoring journey. */
import { createReadTool, createWriteTool } from "@earendil-works/pi-coding-agent";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";
import { textOf, type ResultContent } from "./fixtures";

export const diagram = "order.drawio";
type RunTool = (name: string, options: object) => Promise<{ content: ResultContent[]; details: unknown }>;

export async function seedOrder(dir: string, operation = "insertOrder", withStore = true) {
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

export function observedFileTools(dir: string) {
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

export const fixtureRequest = (ui: string) => {
  const [, endpoint, method] = /fetch\("(\/[\w/]+)", \{ method: "([A-Z]+)"/.exec(ui)!;
  return `${method} ${endpoint}`;
};

// A small acting author, not a model, source parser, or rendering engine. Labels come from the tool results.
export function orderSequence(request: string, storage?: { call: string; result: string }) {
  // The client URL is known, but the fixture doesn't register it to postOrder.
  const participants = ["Order UI", "Request target", ...(storage ? ["Order route", "Order store"] : [])];
  const lifelines = participants.map((label, i) => `<mxCell id="participant-${i}" value="${label}" vertex="1" parent="1" style="shape=umlLifeline;perimeter=lifelinePerimeter;">
  <mxGeometry x="${40 + 300 * i}" y="40" width="120" height="220" as="geometry"/></mxCell>`);
  const message = (from: number, to: number, label: string, row: number, reply = false) => `<mxCell id="message-${from}" value="${label}" edge="1" parent="1" source="participant-${from}" target="participant-${to}"
  style="endArrow=${reply ? "open;dashed=1" : "block"};verticalAlign=bottom;exitX=0.5;entryX=0.5;exitY=${row};entryY=${row};exitPerimeter=0;entryPerimeter=0;"><mxGeometry relative="1" as="geometry"/></mxCell>`;
  const storeMessages = storage ? message(2, 3, storage.call, 0.35) + message(3, 2, storage.result, 0.65, true) : "";
  return `<mxfile><diagram name="Order request"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
  ${lifelines.join("\n")}${message(0, 1, request, 0.35)}${storeMessages}
</root></mxGraphModel></diagram></mxfile>`;
}

export async function writeOrderSequence(files: ReturnType<typeof observedFileTools>) {
  const request = fixtureRequest(await files.read("ui.ts"));
  const route = await files.read("route.ts");
  const store = await files.read("store.ts");
  const [, operation, data] = /export function postOrder\(\w+: string\) \{\s*const orderId = (\w+)\((\w+)\);/.exec(route)!;
  const definition = store.split("\n").find((line) => line.startsWith(`export function ${operation}(${data}: string)`));
  const returnedField = definition?.match(/\breturn orders\.insert\(\{ \w+ \}\)\.(\w+);/)?.[1];
  expect(returnedField, "storage call returns a field from the inserted row").toBeDefined();
  await files.write(diagram, orderSequence(request, { call: `${operation}(${data})`, result: returnedField! }));
}

export async function fitAndValidate(tool: RunTool, dir: string) {
  const validate = async () => expect((await tool("drawio_validate", { input: diagram })).details).toMatchObject({ complete: true, errors: [] });
  await validate();
  const fit = await tool("drawio_fit_canvas", { input: diagram });
  expect(textOf(fit.content[0])).toContain(`Wrote ${join(dir, diagram)}`);
  await validate();
}

export const sequenceCells = (xml: string) => {
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const cells = Array.from(doc.getElementsByTagName("mxCell"));
  const edges = cells.filter((cell) => cell.getAttribute("edge") === "1");
  const endpoint = (id: string | null) => cells.find((cell) => cell.getAttribute("id") === id)?.getAttribute("value");
  return { doc, cells, edges, relations: edges.map((edge) => [endpoint(edge.getAttribute("source")), edge.getAttribute("value"), endpoint(edge.getAttribute("target"))]) };
};

const anchor = (style: string) => Number(/\bexitY=([\d.]+)/.exec(style)?.[1]);

export function messageRow({ edges, cells }: ReturnType<typeof sequenceCells>, index: number) {
  const edge = edges[index];
  const vertex = cells.find((cell) => cell.getAttribute("id") === edge.getAttribute("source"));
  const geometry = vertex?.getElementsByTagName("mxGeometry")[0];
  return Number(geometry?.getAttribute("y")) + Number(geometry?.getAttribute("height")) * anchor(edge.getAttribute("style")!);
}

export function swapMessageRows({ doc, edges }: ReturnType<typeof sequenceCells>, first: number, second: number) {
  const styles = edges.map((edge) => edge.getAttribute("style")!);
  for (const [edge, other] of [[first, second], [second, first]]) {
    edges[edge].setAttribute("style", styles[edge].replace(/\b(exitY|entryY)=[\d.]+/g, `$1=${anchor(styles[other])}`));
  }
  return new XMLSerializer().serializeToString(doc);
}

export async function exportOrder(tool: RunTool, dir: string) {
  const output = join(dir, "order.svg");
  const result = await tool("drawio_export", { input: diagram, output: "order.svg", format: "svg", mode: "final" });
  expect(textOf(result.content[0])).toContain(`Exported ${output}`);
  expect(result.details).toMatchObject({ output, mode: "final", imageAttached: false });
  expect(new DOMParser().parseFromString(await readFile(output, "utf8"), "image/svg+xml").documentElement?.localName).toBe("svg");
}
