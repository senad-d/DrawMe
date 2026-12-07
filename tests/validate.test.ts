import { describe, it, expect, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as motion from "../src/motion";
import { MOTION_TAG } from "../src/motion-contract";
import { MIN_OUTER_MARGIN, type ValidateResult, validateFile, validateXml } from "../src/validate";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open), readFile: vi.fn(fs.readFile) };
});

function graph(cells: string, modelAttributes = ""): string {
  return `<mxGraphModel ${modelAttributes}><root>
    <mxCell id="0"/>
    <mxCell id="1" parent="0"/>
    ${cells}
  </root></mxGraphModel>`;
}

/** Wrap a set of <mxCell> lines in a minimal valid .drawio document. */
function doc(cells: string, modelAttributes = ""): string {
  return `<mxfile><diagram name="Page-1">${graph(cells, modelAttributes)}</diagram></mxfile>`;
}

const vertex = (id: string, x: number, y: number, w = 80, h = 40, style = "", value = id) =>
  `<mxCell id="${id}" vertex="1" parent="1" value="${value}" style="${style}"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`;

const edge = (id: string, source: string, target: string, style = "", value = "") =>
  `<mxCell id="${id}" edge="1" parent="1" source="${source}" target="${target}" style="${style}" value="${value}"><mxGeometry relative="1" as="geometry"/></mxCell>`;

const routedEdge = (id: string, source: string, target: string, x: number, y: number) =>
  `<mxCell id="${id}" edge="1" parent="1" source="${source}" target="${target}"><mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="${x}" y="${y}"/></Array></mxGeometry></mxCell>`;

const hasDiagnostic = (diagnostics: string[], suffix: string) => diagnostics.some((diagnostic) => diagnostic.endsWith(suffix));

describe("validateXml", () => {
  it("passes a clean two-node, one-waypointed-edge diagram when page dimensions are omitted", () => {
    const result = validateXml(doc(vertex("a", 0, 0) + vertex("b", 200, 0) + routedEdge("e1", "a", "b", 140, 20)));
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.observations).toContain(
      "page 'Page-1': page dimensions are omitted or invalid; boundary, outer-margin, and empty-space checks require both pageWidth and pageHeight",
    );
  });

  it("validates animated SVG connector controls and portable page sequences", () => {
    const animation = JSON.stringify({
      animation: {
        loop: false,
        steps: [
          { opacity: { cells: ["a"], value: 0 } },
          { fadeIn: { cells: ["a"], delay: 500 } },
        ],
      },
    }).replaceAll('"', "&quot;");
    const animated = `<mxfile><diagram name="Animated"><mxGraphModel><root>
      <UserObject label="" id="0" animation="${animation}"><mxCell/></UserObject>
      <mxCell id="1" parent="0"/>
      ${vertex("a", 0, 0)}${vertex("b", 200, 0)}
      ${routedEdge("flow", "a", "b", 140, 20).replace(">", ' style="flowAnimation=1;flowAnimationDuration=1200;flowAnimationDirection=reverse;">')}
    </root></mxGraphModel></diagram></mxfile>`;
    const result = validateXml(animated);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.observations).toContain(
      "page 'Animated': 1 connector(s) use persistent flow animation; SVG preserves it, static formats do not: 'flow'",
    );
    expect(result.observations).toContain(
      "page 'Animated': page animation contains 2 step(s); standalone animated SVG supports visibility, opacity, fade, and wait actions",
    );

    const invalid = validateXml(
      doc(
        vertex("a", 0, 0) +
          vertex("b", 200, 0) +
          edge("bad", "a", "b", "flowAnimation=1;flowAnimationDuration=fast;flowAnimationDirection=sideways"),
      ),
    );
    expect(invalid.errors).toContain(
      "page 'Page-1': edge 'bad' has invalid flowAnimationDuration 'fast' (expected a positive millisecond value)",
    );
    expect(invalid.errors).toContain("page 'Page-1': edge 'bad' has invalid flowAnimationDirection 'sideways'");
  });

  it("warns when page animation effects cannot be compiled to standalone SVG", () => {
    const animation = JSON.stringify({ animation: { steps: [{ highlight: { cells: ["a"] } }] } }).replaceAll(
      '"',
      "&quot;",
    );
    const xml = `<mxfile><diagram name="Animated"><mxGraphModel><root>
      <UserObject label="" id="0" animation="${animation}"><mxCell/></UserObject>
      <mxCell id="1" parent="0"/>${vertex("a", 0, 0)}
    </root></mxGraphModel></diagram></mxfile>`;
    expect(validateXml(xml).warnings).toContain(
      "page 'Animated': page animation step 1 action 'highlight' is not supported in standalone animated SVG",
    );
  });

  it("warns when edges are auto-routed and cannot be route-checked", () => {
    const result = validateXml(doc(vertex("a", 0, 0) + vertex("b", 200, 0) + edge("e1", "a", "b")));
    expect(result.warnings).toContain(
      "page 'Page-1': 1 auto-routed edge(s) cannot be route-checked (no explicit waypoints): 'e1'; add waypoints and pinned anchors, or verify their routing visually",
    );
  });

  it("flags duplicate IDs, dangling endpoints, reserved IDs, and broken parents with page context", () => {
    const duplicate = validateXml(doc(vertex("a", 0, 0) + vertex("a", 200, 0)));
    expect(duplicate.errors).toContain("page 'Page-1': duplicate id 'a'");

    const dangling = validateXml(doc(vertex("a", 0, 0) + edge("e1", "a", "ghost")));
    expect(dangling.errors).toContain("page 'Page-1': edge 'e1' target 'ghost' does not exist");

    const reserved = validateXml(doc(vertex("1", 0, 0)));
    expect(hasDiagnostic(reserved.errors, "cell '1' reuses reserved id 0/1")).toBe(true);

    const brokenParent = validateXml(
      doc(`<mxCell id="a" vertex="1" parent="nope"><mxGeometry x="0" y="0" width="80" height="40" as="geometry"/></mxCell>`),
    );
    expect(brokenParent.errors).toContain("page 'Page-1': cell 'a' parent 'nope' does not exist");
  });

  it("rejects missing or invalid vertex geometry", () => {
    const missing = validateXml(doc(`<mxCell id="a" vertex="1" parent="1" value="a"/>`));
    expect(missing.errors).toContain("page 'Page-1': vertex 'a' has missing/invalid geometry");

    const invalid = validateXml(
      doc(`<mxCell id="invalid" vertex="1" parent="1"><mxGeometry x="abc" y="0" width="80" height="40" as="geometry"/></mxCell>`),
    );
    expect(invalid.errors).toContain("page 'Page-1': vertex 'invalid' has missing/invalid geometry");
  });

  it("rejects missing and malformed edge geometry", () => {
    const nodes = vertex("a", 0, 0) + vertex("b", 200, 0);
    const missing = validateXml(
      doc(nodes + `<mxCell id="missing" edge="1" parent="1" source="a" target="b"/>`),
    );
    expect(missing.errors).toContain("page 'Page-1': edge 'missing' has missing geometry");

    for (const geometry of [
      `<mxGeometry as="geometry"/>`,
      `<mxGeometry relative="1"/>`,
      `<mxGeometry relative="0" as="geometry"/>`,
      `<mxGeometry relative="1" as="notGeometry"/>`,
    ]) {
      const malformed = validateXml(
        doc(nodes + `<mxCell id="bad" edge="1" parent="1" source="a" target="b">${geometry}</mxCell>`),
      );
      expect(malformed.errors).toContain(
        "page 'Page-1': edge 'bad' geometry must have relative='1' and as='geometry'",
      );
    }
  });

  it("warns on overlapping siblings, negative positions, and non-positive sizes", () => {
    const result = validateXml(
      doc(vertex("a", -10, 0, 100, 100) + vertex("b", 50, 50, 100, 100) + vertex("small", 250, 0, 0, -1)),
    );
    expect(result.warnings).toContain("page 'Page-1': vertices 'a' and 'b' overlap");
    expect(hasDiagnostic(result.warnings, "vertex 'a' negative position (-10,0)")).toBe(true);
    expect(hasDiagnostic(result.warnings, "vertex 'small' non-positive size 0x-1")).toBe(true);
    expect(result.score).toMatchObject({ total: 5, overlaps: 1 });
  });

  it("does not treat container children as sibling overlaps", () => {
    const container = `<mxCell id="grp" vertex="1" parent="1"><mxGeometry x="0" y="0" width="400" height="400" as="geometry"/></mxCell>`;
    const child = `<mxCell id="c" vertex="1" parent="grp"><mxGeometry x="10" y="10" width="80" height="40" as="geometry"/></mxCell>`;
    const result = validateXml(doc(container + child));
    expect(result.warnings.filter((warning) => warning.includes("overlap"))).toEqual([]);
  });

  it("warns when a nested child visibly exceeds its container", () => {
    const container = `<mxCell id="grp" vertex="1" parent="1"><mxGeometry x="20" y="20" width="200" height="120" as="geometry"/></mxCell>`;
    const child = `<mxCell id="c" vertex="1" parent="grp"><mxGeometry x="170" y="90" width="60" height="50" as="geometry"/></mxCell>`;
    const result = validateXml(doc(container + child, `page="1" pageWidth="400" pageHeight="220"`));
    expect(result.warnings).toContain(
      "page 'Page-1': vertex 'c' extends beyond parent 'grp' (right, bottom)",
    );
  });

  it("excludes intentional relative border ports and relative edge labels from containment checks", () => {
    const container = `<mxCell id="grp" vertex="1" parent="1"><mxGeometry x="20" y="20" width="200" height="120" as="geometry"/></mxCell>`;
    const port = `<mxCell id="port" value="p" style="shape=mxgraph.sysml.port;fontSize=8;" vertex="1" parent="grp"><mxGeometry x="1" y="0.5" width="20" height="20" relative="1" as="geometry"/></mxCell>`;
    const result = validateXml(doc(container + port));
    expect(result.warnings.filter((warning) => warning.includes("extends beyond parent"))).toEqual([]);
    expect(result.warnings.filter((warning) => warning.includes("fontSize"))).toEqual([]);
  });

  it("warns when explicitly waypointed routes pass through vertices or cross", () => {
    const through = validateXml(
      doc(
        vertex("a", 0, 100) +
          vertex("b", 300, 100) +
          vertex("blocker", 140, 90, 80, 60) +
          routedEdge("e1", "a", "b", 180, 120),
      ),
    );
    expect(through.warnings).toContain("page 'Page-1': edge 'e1' routes through vertex 'blocker'");
    expect(through.score).toMatchObject({ total: 20, through: 1 });

    const crossing = validateXml(
      doc(
        vertex("left", 0, 100) +
          vertex("right", 300, 100) +
          vertex("top", 150, 0) +
          vertex("bottom", 150, 250) +
          routedEdge("horizontal", "left", "right", 100, 120) +
          routedEdge("vertical", "top", "bottom", 190, 200),
      ),
    );
    expect(crossing.warnings).toContain("page 'Page-1': edges 'horizontal' and 'vertical' cross");
    expect(crossing.score).toMatchObject({ total: 10, crossings: 1 });
  });

  it("warns when a connector label lands on a bend of its own route or on another connector", () => {
    const orthogonal = "edgeStyle=orthogonalEdgeStyle;fontSize=12;labelBackgroundColor=#ffffff;";
    const labeled = (offset: string, extra = "") =>
      `<mxCell id="e1" edge="1" parent="1" source="user" target="hub" value="commands" style="${orthogonal}exitX=0.5;exitY=1;entryX=0.5;entryY=0;"><mxGeometry relative="1" as="geometry">${offset}<Array as="points"><mxPoint x="40" y="120"/><mxPoint x="340" y="120"/></Array></mxGeometry></mxCell>${extra}`;
    const shapes = vertex("user", 0, 0) + vertex("hub", 300, 200);
    const onBend = "edge label 'e1' likely sits on a bend or another segment of its own connector";

    // Centered on its horizontal run: the background color handles the line underneath.
    expect(validateXml(doc(shapes + labeled(""))).warnings.some((warning) => warning.includes(onBend))).toBe(false);
    // An offset that pushes the text onto the vertical leg of its own route.
    const pushed = validateXml(doc(shapes + labeled('<mxPoint x="-150" y="-15" as="offset"/>')));
    expect(pushed.warnings.some((warning) => warning.includes(onBend))).toBe(true);

    // Another connector whose vertical leg runs through the label.
    const crossing = `<mxCell id="e2" edge="1" parent="1" source="side" target="hub" style="${orthogonal}exitX=0.5;exitY=1;entryX=0;entryY=0.5;"><mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="190" y="60"/><mxPoint x="190" y="220"/></Array></mxGeometry></mxCell>`;
    const both = validateXml(doc(shapes + vertex("side", 150, -100) + labeled("", crossing)));
    expect(hasDiagnostic(both.warnings, "edge label 'e1' likely overlaps edge 'e2'")).toBe(true);
  });

  it("ignores collinear waypoints and 1px jogs when checking label placement", () => {
    const style = "edgeStyle=orthogonalEdgeStyle;fontSize=12;labelBackgroundColor=#ffffff;exitX=1;exitY=0.5;entryX=0;entryY=0.5;";
    const jog = `<mxCell id="e1" edge="1" parent="1" source="a" target="b" value="YES" style="${style}"><mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="160" y="20"/><mxPoint x="160" y="21"/></Array></mxGeometry></mxCell>`;
    const result = validateXml(doc(vertex("a", 0, 0) + vertex("b", 240, 1) + jog));
    expect(result.warnings.filter((warning) => warning.includes("edge label"))).toEqual([]);
  });

  it("reports likely route-through for auto-routed edges as a preview observation", () => {
    const result = validateXml(
      doc(vertex("a", 0, 0) + vertex("b", 400, 0) + vertex("blocker", 180, 0, 80, 40) + edge("e1", "a", "b")),
    );
    expect(result.observations).toContain(
      "page 'Page-1': edge 'e1' may pass over vertex 'blocker' (predicted from the direct line; verify in the preview, then add waypoints or move the shape if needed)",
    );
    expect(result.warnings.some((warning) => warning.includes("1 auto-routed edge(s) cannot be route-checked"))).toBe(true);

    const clear = validateXml(
      doc(vertex("a", 0, 0) + vertex("b", 400, 0) + vertex("aside", 180, 200, 80, 60) + edge("e1", "a", "b")),
    );
    expect(clear.observations.filter((observation) => observation.includes("may pass over"))).toEqual([]);
  });

  it("flags source and target anchors that face away from their peers", () => {
    const sourceWrong = validateXml(
      doc(vertex("a", 0, 0) + vertex("b", 0, 200) + edge("e1", "a", "b", "exitX=0.5;exitY=0")),
    );
    expect(sourceWrong.warnings).toContain(
      "page 'Page-1': edge 'e1': source exit pinned to top but target is below; re-pin to bottom (exitX=0.5;exitY=1) to shorten the route and reduce bends",
    );
    expect(sourceWrong.score).toMatchObject({ total: 8, anchors: 1 });

    const targetWrong = validateXml(
      doc(vertex("a", 0, 0) + vertex("b", 0, 200) + edge("e1", "a", "b", "entryX=0.5;entryY=1")),
    );
    expect(targetWrong.warnings).toContain(
      "page 'Page-1': edge 'e1': target entry pinned to bottom but source is above; re-pin to top (entryX=0.5;entryY=0) to shorten the route and reduce bends",
    );
    expect(targetWrong.score).toMatchObject({ total: 8, anchors: 1 });
  });

  it("does not flag correctly pinned, unpinned, or relative-port anchors", () => {
    const correct = validateXml(
      doc(
        vertex("a", 0, 0) +
          vertex("b", 0, 200) +
          edge("e1", "a", "b", "exitX=0.5;exitY=1;entryX=0.5;entryY=0"),
      ),
    );
    expect(correct.warnings.filter((warning) => warning.endsWith("reduce bends"))).toEqual([]);

    const unpinned = validateXml(doc(vertex("a", 0, 0) + vertex("b", 0, 200) + edge("e1", "a", "b")));
    expect(unpinned.warnings.filter((warning) => warning.endsWith("reduce bends"))).toEqual([]);

    const detoured = `<mxCell id="detour" edge="1" parent="1" source="a" target="b" style="entryX=0;entryY=0.5;"><mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="-100" y="220"/></Array></mxGeometry></mxCell>`;
    const waypointFacing = validateXml(doc(vertex("a", 300, 0) + vertex("b", 0, 200) + detoured));
    expect(waypointFacing.warnings.filter((warning) => warning.endsWith("reduce bends"))).toEqual([]);

    const container = vertex("box", 0, 0, 200, 120);
    const port = `<mxCell id="port" vertex="1" parent="box"><mxGeometry x="0.5" y="1" width="10" height="10" relative="1" as="geometry"/></mxCell>`;
    const relativePort = validateXml(
      doc(container + port + vertex("b", 0, 250) + edge("e1", "port", "b", "exitX=0.5;exitY=0")),
    );
    expect(relativePort.warnings.filter((warning) => warning.endsWith("reduce bends"))).toEqual([]);
  });

  it("warns on right and bottom page overflow", () => {
    const result = validateXml(
      doc(vertex("outside", 250, 170, 80, 60), `page="1" pageScale="1" pageWidth="300" pageHeight="200"`),
    );
    expect(result.warnings).toContain("page 'Page-1': content extends beyond right page boundary by 30px");
    expect(result.warnings).toContain("page 'Page-1': content extends beyond bottom page boundary by 30px");
  });

  it("includes explicit waypoints and practical explicit edge-label boxes in content bounds", () => {
    const nodes = vertex("a", 20, 80) + vertex("b", 300, 80);
    const routed = routedEdge("e1", "a", "b", 410, 210);
    const waypointResult = validateXml(
      doc(nodes + routed, `page="1" pageWidth="400" pageHeight="200"`),
    );
    expect(waypointResult.warnings).toContain(
      "page 'Page-1': content extends beyond right page boundary by 10px",
    );
    expect(waypointResult.warnings).toContain(
      "page 'Page-1': content extends beyond bottom page boundary by 10px",
    );

    const label = `<mxCell id="label" value="routed label" style="edgeLabel;" vertex="1" parent="e2"><mxGeometry width="80" height="20" relative="1" as="geometry"><mxPoint x="230" y="0" as="offset"/></mxGeometry></mxCell>`;
    const labelResult = validateXml(
      doc(nodes + routedEdge("e2", "a", "b", 200, 100) + label, `page="1" pageWidth="400" pageHeight="200"`),
    );
    expect(labelResult.warnings.some((warning) => warning.includes("right page boundary"))).toBe(true);
  });

  it("accepts content with the documented minimum page margin and applies pageScale", () => {
    const result = validateXml(
      doc(
        vertex("top-left", 20, 20) + vertex("bottom-right", 300, 140),
        `page="1" pageWidth="400" pageHeight="200"`,
      ),
    );
    expect(result.warnings).toEqual([]);
    expect(MIN_OUTER_MARGIN).toBe(20);

    const scaled = validateXml(
      doc(
        vertex("scaled-top-left", 20, 20) + vertex("scaled-bottom-right", 300, 140),
        `page="1" pageScale="2" pageWidth="200" pageHeight="100"`,
      ),
    );
    expect(scaled.warnings).toEqual([]);
  });

  it("warns when outer margins are too small", () => {
    const result = validateXml(
      doc(vertex("tight", 10, 10, 380, 180), `page="1" pageWidth="400" pageHeight="200"`),
    );
    expect(result.warnings).toContain(
      "page 'Page-1': content outer margin is below 20px (left 10px, top 10px, right 10px, bottom 10px)",
    );
  });

  it("warns conservatively when the page is substantially larger than its content", () => {
    const result = validateXml(
      doc(vertex("small", 100, 100, 100, 50), `page="1" pageWidth="1000" pageHeight="800"`),
    );
    expect(result.warnings).toContain(
      "page 'Page-1': canvas has excessive empty space (content 100x50px within 1000x800px page)",
    );
  });

  it("documents omitted page dimensions and infinite-canvas behavior without boundary warnings", () => {
    const omitted = validateXml(doc(vertex("far", 5000, 5000)));
    expect(omitted.warnings.filter((warning) => warning.includes("page boundary"))).toEqual([]);
    expect(omitted.observations.some((observation) => observation.includes("page dimensions are omitted"))).toBe(true);

    const infinite = validateXml(doc(vertex("far", 5000, 5000), `page="0" pageWidth="100" pageHeight="100"`));
    expect(infinite.warnings.filter((warning) => warning.includes("page boundary"))).toEqual([]);
    expect(infinite.observations.some((observation) => observation.includes("infinite canvas"))).toBe(true);
  });

  it("keeps diagnostics page-specific in multi-page files", () => {
    const xml = `<mxfile>
      <diagram name="Clean"><mxGraphModel page="1" pageWidth="200" pageHeight="100"><root><mxCell id="0"/><mxCell id="1" parent="0"/>${vertex("a", 20, 20)}</root></mxGraphModel></diagram>
      <diagram name="Overflow"><mxGraphModel page="1" pageWidth="200" pageHeight="100"><root><mxCell id="0"/><mxCell id="1" parent="0"/>${vertex("b", 180, 80)}</root></mxGraphModel></diagram>
    </mxfile>`;
    const result = validateXml(xml);
    expect(result.warnings.some((warning) => warning.startsWith("page 'Overflow':") && warning.includes("right page boundary"))).toBe(true);
    expect(result.warnings.some((warning) => warning.startsWith("page 'Overflow':") && warning.includes("bottom page boundary"))).toBe(true);
    expect(result.warnings.some((warning) => warning.startsWith("page 'Clean':") && warning.includes("boundary"))).toBe(false);
  });

  it("reports conservative small-font and long-unwrapped-label warnings", () => {
    const smallNode = vertex("tiny", 0, 0, 80, 40, "fontSize=8;", "Tiny");
    const narrowLong = vertex(
      "long",
      200,
      0,
      120,
      40,
      "rounded=1;",
      "This label is definitely much too long for this narrow node",
    );
    const labeledEdge = edge("e1", "tiny", "long", "fontSize=8;", "HTTP");
    const result = validateXml(doc(smallNode + narrowLong + labeledEdge));
    expect(result.warnings).toContain("page 'Page-1': vertex 'tiny' has very small explicit fontSize 8px");
    expect(result.warnings).toContain(
      "page 'Page-1': connector label 'e1' has very small explicit fontSize 8px",
    );
    expect(result.warnings).toContain(
      "page 'Page-1': vertex 'long' has a long label in narrow geometry without whiteSpace=wrap",
    );

    const thresholds = validateXml(
      doc(
        vertex("node10", 0, 100, 80, 40, "fontSize=10;", "Node") +
          vertex("node11", 200, 100, 80, 40, "fontSize=11;", "Node") +
          edge("edge9", "node10", "node11", "fontSize=9;", "9") +
          edge("edge10", "node10", "node11", "fontSize=10;", "10"),
      ),
    );
    expect(thresholds.warnings).toContain("page 'Page-1': vertex 'node10' has very small explicit fontSize 10px");
    expect(thresholds.warnings).toContain(
      "page 'Page-1': connector label 'edge9' has very small explicit fontSize 9px",
    );
    expect(thresholds.warnings.some((warning) => warning.includes("vertex 'node11'") && warning.includes("fontSize"))).toBe(false);
    expect(thresholds.warnings.some((warning) => warning.includes("label 'edge10'") && warning.includes("fontSize"))).toBe(false);
  });

  it("normalizes HTML-like label markup without counting tags or line breaks as visible text", () => {
    const formattedShort = vertex(
      "formatted",
      0,
      0,
      120,
      40,
      "rounded=1;",
      "&lt;span data-description='this attribute is intentionally much longer than the label'&gt;Short&lt;/span&gt;",
    );
    const multiline = vertex(
      "multiline",
      200,
      0,
      120,
      40,
      "rounded=1;",
      "A deliberately lengthy first line&lt;br /&gt;A deliberately lengthy second line",
    );
    const result = validateXml(doc(formattedShort + multiline));
    expect(result.warnings.filter((warning) => warning.includes("long label"))).toEqual([]);
  });

  it("does not claim to analyze dense auto-routed connector crossings without waypoints", () => {
    const nodes = Array.from({ length: 6 }, (_, index) => vertex(`n${index}`, (index % 3) * 200, Math.floor(index / 3) * 160)).join("");
    const edges = [
      edge("e1", "n0", "n5"),
      edge("e2", "n2", "n3"),
      edge("e3", "n1", "n4"),
      edge("e4", "n0", "n4"),
    ].join("");
    const result = validateXml(doc(nodes + edges));
    expect(result.warnings.filter((warning) => warning.includes(" cross") || warning.includes("routes through"))).toEqual([]);
    expect(
      result.warnings.some((warning) =>
        warning.includes("4 auto-routed edge(s) cannot be route-checked (no explicit waypoints): 'e1', 'e2', 'e3', 'e4'"),
      ),
    ).toBe(true);
  });

  it("warns when an edge label likely overlaps a vertex, keyed on the estimated label box", () => {
    const nodes = vertex("a", 0, 100) + vertex("b", 400, 100) + vertex("victim", 200, 30);
    const labeled = (offsetY: number) =>
      `<mxCell id="e1" edge="1" parent="1" source="a" target="b" value="DATA TRANSFER" style="labelBackgroundColor=#ffffff;"><mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="240" y="120"/></Array><mxPoint as="offset" x="0" y="${offsetY}"/></mxGeometry></mxCell>`;
    const overlapping = validateXml(doc(nodes + labeled(-60)));
    expect(overlapping.warnings).toContain("page 'Page-1': edge label 'e1' likely overlaps vertex 'victim'");

    const clear = validateXml(doc(nodes + labeled(60)));
    expect(clear.warnings.filter((warning) => warning.includes("likely overlaps"))).toEqual([]);
  });

  it("warns when an inline edge label has neither an offset nor a background", () => {
    const nodes = vertex("a", 0, 0) + vertex("b", 200, 0);
    const bare = validateXml(doc(nodes + edge("e1", "a", "b", "", "HTTP")));
    expect(bare.warnings).toContain(
      "page 'Page-1': edge 'e1' label sits directly on its line; add an offset or labelBackgroundColor",
    );

    const backgrounded = validateXml(doc(nodes + edge("e1", "a", "b", "labelBackgroundColor=#ffffff;", "HTTP")));
    expect(backgrounded.warnings.filter((warning) => warning.includes("sits directly on its line"))).toEqual([]);
  });

  it("keeps the checked-in examples warning-free", () => {
    const examples = readdirSync(resolve("example")).filter((name) => name.endsWith(".drawio")).sort();
    expect(examples.length).toBeGreaterThan(0);
    for (const name of examples) {
      const result = validateXml(readFileSync(resolve("example", name), "utf8"));
      expect.soft(result, name).toMatchObject({ complete: true, errors: [], warnings: [] });
    }
  });

  it("reports compressed and missing page models", () => {
    const compressed = validateXml(`<mxfile><diagram name="Packed">compressed-data</diagram></mxfile>`);
    expect(compressed.warnings).toContain("page 'Packed': compressed, skipped (cannot lint)");

    const empty = validateXml(`<mxfile><diagram name="Empty"/></mxfile>`);
    expect(empty.errors).toContain("page 'Empty': no <mxGraphModel>");
  });
});

// View the existing functions through the planned signatures so these regressions can run before the fix.
type Limits = Partial<Record<"maxBytes" | "maxPages" | "maxCellsPerPage" | "maxWork" | "maxDiagnostics", number>>;
const validateWithLimits: (xml: string, limits: Limits) => ValidateResult = validateXml;
const validateFileWithLimits: (path: string, limits: Limits) => Promise<ValidateResult> = validateFile;

function expectIncomplete(result: ValidateResult, limit: "bytes" | "pages" | "cells" | "work" | "diagnostics") {
  const diagnostics = [...result.errors, ...result.warnings, ...result.observations];
  expect.soft({ ...result, explanation: diagnostics.join("\n") }).toMatchObject({
    complete: false,
    limit,
    explanation: expect.stringMatching(/limit|budget|incomplete|exceed|stop|exhaust/i),
  });
  return diagnostics;
}

const twoPages = (first: string, second: string) =>
  `<mxfile><diagram name="First">${first}</diagram><diagram name="Second">${second}</diagram></mxfile>`;

const xmlAttribute = (value: unknown) => JSON.stringify(value).replaceAll('"', "&quot;");

function timeline(attribute: "animation" | "drawmeMotion", data: unknown): string {
  const nodes = Array.from({ length: 10 }, (_, n) => vertex(`n${n}`, n * 100, 0)).join("");
  return doc(nodes).replace('<mxCell id="0"/>', `<mxCell id="0" ${attribute}="${xmlAttribute(data)}"/>`);
}

describe("validation budgets", () => {
  it("caps UTF-8 bytes before parsing in-memory XML", () => {
    const xml = doc(vertex("n", 20, 20, 80, 40, "", "résumé"));
    expectIncomplete(validateWithLimits(xml, { maxBytes: Buffer.byteLength(xml) - 1 }), "bytes");
    expect.soft(validateWithLimits(xml, { maxBytes: Buffer.byteLength(xml) })).toMatchObject({ complete: true, errors: [] });
  });

  it("passes the byte cap to file intake and refuses a nonregular input distinctly", async () => {
    const dir = await mkdtemp(join(tmpdir(), "drawme-validate-"));
    try {
      const input = join(dir, "graph.drawio");
      const xml = doc(vertex("n", 20, 20));
      await writeFile(input, xml);
      vi.mocked(readFile).mockClear();
      vi.mocked(open).mockClear();
      expectIncomplete(await validateFileWithLimits(input, { maxBytes: Buffer.byteLength(xml) - 1 }), "bytes");
      const directory = await validateFileWithLimits(dir, {});
      expect.soft(directory.errors.join("\n")).toMatch(/not a regular file/i);
      expect.soft(directory).not.toHaveProperty("limit", "bytes");
      expect.soft(open).not.toHaveBeenCalled();
      expect.soft(readFile).not.toHaveBeenCalled();
      expect(await validateFileWithLimits(input, { maxBytes: Buffer.byteLength(xml) })).toMatchObject({ complete: true, errors: [] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("stops admitting pages when the document page cap is reached", () => {
    const second = graph('<mxCell id="late" parent="missing"/>');
    const findings = expectIncomplete(validateWithLimits(twoPages(graph(""), second), { maxPages: 1 }), "pages");
    expect(findings.join("\n")).not.toContain("'late'");
  });

  it("reports cells as the limiting stage of a single over-budget page", () => {
    expectIncomplete(validateWithLimits(doc(vertex("a", 0, 0) + vertex("b", 100, 0)), { maxCellsPerPage: 1 }), "cells");
  });

  it("bounds overlap comparisons on a crowded page even with few findings", () => {
    // Forty nonoverlapping siblings still have 780 candidate pairs in the legacy check.
    const xml = doc(Array.from({ length: 40 }, (_, n) => vertex(`n${n}`, n * 90, 0)).join(""));
    expect.soft(validateXml(xml)).toMatchObject({ errors: [], warnings: [] });
    expectIncomplete(validateWithLimits(xml, { maxWork: 500, maxDiagnostics: 20 }), "work");
  });

  const nested = Array.from({ length: 45 }, (_, n) =>
    vertex(`nested${n}`, 0, 0).replace('parent="1"', `parent="${n === 0 ? "1" : `nested${n - 1}`}"`),
  ).join("");
  it("admits ancestry for untargeted motion cells before starting stored analysis", () => {
    const withoutMotion = doc(vertex("shallow", 200, 0) + nested);
    const spec = xmlAttribute({ steps: [{ effect: "fadeIn", cells: ["shallow"] }] });
    const xml = withoutMotion.replace('<mxCell id="0"/>', `<mxCell id="0" drawmeMotion="${spec}"/>`);
    const analyze = vi.spyOn(motion, "analyzeStoredMotion");
    try {
      const stopped = validateWithLimits(xml, { maxWork: 700 });
      expectIncomplete(stopped, "work");
      expect.soft(stopped.errors.at(-1)).toMatch(/stored motion.*ancestry/);
      expect.soft(analyze).not.toHaveBeenCalled();
      analyze.mockClear();

      expect.soft(validateXml(withoutMotion)).toMatchObject({ complete: true, errors: [] });
      expect.soft(analyze).not.toHaveBeenCalled();

      const admitted = validateXml(xml);
      expect.soft(admitted).toMatchObject({ complete: true, errors: [] });
      expect.soft(admitted.observations.join("\n")).toContain("stored motion has 1 step(s)");
      expect(analyze).toHaveBeenCalledTimes(1);
    } finally {
      analyze.mockRestore();
    }
  });

  const routed = (id: string, y: number) => {
    const points = Array.from({ length: 36 }, (_, n) => `<mxPoint x="${100 + n * 10}" y="${y + 20}"/>`).join("");
    return vertex(`${id}start`, 0, y) + vertex(`${id}end`, 500, y) +
      `<mxCell id="${id}" edge="1" parent="1" source="${id}start" target="${id}end"><mxGeometry relative="1" as="geometry"><Array as="points">${points}</Array></mxGeometry></mxCell>`;
  };
  const nativeSteps = Array.from({ length: 160 }, (_, n) => ({
    [n % 2 ? "fadeIn" : "fadeOut"]: { cells: ["*"], delay: 10 },
  }));
  const motionSteps = Array.from({ length: 160 }, () => ({
    effect: "highlight", cells: Array.from({ length: 10 }, (_, n) => `n${n}`), duration: 10,
  }));

  it("charges enhanced repeated keypoints before analyzing the tagged spec", () => {
    const steps = motionSteps.slice(0, 8);
    const ordinary = timeline("drawmeMotion", [MOTION_TAG, { steps }]);
    const repeated = timeline("drawmeMotion", [MOTION_TAG, { steps: steps.map((step) => ({ ...step, repeat: 16 })) }]);
    const analyze = vi.spyOn(motion, "analyzeStoredMotion");
    try {
      const stopped = validateWithLimits(repeated, { maxWork: 2600 });
      expectIncomplete(stopped, "work");
      expect(stopped.errors.at(-1)).toContain("during stored motion analysis");
      expect(analyze).not.toHaveBeenCalled();
      expect(validateWithLimits(ordinary, { maxWork: 2600 })).toMatchObject({ complete: true, errors: [] });
      expect(analyze).toHaveBeenCalledTimes(1);
      expect(validateXml(repeated)).toMatchObject({ complete: true, errors: [] });
    } finally {
      analyze.mockRestore();
    }
  });

  it("checks enhanced chain topology in stored motion without rendered geometry", () => {
    const graph = doc(vertex("a", 0, 0) + vertex("b", 200, 0) + edge("e", "a", "b") + edge("f", "a", "b"));
    const wire = xmlAttribute([MOTION_TAG, { steps: [{ effect: "travel", cells: ["e", "f"], route: "chain" }] }]);
    const tagged = graph.replace('<mxCell id="0"/>', `<mxCell id="0" drawmeMotion="${wire}"/>`);
    expect(validateXml(tagged).errors).toContainEqual(expect.stringContaining("connector 'f' breaks the chain"));
    const directed = tagged.replace('id="f" edge="1" parent="1" source="a" target="b" style=""',
      'id="f" edge="1" parent="1" source="a" target="b" style="startArrow=open;endArrow=none;"');
    const admitted = validateXml(directed);
    expect(admitted.errors).toEqual([]);
    expect(admitted.observations).toContainEqual(expect.stringContaining("stored motion has 1 step(s) lasting 1400ms"));
  });

  it.each([
    ["work across pages", `<mxfile>${`<diagram>${graph("")}</diagram>`.repeat(80)}</mxfile>`, 64],
    ["DOM traversal/depth", doc("<item>".repeat(260) + "</item>".repeat(260)), 128],
    ["ancestor walks", doc(nested), 500],
    ["waypoints and route-segment comparisons", doc(routed("edgeA", 0) + routed("edgeB", 120)), 500],
    ["native animation wildcard expansion", timeline("animation", { animation: { steps: nativeSteps } }), 500],
    ["stored motion analysis", timeline("drawmeMotion", { steps: motionSteps }), 500],
  ] as const)("charges %s to the shared work budget", (_stage, xml, maxWork) => {
    expect.soft(validateXml(xml).errors).toEqual([]);
    expectIncomplete(validateWithLimits(xml, { maxWork }), "work");
  });

  it.each([
    ["sibling overlap comparisons", doc(Array.from({ length: 40 }, (_, n) => vertex(`n${n}`, n * 90, 0)).join("")), 900],
    ["route segment pair comparisons", doc(routed("edgeA", 0) + routed("edgeB", 120)), 1000],
  ] as const)("stops at %s rather than a later pass", (stage, xml, maxWork) => {
    const stopped = validateWithLimits(xml, { maxWork });
    expectIncomplete(stopped, "work");
    expect(stopped.errors.at(-1)).toContain(`during ${stage}`);
  });

  it("caps all retained findings together across pages", () => {
    const first = graph('<mxCell id=bad parent="missing"/>' + vertex("negative", -20, 0));
    const second = graph(vertex("alsoNegative", -20, 0));
    const findings = expectIncomplete(validateWithLimits(twoPages(first, second), { maxDiagnostics: 3 }), "diagnostics");
    expect(findings.length).toBeLessThanOrEqual(3);
  });

  it("stops XML recovery at the diagnostic cap before encountering a fatal tail", () => {
    const body = graph('<mxCell id=unquoted/>'.repeat(4));
    const xml = `<mxfile><diagram>${body}</diagram><unclosed>`;
    const findings = expectIncomplete(validateWithLimits(xml, { maxDiagnostics: 2 }), "diagnostics");
    expect(findings.length).toBeLessThanOrEqual(2);
  });
});

describe("validation structure", () => {
  it("reports a recoverable unquoted attribute as an error while the quoted control is clean", () => {
    const quoted = doc(vertex("sample", 0, 0));
    expect.soft(validateXml(quoted).errors).toEqual([]);
    expect(validateXml(quoted.replace('value="sample"', "value=sample")).errors.join("\n")).toMatch(/attribute|quote/i);
  });

  it.each([
    ["missing root", "<mxGraphModel/>", [/root/i]],
    ["self parent", graph('<mxCell id="self-cell" parent="self-cell"/>'), [/parent|cycle/i, /self-cell/]],
    ["parent cycle", graph('<mxCell id="cycle-a" parent="cycle-b"/><mxCell id="cycle-b" parent="cycle-a"/>'), [/cycle/i, /cycle-a/, /cycle-b/]],
  ] as const)("reports %s without rejecting an empty rooted graph", (_case, model, expected) => {
    expect.soft(validateXml("<diagram><mxGraphModel><root/></mxGraphModel></diagram>").errors).toEqual([]);
    const errors = validateXml(`<diagram>${model}</diagram>`).errors.join("\n");
    for (const diagnostic of expected) expect.soft(errors).toMatch(diagnostic);
  });

  it("validates equivalent bare and wrapped models while still distinguishing compressed XML", () => {
    const model = graph(vertex("bad", 0, 0, 0, 40));
    const wrapped = validateXml(`<mxfile><diagram>${model}</diagram></mxfile>`);
    expect.soft(wrapped.warnings.join("\n")).toContain("non-positive size");
    const normalize = (result: ValidateResult) => ({
      ...result,
      errors: result.errors.map((item) => item.replace(/^page '[^']*': /, "")),
      warnings: result.warnings.map((item) => item.replace(/^page '[^']*': /, "")),
      observations: result.observations.map((item) => item.replace(/^page '[^']*': /, "")),
    });
    expect.soft(normalize(validateXml(model))).toEqual(normalize(wrapped));
    expect(validateXml('<diagram name="Packed">compressed-data</diagram>').warnings.join("\n")).toMatch(/compressed.*skipped/i);
  });
});

describe("validation readability", () => {
  it("scores the finding, not route words in the page name, and keeps wrapper labels equivalent", () => {
    const text = "Long enough to require wrapping for this narrow vertex";
    const plainCell = vertex("tiny", -20, 0, 80, 40, "fontSize=8;", text);
    const plain = validateXml(doc(plainCell));
    const renamed = validateXml(doc(plainCell).replace("Page-1", "routes through"));
    const inner = plainCell.replace('id="tiny" ', "").replace(`value="${text}" `, "");
    const wrapped = validateXml(doc(`<UserObject id="tiny" label="${text}">${inner}</UserObject>`));
    expect.soft(plain.warnings.join("\n")).toMatch(/very small explicit fontSize/);
    expect.soft(plain.warnings.join("\n")).toMatch(/long label.*whiteSpace=wrap/);
    expect.soft(wrapped.warnings).toEqual(plain.warnings);
    expect(renamed.score).toEqual(plain.score);
  });

  it("uses signed normal displacement and the absolute offset for vertical route labels", () => {
    const nodes = vertex("a", 80, 0) + vertex("b", 80, 400) + vertex("victim", 210, 260, 70, 60);
    const labeled = (y: number, offset = "") =>
      `<mxCell id="link" edge="1" parent="1" source="a" target="b" value="DATA" style="exitX=0.5;exitY=1;entryX=0.5;entryY=0;"><mxGeometry relative="1" y="${y}" as="geometry"><Array as="points"><mxPoint x="120" y="220"/></Array>${offset}</mxGeometry></mxCell>`;
    const onLine = /'link' label sits directly on its line/;
    const hitsVertex = /label 'link'.*overlaps vertex 'victim'/;
    const warningsFor = (y: number, offset = "") => validateXml(doc(nodes + labeled(y, offset))).warnings.join("\n");
    const shiftDown = '<mxPoint as="offset" x="0" y="70"/>';
    expect.soft(warningsFor(0)).toMatch(onLine);
    expect.soft(warningsFor(125)).not.toMatch(onLine);
    expect.soft(warningsFor(125)).not.toMatch(hitsVertex);
    expect.soft(warningsFor(-125, shiftDown)).not.toMatch(hitsVertex);
    expect.soft(warningsFor(125, shiftDown)).toMatch(hitsVertex);
    expect(warningsFor(125, '<mxPoint as="offset" x="-125" y="0"/>')).toMatch(onLine);
  });
});

describe("validation stop boundaries", () => {
  it("refuses dense XML before DOM construction without counting tag-like comment text", () => {
    const comment = `<!--${"<item>".repeat(200)}-->`;
    const clean = validateXml(doc(comment), { maxWork: 100 });
    expect(clean).toMatchObject({ complete: true, errors: [] });

    const dense = `<mxfile>${"<item/>".repeat(200)}<unclosed>`;
    const stopped = validateXml(dense, { maxWork: 100 });
    expect(stopped).toMatchObject({ complete: false, limit: "work" });
    expect(stopped.errors.join("\n")).toMatch(/XML markup admission/);
  });

  it("bounds DOM depth even when the parser markup admission check passes", () => {
    const xml = doc("<item>".repeat(260) + "</item>".repeat(260));
    const stopped = validateXml(xml, { maxWork: 300 });
    expect(stopped).toMatchObject({ complete: false, limit: "work" });
    expect(stopped.errors.join("\n")).toMatch(/DOM traversal/);
  });

  it("shares the work allowance between admitted pages and retains completed page findings", () => {
    const model = graph("");
    expect(validateXml(model, { maxWork: 70 }).complete).toBe(true);
    const stopped = validateXml(twoPages(model, model), { maxWork: 70 });
    expect(stopped).toMatchObject({ complete: false, limit: "work" });
    expect(stopped.observations).toEqual([expect.stringContaining("page 'First':")]);
  });

  it.each(["animation", "drawmeMotion"] as const)("keeps only admitted diagnostics from %s under the same cap", (attribute) => {
    const steps = ["missing-first", "missing-second", "missing-third"].map((id) => attribute === "animation"
      ? { fadeIn: { cells: [id] } }
      : { effect: "fadeIn", cells: [id] });
    const xml = timeline(attribute, { steps }).replace('<mxGeometry x="0"', '<mxGeometry x="-20"');
    const stopped = validateXml(xml, { maxDiagnostics: 3 });
    const findings = expectIncomplete(stopped, "diagnostics");
    expect(stopped.warnings).toEqual([expect.stringContaining("'n0' negative position")]);
    expect(stopped.errors).toEqual([expect.stringContaining("missing-first"), expect.stringContaining("Validation incomplete")]);
    expect(findings).toHaveLength(3);
  });

  it("bounds diagnostic text while retaining the parser failure context", () => {
    const xml = doc(`<mxCell id=${"x".repeat(10000)}/>`);
    const [diagnostic] = validateXml(xml).errors;
    expect(diagnostic).toMatch(/malformed XML:.*attribute/);
    expect(diagnostic.length).toBeLessThanOrEqual(1024);
  });
});
