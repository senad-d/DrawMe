import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";
import type { DomEl } from "../src/dom";
import { analyzeStoredMotion, compileMotion, motionCells, storeMotion, travelTerminals } from "../src/motion";
import { generateMotionSteps } from "../src/motion-auto";
import { encodeMotionSpec, MAX_STEPS, MAX_TOTAL_MS, type MotionStep } from "../src/motion-contract";
import { pageRoles } from "../src/page-roles";

function vertex(id: string, box: [number, number, number?, number?], style = "", parent = "1", value = id): string {
  const [x, y, width = 60, height = 30] = box;
  return `<mxCell id="${id}" vertex="1" parent="${parent}" value="${value}" style="${style}"><mxGeometry x="${x}" y="${y}" width="${width}" height="${height}" as="geometry"/></mxCell>`;
}

function edge(id: string, source: string, target: string, style = "", parent = "1"): string {
  return `<mxCell id="${id}" edge="1" parent="${parent}" source="${source}" target="${target}" style="${style}"><mxGeometry relative="1" as="geometry"/></mxCell>`;
}

function diagram(cells: string[]) {
  const doc = new DOMParser().parseFromString(`<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join("")}</root></mxGraphModel>`, "text/xml");
  const model = doc.documentElement as unknown as DomEl;
  return { model, serialize: () => new XMLSerializer().serializeToString(doc) };
}

function compile(model: DomEl, steps: MotionStep[]) {
  const result = compileMotion({ steps }, motionCells(model), undefined, 2);
  expect(result.errors).toEqual([]);
  return result.compiled!.timeline;
}

function targets(steps: MotionStep[], effect: MotionStep["effect"]): string[] {
  return steps.filter((step) => step.effect === effect).flatMap((step) => step.cells ?? []);
}

const CONTEXT = [
  vertex("eyebrow", [0, 0], "text;fontSize=18"),
  vertex("title", [0, 33], "text;fontSize=28"),
  vertex("outer", [0, 90, 300, 240], "swimlane"),
  vertex("inner", [15, 20, 200, 190], "container=1", "outer"),
  `<UserObject id="source" label="Calls"><mxCell vertex="1" parent="inner"><mxGeometry x="10" y="20" width="60" height="30" as="geometry"/></mxCell></UserObject>`,
  vertex("note", [230, 160], "shape=note"),
  vertex("legend", [340, 90, 170, 90], "", "1", "Legend"),
  vertex("swatch", [10, 20], "", "legend"),
];

const BRANCHES = [
  vertex("right", [135, 80], "", "inner"),
  vertex("left", [45, 80], "", "inner"),
  vertex("merge", [95, 140], "", "inner"),
  edge("right-merge", "right", "merge"), edge("source-right", "source", "right"),
  edge("source-left", "source", "left"), edge("left-merge", "left", "merge"),
  edge("association", "left", "right", "endArrow=none"),
  vertex("edge-text", [0, 0], "edgeLabel", "source-left"),
];

describe("page roles", () => {
  it("resolves wrappers and actual containers, and leaves legends and separate edge labels out of the graph without mutating XML", () => {
    const { model, serialize } = diagram([...BRANCHES, ...CONTEXT]);
    const before = serialize();
    const roles = pageRoles(model);
    expect(Object.fromEntries(roles)).toMatchObject({
      title: { kind: "title", containerId: null },
      eyebrow: { kind: "annotation", containerId: null },
      outer: { kind: "lane", containerId: null },
      inner: { kind: "container", containerId: "outer" },
      source: { kind: "node", containerId: "inner" },
      note: { kind: "annotation", containerId: "outer" },
      legend: { kind: "annotation", containerId: null },
      swatch: { kind: "annotation", containerId: null },
      "source-left": { kind: "edge", containerId: "inner" },
      "edge-text": { kind: "edgeLabel", containerId: "inner" },
    });
    expect(roles.has("0")).toBe(false);
    expect(roles.has("1")).toBe(false);
    const steps = generateMotionSteps(model, roles);
    expect(serialize()).toBe(before);
    expect(targets(steps, "fadeIn")).toEqual(["title", "outer", "inner"]);
    expect(targets(steps, "popIn")).toEqual(["source", "left", "right", "merge"]);
  });

  it("uses the smallest enclosing geometric lane with an id tie-break, after real XML ancestry", () => {
    const { model } = diagram([
      vertex("outer", [0, 0, 320, 300]),
      vertex("z-lane", [20, 20, 260, 200]),
      vertex("a-lane", [20, 20, 260, 200]),
      vertex("p", [40, 50]),
      vertex("real", [35, 90, 180, 90], "container=1"),
      vertex("c", [10, 10], "", "real"),
      vertex("q", [110, 50]),
      edge("pq", "p", "q"),
    ]);
    const roles = pageRoles(model);
    expect(roles.get("outer")).toEqual({ kind: "lane", containerId: null });
    expect(roles.get("a-lane")).toEqual({ kind: "lane", containerId: "outer" });
    expect(roles.get("p")).toEqual({ kind: "node", containerId: "a-lane" });
    expect(roles.get("c")).toEqual({ kind: "node", containerId: "real" });
    expect(roles.get("pq")).toEqual({ kind: "edge", containerId: "a-lane" });
  });

  it("does not infer geometric membership from connected rectangles or unmarked non-rectangular parents", () => {
    const { model } = diagram([
      vertex("connected", [0, 0, 300, 240]), vertex("sink", [320, 0]),
      vertex("ellipse", [0, 0, 250, 200], "shape=ellipse"), vertex("actual-child", [5, 5], "", "ellipse"),
      vertex("above", [80, 25]), vertex("below", [80, 80]),
      edge("out", "connected", "sink"),
    ]);
    const roles = pageRoles(model);
    expect(roles.get("connected")).toEqual({ kind: "node", containerId: null });
    expect(roles.get("actual-child")).toEqual({ kind: "node", containerId: "ellipse" });
    expect(roles.get("below")).toEqual({ kind: "node", containerId: null });
  });
});

describe("generateMotionSteps", () => {
  it("draws forks and merges in flow order with staggered peers, overlapping their actual destination entrances", () => {
    const { model } = diagram([...BRANCHES, ...CONTEXT]);
    const steps = generateMotionSteps(model, pageRoles(model));
    const timeline = compile(model, steps);
    const wave = timeline.steps.find(({ step }) => step.cells?.includes("source-left"))!;
    const peers = timeline.steps.find(({ step }) => step.cells?.includes("left") && step.effect === "popIn")!;
    const mergeDraw = timeline.steps.find(({ step }) => step.cells?.includes("left-merge"))!;
    const merge = timeline.steps.find(({ step }) => step.cells?.includes("merge") && step.effect === "popIn")!;
    expect(wave.step.cells).toEqual(["source-left", "source-right"]);
    expect(peers.step.cells).toEqual(["left", "right"]);
    expect(peers.stagger).toBe(100);
    expect(peers.duration).toBe(500);
    expect(wave.duration).toBe(700);
    expect(peers.start).toBe(wave.start + wave.duration - 150);
    expect(peers.start + peers.stagger).toBe(wave.end - 150);
    expect(mergeDraw.start).toBeGreaterThanOrEqual(peers.end);
    expect(mergeDraw.step.cells).toEqual(["left-merge", "right-merge"]);
    expect(merge.start).toBe(mergeDraw.end - 150);
    expect(targets(steps, "drawIn")).toContain("association");
    expect(steps.filter(({ effect }) => effect === "travel")).toEqual([
      { effect: "travel", cells: ["source-left", "source-right"], duration: 900 },
      { effect: "travel", cells: ["left-merge", "right-merge"], duration: 900 },
    ]);
  });

  it("anchors an entrance to the end of a large draw cascade when its start is out of delay range", () => {
    const { model } = diagram([
      vertex("source", [0, 0]), vertex("sink", [100, 0]),
      ...Array.from({ length: 620 }, (_, i) => edge(`e${i}`, "source", "sink")),
    ]);
    const steps = generateMotionSteps(model, pageRoles(model));
    const draw = compile(model, steps).steps.find(({ step }) => step.effect === "drawIn")!;
    const entrance = steps.find(({ cells }) => cells?.includes("sink"))!;
    expect(draw.end - draw.start).toBeGreaterThan(60_000);
    expect(entrance.delay).toBe(-150);
  });

  it("pauses at a geometric-lane boundary and replays the concrete, editable plan unchanged", () => {
    const { model } = diagram([
      vertex("lane-a", [0, 0, 320, 300]), vertex("a", [20, 20]), vertex("a-peer", [80, 80]),
      vertex("lane-b", [350, 0, 320, 300], "container=1"), vertex("b", [380, 20]),
      edge("ab", "a", "b"),
    ]);
    const roles = pageRoles(model);
    const steps = generateMotionSteps(model, roles);
    expect(roles.get("b")?.containerId).toBe("lane-b");
    expect(roles.get("ab")?.containerId).toBeNull();
    const timeline = compile(model, steps);
    const preceding = timeline.steps.find(({ step }) => step.cells?.includes("a-peer"))!;
    const crossing = timeline.steps.find(({ step }) => step.cells?.includes("ab"))!;
    expect(crossing.start - preceding.end).toBe(400);
    expect(steps.filter(({ effect }) => effect === "wait")).toEqual(Array.from({ length: 3 }, () => ({ effect: "wait", duration: 400 })));
    storeMotion(model, encodeMotionSpec({ steps }, 2));
    expect(analyzeStoredMotion(model)?.compiled?.timeline.steps).toEqual(timeline.steps);
    steps.find(({ cells }) => cells?.includes("b"))!.duration = 600;
    expect(compile(model, steps).sequenceMs).toBe(timeline.sequenceMs + 100);
  });

  it("walks cycles once from their actual entry, respects longer merge prerequisites and breaks ties by id", () => {
    const cells = [
      vertex("a", [0, 0]), vertex("g", [0, 0]), vertex("return", [10, 40]), vertex("entry", [50, 40]),
      vertex("slow", [10, 85]), vertex("relay", [10, 130]), vertex("merge", [10, 175]),
      edge("in", "a", "entry"), edge("forward", "entry", "return"), edge("back", "return", "entry"),
      edge("other-entry", "g", "return"), edge("short", "return", "merge"), edge("slow-edge", "g", "slow"),
      edge("long", "slow", "relay"), edge("join", "relay", "merge"),
    ];
    const generate = (input: string[]) => {
      const { model } = diagram(input);
      const steps = generateMotionSteps(model, pageRoles(model));
      compile(model, steps);
      return steps;
    };
    const steps = generate(cells);
    expect(generate(cells.toReversed())).toEqual(steps);
    expect(targets(steps, "popIn")).toEqual(["a", "g", "entry", "slow", "return", "relay", "merge"]);
    const index = (id: string) => steps.findIndex(({ cells }) => cells?.includes(id));
    expect(index("back")).toBeGreaterThan(index("return"));
    expect(index("short")).toBeGreaterThan(index("relay"));
    expect(steps.find(({ cells }) => cells?.includes("short"))?.cells).toEqual(["short", "join"]);
    expect(targets(steps, "travel").toSorted((a, b) => a.localeCompare(b))).toEqual(["back", "forward", "in", "join", "long", "other-entry", "short", "slow-edge"]);
  });

  it("routes start-only traffic in reverse and bidirectional traffic in the authored direction", () => {
    const { model } = diagram([
      vertex("sink", [0, 30]), vertex("mid", [130, 30]), vertex("source", [260, 30]),
      edge("reverse", "mid", "source", "startArrow=classic;endArrow=none"),
      edge("both", "mid", "sink", "startArrow=classic;endArrow=classic"),
    ]);
    const steps = generateMotionSteps(model, pageRoles(model));
    expect(targets(steps, "popIn")).toEqual(["source", "mid", "sink"]);
    const cells = motionCells(model);
    expect(targets(steps, "travel").map((id) => travelTerminals(cells.get(id)!))).toMatchObject([
      { source: "source", target: "mid", reversed: true },
      { source: "mid", target: "sink", reversed: false },
    ]);
  });

  it("omits hidden layers and leaves opacity-zero cells and their descendants out of generated steps", () => {
    const { model } = diagram([
      `<mxCell id="hidden" parent="0" visible="0"/>`, vertex("hidden-child", [0, 0], "", "hidden"),
      `<mxCell id="transparent-layer" parent="0" style="opacity=0"/>`, vertex("layer-child", [0, 0], "", "transparent-layer"),
      vertex("invisible", [10, 20, 150, 100], "opacity=0"), vertex("invisible-child", [10, 10], "", "invisible"),
      vertex("a", [180, 20]), vertex("b", [300, 20]), edge("secret", "a", "invisible-child"),
      edge("plain", "a", "b", "endArrow=none"),
    ]);
    const roles = pageRoles(model);
    expect(roles.has("hidden-child")).toBe(false);
    const steps = generateMotionSteps(model, roles);
    expect(steps.flatMap(({ cells }) => cells ?? [])).toEqual(["a", "b", "plain"]);
    compile(model, steps);
  });

  it("fails usefully when a page has nothing to animate", () => {
    const { model } = diagram([vertex("note", [0, 0], "shape=note")]);
    expect(() => generateMotionSteps(model, pageRoles(model))).toThrow(/nothing to animate.*manual/i);
  });

  it("rejects a graph whose draft would exceed the step limit", () => {
    const { model } = diagram(Array.from({ length: MAX_STEPS }, (_, i) => [
      vertex(`n${i}`, [i * 160, 0]),
      ...(i === 0 ? [] : [edge(`e${i}`, `n${i - 1}`, `n${i}`)]),
    ]).flat());
    expect(() => generateMotionSteps(model, pageRoles(model))).toThrow(new RegExp(`${MAX_STEPS} steps.*manual`, "i"));
  });

  it("rejects a long stagger even when the draft fits the step limit", () => {
    const { model } = diagram(Array.from({ length: MAX_TOTAL_MS / 100 }, (_, i) => vertex(`n${i}`, [i * 160, 0])));
    expect(() => generateMotionSteps(model, pageRoles(model))).toThrow(new RegExp(`maximum ${MAX_TOTAL_MS} ms.*manual`, "i"));
  });
});
