import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inflateRawSync, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { DomEl } from "../src/dom";
import { analyzeStoredMotion, compileMotion, motionCells, parseMotionSpec, selectPage, type MotionSpec } from "../src/motion";
import { AUTOMATIC_CORRECTION_LIMIT } from "../src/workflow";
import { cellReduced, cellTrack, cssText, elements, parseXml, reducedCss, shaftRevealTracks, storedMotion } from "./motion-artifacts";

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
    expect(cellsById(pngGraph(readFileSync(resolve("example/event-driven-orders.drawio.png")))).size).toBe(orders.cells.size);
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

});

const showcases = [
  { path: "example/event-driven-orders", focus: undefined, chains: [["e-submit", "e-invoke", "e-commit"]] },
  { path: "diagrams/login-flow", focus: { connector: "10", entry: "5" }, chains: [["10", "11", "12"], ["15", "16", "17"]] },
];
const entrance = new Set(["fadeIn", "popIn", "slideIn"]);
interface AuthoredStep { effect: string; cells?: string[]; delay?: number; route?: string; }
interface ScheduleAnchor { start: number; duration: number; stagger: number; step: AuthoredStep; }

function graphSignature(doc: ReturnType<typeof parseXml>) {
  return elements(doc, "mxCell").flatMap((cell) => {
    if (cell.getAttribute("vertex") !== "1" && cell.getAttribute("edge") !== "1") return [];
    const id = cell.getAttribute("id") || (cell.parentNode as typeof cell).getAttribute("id");
    const fields = ["vertex", "edge", "parent", "source", "target", "value", "style"].map((key) => cell.getAttribute(key));
    // Native serialization drops default zero coordinates and may move a
    // named label offset before the route array. Route waypoint order matters.
    const xy = (el: typeof cell) => [Number(el.getAttribute("x")), Number(el.getAttribute("y"))];
    const geometry = elements(cell, "mxGeometry").map((geom) => [...xy(geom), ...["width", "height", "relative"].map((key) => geom.getAttribute(key))]);
    const points = elements(cell, "mxPoint");
    const waypoints = points.filter((p) => !p.hasAttribute("as")).map(xy);
    const namedPoints = new Map(points.filter((p) => p.hasAttribute("as")).map((p) => [p.getAttribute("as"), xy(p)]));
    return [[id, { fields, geometry, waypoints, namedPoints }] as const];
  });
}

function checkEmbeddedGraph(source: ReturnType<typeof parseXml>, exported: ReturnType<typeof parseXml>) {
  expect(storedMotion(exported)).toEqual(storedMotion(source));
  expect(new Map(graphSignature(exported))).toEqual(new Map(graphSignature(source)));
}

function authoredOverlap(anchors: ScheduleAnchor[], focus?: { connector: string; entry: string }) {
  const draws = anchors.filter(({ step }) => step.effect === "drawIn")
    .flatMap((anchor) => (anchor.step.cells ?? []).map((id, i) => ({ id, start: anchor.start + i * anchor.stagger, end: anchor.start + i * anchor.stagger + anchor.duration })));
  const entries = anchors.filter(({ step }) => entrance.has(step.effect) && (step.delay ?? 0) < 0)
    .flatMap((anchor) => (anchor.step.cells ?? []).map((id, i) => ({ id, start: anchor.start + i * anchor.stagger })));
  for (const entry of entries) {
    if (focus && focus.entry !== entry.id) continue;
    const draw = draws.find(({ id, start, end }) => (!focus || id === focus.connector) && start < entry.start && entry.start < end);
    if (draw) return { entry, draw };
  }
  throw new Error("Stored motion never starts an offset entrance inside a connector draw");
}

function expectHeldShaft(points: ReturnType<typeof shaftRevealTracks>[number]["points"], id: string, holdStart: number, reset: number) {
  const atHold = points.findLastIndex((point) => point.ms <= holdStart + 0.01);
  expect(points[atHold]?.value, `${id} shaft is fully drawn at the start of the hold`).toBe("1");
  const beforeReset = points.findLastIndex((point) => point.ms <= reset + 0.01);
  for (const point of points.slice(atHold, beforeReset + 1)) {
    expect(point.value, `${id} shaft remains fully drawn before reset`).toBe("1");
  }
  const last = points[beforeReset], next = points[beforeReset + 1];
  if (next && next.value !== "1" && last.ms < reset - 0.01) {
    expect(last.ease, `${id} shaft does not retract during the hold`).toBe("step-end");
  }
}

describe("enhanced motion showcases", () => {
  it.each(showcases)("ships the same editable source inside both native artifacts: $path", ({ path }) => {
    const source = parseXml(readFileSync(resolve(`${path}.drawio`), "utf8"));
    const svg = parseXml(readFileSync(resolve(`${path}.animated.svg`), "utf8"));
    const embedded = svg.documentElement?.getAttribute("content");
    expect(embedded).toContain("<mxfile");
    checkEmbeddedGraph(source, parseXml(embedded!));
    checkEmbeddedGraph(source, pngGraph(readFileSync(resolve(`${path}.drawio.png`))));
    const board = readFileSync(resolve(`${path}.storyboard.png`));
    expect(board.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(board.toString("ascii", 12, 16)).toBe("IHDR");
    expect(board.readUInt32BE(16)).toBeGreaterThan(0);
    expect(board.readUInt32BE(20)).toBeGreaterThan(0);
  });

  it.each(showcases)("ships connector glow that can extend beyond the reveal mask: $path", ({ path }) => {
    const svg = parseXml(readFileSync(resolve(`${path}.animated.svg`), "utf8"));
    const accents = elements(svg, "g").filter((group) => group.hasAttribute("data-drawme-focus"));
    const clipped = accents.filter((group) => group.hasAttribute("mask")).map((group) => group.getAttribute("data-drawme-focus"));
    expect(clipped, "a reveal mask must not clip the glow filter").toEqual([]);
    expect(accents.some((group) => elements(group, "path").some((shaft) => shaft.hasAttribute("mask")))).toBe(true);
  });

  it.each(showcases)("renders authored overlap and a complete pre-reset/reduced final state: $path", ({ path, focus, chains }) => {
    const source = parseXml(readFileSync(resolve(`${path}.drawio`), "utf8"));
    const model = selectPage(source.documentElement as unknown as DomEl).model;
    const analysis = analyzeStoredMotion(model);
    expect(analysis?.errors).toEqual([]);
    const compiled = analysis?.compiled;
    if (!compiled) throw new Error("Showcase is missing valid stored motion");
    const stored = storedMotion(source);
    expect(Array.isArray(stored) && stored[0], "stored enhanced tag").toBe("drawmeMotion/2");
    const { steps } = (stored as [string, { steps: AuthoredStep[] }])[1];
    expect(steps.some((step) => step.effect === "travel" && step.route === "chain" && chains.some((chain) => chain.join("|") === step.cells?.join("|")))).toBe(true);
    // Use only lightweight source schedule anchors for the comparison. The
    // committed render is inspected separately, rather than compared to emitted
    // CSS produced again by the same compiler.
    const { timeline } = compiled as typeof compiled & { timeline: { steps: ScheduleAnchor[]; fadeMs: number } };
    const { entry, draw } = authoredOverlap(timeline.steps, focus);
    expect(compiled.loop).toBe(true);
    expect(compiled.durationMs).toBeLessThan(15_000);
    expect(timeline.fadeMs).toBeGreaterThan(0);

    const svg = parseXml(readFileSync(resolve(`${path}.animated.svg`), "utf8"));
    const styles = cssText(svg);
    const entryTrack = cellTrack(styles, entry.id, "opacity");
    expect(entryTrack).toMatchObject({ ms: compiled.durationMs, infinite: true });
    const start = entryTrack.points.find((point, i, points) => point.value === "0" && Number(points[i + 1]?.value) > 0);
    expect(start?.ms).toBeCloseTo(entry.start, 1);
    const reset = compiled.durationMs - timeline.fadeMs;
    const drawn = new Set(steps.filter((step) => step.effect === "drawIn").flatMap((step) => step.cells ?? []));
    for (const id of drawn) {
      for (const track of shaftRevealTracks(svg, styles, id)) {
        expect(track, `${id} shaft timing and reduced fallback`).toMatchObject({ ms: compiled.durationMs, infinite: true, fallback: "1" });
        expect(track.reducedAnimation ?? "none", `${id} shaft is static in reduced motion`).toMatch(/^none(?:\s*!important)?$/);
        expectHeldShaft(track.points, id, compiled.sequenceMs, reset);
        if (id !== draw.id) continue;
        const from = track.points.findIndex((point, i, points) => point.value === "0" && points[i + 1]?.value === "1");
        expect(from, `${id} has a rendered 0→1 reveal interval`).toBeGreaterThanOrEqual(0);
        const renderedStart = track.points[from], renderedEnd = track.points[from + 1];
        expect(start!.ms, `entrance begins after ${id} starts drawing`).toBeGreaterThan(renderedStart.ms);
        expect(start!.ms, `entrance begins before ${id} finishes drawing`).toBeLessThan(renderedEnd.ms);
        expect(renderedStart.ms, `${id} shaft starts drawing at the authored time`).toBeCloseTo(draw.start, 1);
        expect(renderedEnd.ms, `${id} shaft finishes drawing at the authored time`).toBeCloseTo(draw.end, 1);
        expect(renderedStart.ease ?? "linear", `${id} shaft interpolates rather than stepping`).toMatch(/^(?:linear$|cubic-bezier\()/);
      }
    }
    const graph = cellsById(source);
    const groupIds = new Set(elements(svg, "g").map((group) => group.getAttribute("data-cell-id")));
    for (const id of compiled.targetCellIds) expect(groupIds.has(id), id).toBe(true);
    expect(entryTrack.points.some(({ ms, value }) => Math.abs(ms - reset) < 0.02 && value === "1"), "entry stays visible until the fade begins").toBe(true);
    for (const id of new Set(steps.filter((step) => entrance.has(step.effect)).flatMap((step) => step.cells ?? []))) {
      if (graph.get(id)?.getAttribute("vertex") !== "1") continue;
      const opacity = cellTrack(styles, id, "opacity");
      const atReset = opacity.points.filter((point) => point.ms <= reset + 0.01).at(-1);
      expect(atReset?.value, `${id} is fully visible before reset`).toBe("1");
      expect(cellReduced(styles, id, "opacity"), `${id} is fully visible in reduced motion`).toMatch(/^1\s*!important$/);
    }
    expect(entryTrack.points.at(-1)?.value).toBe("0");
    expect(elements(svg, "animateMotion").length).toBeGreaterThan(0);
    expect(reducedCss(styles)).toMatch(/animation:\s*none\s*!important/);
    expect(reducedCss(styles)).toMatch(/display:\s*none\s*!important/);
    expect(svg.documentElement?.getAttribute("style")).toContain(`background: ${model.getAttribute("background")}`);
    expect(elements(svg, "script")).toHaveLength(0);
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
  it.each(motionDocs)("describes valid numeric intervals and bounded storyboard sampling in %s", (path, heading) => {
    const text = (readFileSync(path, "utf8").match(heading)?.[1] ?? "").replace(/[`*]/g, "").replace(/\s+/g, " ");
    expect(text).toMatch(/\b200\s+(?:ordered motion\s+)?steps\b/i);
    expect(text).toMatch(/\b300[,_ ]?000\s*ms\b/i);
    expect(text).toMatch(/0\.5\s*ms|0\s*<\s*duration|positive (?:fractional visual )?durations?|duration.{0,40}(?:positive|(?:above|greater than) (?:zero|0)|nonzero|>\s*0)/i);
    expect(text).not.toMatch(oneMsFloor);
    expect(text).toMatch(/\b(?:at most|up to)\s+12\s+(?:(?:captioned|selected)\s+)?(?:frames|tiles)\b/i);
    expect(text).toMatch(/mid-step|midpoints/i);
    expect(text).toMatch(/dim[^.]*fadeIn|fadeIn[^.]*dim/i);
    expect(text).not.toMatch(framePerStep);
    if (path === "docs/reference.md") {
      expect(text).toMatch(/\b60[,_ ]?000\s*ms\b/i);
      expect(text).toMatch(/\bfirst\b[^.]{0,80}\blast\b/i);
      expect(text).toMatch(/wait[^.]*(?:no|without|omit|skip)[^.]*(?:candidate|frame|tile)|(?:frames?|tiles?)[^.]*(?:skip|omit|exclude)[^.]*wait/i);
    } else {
      expect(text).toContain("(../../docs/reference.md#drawio_animate)");
    }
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

  it("applies the 300000 ms ceiling before hold", () => {
    const steps: MotionSpec["steps"] = Array.from({ length: 15 }, (_, i) => ({ ...visual(i % 2 ? "fadeIn" : "dim"), duration: 20_000 }));
    const result = checkMotion({ steps, hold: 1 });
    expect(result.errors).toEqual([]);
    const motion = result.compiled!;
    expect(motion.sequenceMs).toBe(300_000);
    expect(motion.durationMs).toBe(300_001);
    const extended = [...steps, { effect: "wait" as const, duration: 1 }];
    expect(checkMotion({ steps: extended }).errors.join(" ")).toMatch(/maximum 300000|at most 300000/i);
  });

  it("accepts 0.5 ms parallel effects and preserves the actual dim-to-fade interval across waits", () => {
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
      const opacity = cellTrack(compiled!.css, cells[0], "opacity");
      expect(opacity.points).toEqual(expect.arrayContaining([
        expect.objectContaining({ ms: 0.5, value: "0.25" }),
        expect.objectContaining({ ms: wait + 0.5, value: "0.25" }),
        expect.objectContaining({ ms: wait + 1, value: "1" }),
      ]));
    }
    expect(checkMotion({ steps: [{ ...visual("dim"), duration: 0 }] }).errors.join(" ")).toMatch(/duration/i);
  });
});
