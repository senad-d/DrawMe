import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inflateRawSync, inflateSync } from "node:zlib";
import { DOMParser } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";
import type { DomEl } from "../src/dom";
import { DEFAULT_DARK_ACCENT, analyzeStoredMotion, compileMotion, motionCells, parseMotionSpec, selectPage, type MotionSpec } from "../src/motion";
import { sampleFrames } from "../src/storyboard";
import { AUTOMATIC_CORRECTION_LIMIT } from "../src/workflow";

function parseXml(xml: string) {
  return new DOMParser().parseFromString(xml, "text/xml");
}

function cellsById(doc: ReturnType<typeof parseXml>) {
  return new Map(Array.from(doc.getElementsByTagName("mxCell")).map((cell) => [cell.getAttribute("id"), cell]));
}

function example(name: string) {
  const doc = parseXml(readFileSync(resolve("example", `${name}.drawio`), "utf8"));
  const cells = cellsById(doc);
  return {
    cells,
    label: (id: string) => cells.get(id)?.getAttribute("value") ?? "",
    model: selectPage(doc.documentElement as unknown as DomEl).model,
  };
}

// Independently recover the graph from the committed render, not from DrawMe's PNG validity/embedding flag.
function pngGraph(png: Buffer): ReturnType<typeof parseXml> {
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  for (let offset = 8; offset + 12 <= png.length;) {
    const len = png.readUInt32BE(offset);
    const kind = png.toString("ascii", offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + len);
    offset += len + 12;
    if (!["zTXt", "tEXt", "iTXt"].includes(kind)) continue;
    const end = data.indexOf(0);
    if (end < 0 || !["mxGraphModel", "mxfile"].includes(data.toString("ascii", 0, end))) continue;
    let payload = data.subarray(end + 1);
    if (kind === "zTXt") payload = inflateSync(payload.subarray(1));
    if (kind === "iTXt") {
      const compressed = payload[0] === 1;
      const langEnd = payload.indexOf(0, 2);
      const translatedEnd = payload.indexOf(0, langEnd + 1);
      payload = payload.subarray(translatedEnd + 1);
      if (compressed) payload = inflateSync(payload);
    }
    const text = payload.toString("utf8").trim();
    const xml = text.startsWith("<") ? text : decodeURIComponent(text);
    const doc = parseXml(xml);
    const page = doc.getElementsByTagName("diagram").item(0);
    if (page && !page.getElementsByTagName("mxGraphModel").length) {
      return parseXml(decodeURIComponent(inflateRawSync(Buffer.from(page.textContent ?? "", "base64")).toString("utf8")));
    }
    return doc;
  }
  throw new Error("PNG has no embedded editable draw.io diagram");
}

const pairedLabels = [
  ["drawme-installation-guide", ["verify", "compatibility"]],
  ["drawme-how-it-works", ["author", "v30", "cleanup"]],
  ["drawme-architecture", ["bridge"]],
] as const;

describe("documentation examples", () => {
  it.each(pairedLabels)("recovers %s's edited labels from its paired PNG", (name, keys) => {
    const { label } = example(name);
    const recovered = cellsById(pngGraph(readFileSync(resolve("example", `${name}.drawio.png`))));
    for (const id of keys) {
      expect(label(id), `source label ${id}`).not.toBe("");
      expect(recovered.get(id)?.getAttribute("value"), `embedded label ${id}`).toBe(label(id));
    }
  });

  it.each([
    ["source", () => example("drawme-how-it-works").cells],
    ["embedded PNG", () => cellsById(pngGraph(readFileSync(resolve("example", "drawme-how-it-works.drawio.png"))))],
  ] as const)("preserves the adopted journey colors in the %s", (_artifact, readCells) => {
    const cells = readCells();
    for (const [id, key, color] of [
      ["step-1", "fillColor", "#1E3A8A"],
      ["step-2", "fillColor", "#1E3A8A"],
      ["step-3", "fillColor", "#1E3A8A"],
      ["step-4", "fillColor", "#4C1D95"],
      ["step-5", "fillColor", "#4C1D95"],
      ["step-6", "fillColor", "#064E3B"],
      ["e-review-export", "strokeColor", "#064E3B"],
    ]) {
      const token = cells.get(id)?.getAttribute("style")?.split(";").findLast((entry) => entry.startsWith(`${key}=`));
      expect(token, `${id} ${key}`).toBe(`${key}=${color}`);
    }
  });

  it.each(pairedLabels)("gives the correct Mermaid/layout floor in %s", (name, keys) => {
    const { label } = example(name);
    const labels = keys.map(label).join(" ");
    expect(labels).toContain("30.2.4");
    expect(labels).not.toMatch(/\bv?30\s*\+/i);
  });
  it("keeps installation scopes and first-use commands accurate", () => {
    const { label } = example("drawme-installation-guide");
    expect(label("runtime")).toContain("22.19");
    expect(label("runtime")).toContain("/login, then /model");
    expect(label("desktop")).toContain("brew install --cask drawio");
    expect(label("personal")).toContain("pi install npm:@senad-d/drawme");
    expect(label("personal")).toContain("~/.pi/agent/settings.json");
    expect(label("project")).toContain("pi install npm:@senad-d/drawme -l");
    expect(label("project")).toContain(".pi/settings.json; loads after trust");
    expect(label("trial")).toContain("pi -e npm:@senad-d/drawme");
    expect(label("trial")).toContain("Starts Pi; does not change settings");
    expect(label("load-note")).toContain("/reload");
    expect(label("verify")).toMatch(/path|binary/i);
    expect(label("verify")).toMatch(/version/i);
    expect(label("verify")).toMatch(/capabilit|feature|mermaid|layout/i);
    expect(label("describe")).toContain("/drawme a login flow with retry");
    expect(label("compatibility")).toContain("older versions still render and export");
  });

  it("keeps the user flow, fallbacks, correction cap and cleanup in sync", () => {
    const { cells, label } = example("drawme-how-it-works");
    const edge = (id: string) => [cells.get(id)?.getAttribute("source"), cells.get(id)?.getAttribute("target")];
    expect(edge("e-author-validate")).toEqual(["author", "validate"]);
    expect(edge("e-validate-review")).toEqual(["validate", "review"]);
    expect(edge("e-review-correct")).toEqual(["review", "correct"]);
    expect(edge("e-correct-validate")).toEqual(["correct", "validate"]);
    expect(edge("e-review-export")).toEqual(["review", "export"]);
    expect(label("e-review-correct")).toContain(`retries < ${AUTOMATIC_CORRECTION_LIMIT}`);
    expect(label("review")).toContain("Fit → placement → connections");
    expect(label("review")).toContain("Holistic typography + semantics");
    expect(label("vision")).toContain("Report rendered review as skipped");
    expect(label("missing-cli")).toContain("Still author + validate XML");
    expect(label("limit")).toContain("report unresolved findings");
    expect(label("cleanup")).toMatch(/final export.*(?:clean|retir|remov).*preview/i);
    expect(label("cleanup")).toMatch(/tracked|own|eligible/i);
    expect(label("motion")).toContain("Verified standalone animated SVG");
    expect(label("subtitle")).toContain("no approval pauses");
  });

  it("keeps the requested Light, Dark and Multi-color showcase themes explicit", () => {
    const install = example("drawme-installation-guide");
    const flow = example("drawme-how-it-works");
    const orders = example("event-driven-orders");
    expect(install.model.getAttribute("background")).toBe("#FFFFFF");
    expect(flow.model.getAttribute("background")).toBe("#FFFFFF");
    expect(orders.model.getAttribute("background")).toBe("#0B1220");
    for (const [id, color] of [["author", "#3B82F6"], ["review", "#8B5CF6"], ["export", "#10B981"]]) {
      expect(flow.cells.get(id)?.getAttribute("style")).toContain(`strokeColor=${color}`);
    }
    expect(flow.label("legend-prep")).toBe("Authoring");
    expect(flow.label("legend-quality")).toBe("Quality");
    expect(flow.label("legend-delivery")).toBe("Delivery");
    const motion = analyzeStoredMotion(orders.model)?.compiled;
    expect(motion?.dots.length).toBeGreaterThan(0);
    expect(motion?.dots.every((dot) => dot.color === DEFAULT_DARK_ACCENT)).toBe(true);
  });

  it("models AWS subscriptions, queue consumers and SQS redrive accurately", () => {
    const { cells, label } = example("event-driven-orders");
    const edge = (id: string) => [cells.get(id)?.getAttribute("source"), cells.get(id)?.getAttribute("target")];
    expect(edge("e-invoke")).toEqual(["gateway", "api"]);
    expect(edge("e-consume")).toEqual(["events", "fulfill-queue"]);
    expect(edge("e-work")).toEqual(["fulfill-queue", "worker"]);
    expect(edge("e-notify")).toEqual(["events", "notify-queue"]);
    expect(edge("e-notify-work")).toEqual(["notify-queue", "notifications"]);
    expect(edge("e-deadletter")).toEqual(["fulfill-queue", "dlq"]);
    expect(label("e-deadletter")).toBe("maxReceiveCount");
    expect(label("delivery")).toContain("filters outbox records");
    expect(label("delivery")).toContain("at least once");
    for (const id of ["gateway", "api", "outbox", "relay", "events", "fulfill-queue", "worker", "shipments", "notify-queue", "notifications", "email", "dlq"]) {
      expect(cells.get(id)?.getAttribute("style"), id).toContain("shape=mxgraph.aws4.resourceIcon");
    }
  });

  it("reveals order components before their connectors and finishes with everything visible", () => {
    const { cells, model } = example("event-driven-orders");
    const analysis = analyzeStoredMotion(model);
    expect(analysis?.errors).toEqual([]);
    expect(analysis?.spec?.steps).toHaveLength(12);
    const motion = analysis?.compiled;
    expect(motion).toBeTruthy();
    if (!motion) throw new Error("Order example must have valid stored motion");
    expect(motion.loop).toBe(true);
    expect(motion.durationMs).toBeLessThan(15_000);
    for (const frame of motion.frames) {
      for (const id of motion.targetCellIds) {
        const cell = cells.get(id);
        if (cell?.getAttribute("edge") !== "1" || frame.opacity.get(id) !== 1) continue;
        for (const endpoint of ["source", "target"]) {
          expect(frame.opacity.get(cell.getAttribute(endpoint) ?? "") ?? 1, `${frame.label}: ${id} ${endpoint}`).toBe(1);
        }
      }
    }
    const finalFrame = motion.frames.at(-1);
    for (const id of motion.targetCellIds) expect(finalFrame?.opacity.get(id)).toBe(1);
  });

  it("ships standalone SVG motion matching the stored source, with a reduced-motion fallback", () => {
    const { model } = example("event-driven-orders");
    const motion = analyzeStoredMotion(model)?.compiled;
    if (!motion) throw new Error("Order example must have valid stored motion");
    const svg = readFileSync(resolve("example", "event-driven-orders.animated.svg"), "utf8");
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    const styles = Array.from(doc.getElementsByTagName("style")).map((style) => style.textContent).join("\n");
    expect(styles).toContain(motion.css);
    expect(styles).toContain("prefers-reduced-motion: reduce");
    expect(doc.getElementsByTagName("animateMotion")).toHaveLength(motion.dots.length);
    const renderedCells = new Set(Array.from(doc.getElementsByTagName("g")).map((group) => group.getAttribute("data-cell-id")));
    for (const id of motion.targetCellIds) expect(renderedCells.has(id), id).toBe(true);
    expect(doc.documentElement?.getAttribute("content")).toContain("<mxfile");
    expect(doc.documentElement?.getAttribute("style")).toContain("background: #0B1220");
  });
});

// Compare motion prose to the numeric API; do not treat render frames as a count of input steps.
const motionDocs = [
  ["docs/reference.md", /^### `drawio_animate`\n([\s\S]*?)(?=^### |(?![\s\S]))/m],
  ["assets/references/xml-authoring.md", /^### Motion with `drawio_animate`\n([\s\S]*?)(?=^### |(?![\s\S]))/m],
] as const;

function checkMotion(spec: MotionSpec) {
  const errors: string[] = [];
  const parsed = parseMotionSpec(spec, errors);
  return errors.length || !parsed ? { errors, compiled: null } : compileMotion(parsed, motionCells(example("event-driven-orders").model));
}

const cells = ["gateway", "api"];
const visual = (effect: "dim" | "fadeIn"): MotionSpec["steps"][number] => ({ effect, cells: [cells[0]], duration: 0.5 });

const oneMsFloor = /(?:between|from)\s+1\s+(?:and|to|through)\s+60[,_ ]?000|(?<![\d.])1\s*[–—-]\s*60[,_ ]?000\s*ms|(?:minimum|at least)\s+(?:of\s+)?1\s*ms/i;
const framePerStep = /(?<!not )(?<!than )(?<!of )(?:one|a)\s+(?:captioned\s+|storyboard\s+)?frame\s+(?:per|for (?:each|every))\s+(?:input\s+)?step\b/i;

describe("documented motion limits and storyboard sampling", () => {
  it("identifies the historical frame-per-step and false one-millisecond minimum claims", () => {
    expect("A storyboard with one captioned frame per step").toMatch(framePerStep);
    expect("Timed visual effects have a 1–60,000 ms duration").toMatch(oneMsFloor);
    expect("Sample visual batches, not one frame per step; 0.5 ms is valid").not.toMatch(framePerStep);
    expect("A positive duration up to 60,000 ms, including 0.5 ms, is valid").not.toMatch(oneMsFloor);
  });
  it.each(motionDocs)("describes valid numeric intervals and visual batches in %s", (path, heading) => {
    const text = (readFileSync(path, "utf8").match(heading)?.[1] ?? "").replace(/[`*]/g, "").replace(/\s+/g, " ");
    expect(text).toMatch(/\b200\s+steps\b/i);
    expect(text).toMatch(/\b60[,_ ]?000\s*ms\b/i);
    expect(text).toMatch(/\b300[,_ ]?000\s*ms\b/i);
    expect(text).toMatch(/0\.5\s*ms|0\s*<\s*duration|positive duration|duration.{0,40}(?:positive|(?:above|greater than) (?:zero|0)|nonzero|>\s*0)/i);
    expect(text).not.toMatch(oneMsFloor);
    expect(text).toMatch(/\b(?:at most|up to)\s+12\s+(?:captioned\s+)?(?:frames|tiles|visual batch ends)\b/i);
    expect(text).toMatch(/\bfirst\b[^.]{0,80}\blast\b/i);
    expect(text).toMatch(/wait[^.]*(?:no|without|omit|skip)[^.]*(?:frame|tile)|(?:frames?|tiles?)[^.]*(?:skip|omit|exclude)[^.]*wait/i);
    expect(text).toMatch(/parallel[^.]*(?:one|same|single|share)[^.]*(?:frame|tile|batch)|(?:one|single)[^.]*(?:frame|tile)[^.]*parallel/i);
    expect(text).toMatch(/dim[^.]*fadeIn|fadeIn[^.]*dim/i);
    expect(text).not.toMatch(framePerStep);
  });

  it("takes 200 steps but not 201 and caps hold, stagger, and wait/visual durations at 60000 ms", () => {
    const alternating = (count: number) => Array.from({ length: count }, (_, i) => visual(i % 2 ? "fadeIn" : "dim"));
    expect(checkMotion({ steps: alternating(200) }).errors).toEqual([]);
    expect(checkMotion({ steps: alternating(201) }).errors.join(" ")).toMatch(/maximum 200|at most 200/i);
    const spec = (ms: number): MotionSpec => ({ hold: ms, steps: [
      { effect: "dim", cells, duration: ms, stagger: ms, value: 0.25 }, { effect: "wait", duration: ms },
    ] });
    expect(checkMotion(spec(60_000)).errors).toEqual([]);
    expect(checkMotion(spec(60_001)).errors.join(" ")).toMatch(/hold.*60000/i);
    const invalid = checkMotion({ ...spec(60_001), hold: 0 }).errors.join(" ");
    expect(invalid).toMatch(/dim.*duration.*60000/i);
    expect(invalid).toMatch(/stagger.*60000/i);
    expect(invalid).toMatch(/wait.*duration.*60000/i);
  });

  it("applies the 300000 ms ceiling before hold and samples at most 12 visual batch ends", () => {
    const steps: MotionSpec["steps"] = Array.from({ length: 15 }, (_, i) => ({ ...visual(i % 2 ? "fadeIn" : "dim"), duration: 20_000 }));
    const result = checkMotion({ steps, hold: 1 });
    expect(result.errors).toEqual([]);
    const motion = result.compiled!;
    expect(motion.durationMs).toBe(300_001);
    expect(motion.frames).toHaveLength(15);
    const sampled = sampleFrames(motion.frames);
    expect(sampled).toHaveLength(12);
    expect(sampled[0]?.time).toBe(20_000);
    expect(sampled.at(-1)?.time).toBe(300_000);
    const extended = [...steps, { effect: "wait" as const, duration: 1 }];
    expect(checkMotion({ steps: extended }).errors.join(" ")).toMatch(/maximum 300000|at most 300000/i);
  });

  it("accepts 0.5 ms visual effects and dim-to-fade, batches parallel steps and omits waits from the frames", () => {
    const steps = (wait: number): MotionSpec["steps"] => [
      visual("dim"),
      { effect: "highlight", cells: [cells[1]], duration: 0.5, parallel: true },
      { effect: "wait", duration: wait },
      visual("fadeIn"),
    ];
    for (const wait of [0, 100]) {
      const { compiled, errors } = checkMotion({ steps: steps(wait), hold: 0 });
      expect(errors).toEqual([]);
      expect(compiled?.sequenceMs).toBe(wait + 1);
      expect(compiled?.frames.map((frame) => [frame.time, frame.opacity.get(cells[0])])).toEqual([[0.5, 0.25], [wait + 1, 1]]);
    }
    expect(checkMotion({ steps: [{ ...visual("dim"), duration: 0 }] }).errors.join(" ")).toMatch(/duration/i);
  });
});
