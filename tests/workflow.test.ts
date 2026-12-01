import { describe, expect, it } from "vitest";
import { drawmeWorkflow } from "../src/workflow";

const refs = { diagramTypes: null, xmlAuthoring: null, stylePresets: null, mermaidAuthoring: null };
const brief = "a system context diagram for architects";
const workflow = drawmeWorkflow(brief, "assets/references", { available: true, version: "32.4.1" }, refs);

function section(start: string, end: string, message = workflow): string {
  const first = message.indexOf(start);
  expect(first, start).toBeGreaterThanOrEqual(0);
  const last = message.indexOf(end, first + start.length);
  expect(last, end).toBeGreaterThan(first);
  return message.slice(first, last);
}

describe("drawmeWorkflow reader brief", () => {
  it("sets the reader task and a display-width assumption before authoring", () => {
    const plan = section("2. **Plan**", "3. **Author**");
    expect(plan).toMatch(/one reader question/i);
    expect(plan).toMatch(/type and scope/i);
    expect(plan).toMatch(/source → target.*(?:action|purpose)/i);
    expect(plan).toMatch(/display width.*assumption/i);
    expect(plan).toMatch(/scope and meaning before arranging cells/i);
    expect(plan).toMatch(/retain ER keys and cardinality and sequence message order/i);
  });

  it("requests an attached whole-page view at the planned width for each pass", () => {
    const preview = section("5. **Visual review", "Pass 1 — fit and sizing");
    expect(preview).toMatch(/`drawio_export`.*`mode: "preview"`.*`width`.*recorded display width/i);
    expect(preview).toMatch(/whole page.*at that width/i);
    expect(preview).toMatch(/intended-size legibility.*unverified/i);
    const fit = section("Pass 1 — fit and sizing", "Pass 2 — element placement");
    expect(fit).toMatch(/at the intended display width/i);
    expect(fit).toMatch(/size boxes for their text before fitting/i);
  });

  it("prioritizes traceability and meaningful terminals over cosmetic routing", () => {
    const connections = section("Pass 3 — connections", "Pass 4 — typography");
    expect(connections).toMatch(/traceability.*before symmetry/i);
    expect(connections).toMatch(/named relationship.*condition.*before consulting the source/i);
    expect(connections).toMatch(/ER row-level terminals/i);
    expect(connections).toMatch(/separate parallel paths or adjust waypoints before moving good endpoints/i);
    expect(connections).toMatch(/layered placement on a copy of hand-authored XML only; never relayout an already placed Mermaid import/i);
    expect(connections).toMatch(/unchecked auto-route.*not.*clean/i);
  });

  it("checks actual contrast and non-color cues at reading size", () => {
    const holistic = section("Pass 4 — typography", "Image NOT attached");
    expect(holistic).toMatch(/smallest meaningful label.*at the recorded width/i);
    expect(holistic).toMatch(/actual backgrounds.*muted.*secondary/i);
    expect(holistic).toMatch(/4\.5:1.*ordinary text.*3:1.*large text.*3:1.*essential graphics/i);
    expect(holistic).toMatch(/name, shape, or line pattern/i);
    expect(holistic).toMatch(/do not invent measured ratios/i);
  });

  it("applies the same width and evidence rules to validated replacement previews", () => {
    const correction = section("6. **Fix and verify", "7. **Correction limit**");
    expect(correction).toMatch(/validate.*`drawio_export`.*`mode: "preview"`.*`width`.*same recorded display width/i);
    expect(correction).toMatch(/whole page.*intended-size legibility.*unverified/i);
    expect(correction).toMatch(/comparable prior attachment.*same viewing size/i);
    expect(correction).toMatch(/scores.*complete variants of the same graph/i);
  });

  it("uses structural review instead of judging a missing image", () => {
    const fallback = section("Image NOT attached", "6. **Fix and verify");
    expect(fallback).toMatch(/skip the visual passes.*do not describe or judge renders/i);
    expect(fallback).toMatch(/`drawio_validate`.*`drawio_explain`/i);
    expect(fallback).toMatch(/legibility.*contrast.*routing.*unverified/i);
  });

  it("keeps work local and marks rendered checks unverified without a CLI", () => {
    const noCli = drawmeWorkflow(brief, "assets/references", { available: false }, refs);
    const fallback = section("1. **CLI status", "2. **Plan**", noCli);
    expect(fallback).toMatch(/author and validate.*skip conversion, layout, previews, visual review, and exports/i);
    expect(fallback).toMatch(/rendered checks.*unverified/i);
    expect(fallback).toMatch(/do not use an external service/i);
  });

  it("does not carry the review width into final export unless requested", () => {
    const delivery = section("9. **Final export**", "Failure handling");
    expect(delivery).toMatch(/`mode: "final"`.*default PNG/i);
    expect(delivery).toMatch(/do not carry the review width into final export unless requested/i);
  });

  it("includes a short identification and essential relationships for web delivery", () => {
    const delivery = section("9. **Final export**", "Failure handling");
    expect(delivery).toMatch(/web publication.*short identification.*text account.*essential relationships/i);
  });
});
