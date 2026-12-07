import { describe, expect, it } from "vitest";
import { drawmeWorkflow, type WorkflowReferences } from "../src/workflow";

const refs: WorkflowReferences = {
  diagramTypes: "Packaged purpose guide",
  xmlAuthoring: "Packaged XML guide",
  stylePresets: "Packaged style guide",
  mermaidAuthoring: "Packaged Mermaid guide",
};

const cli = { available: true, supportsMermaid: true, supportsLayout: true };

describe("drawmeWorkflow", () => {
  it("delivers the missing guide’s fallback path and the preloaded guide’s content", () => {
    const message = drawmeWorkflow("diagram the request handler", "guides", cli, { ...refs, diagramTypes: null });
    const [, references] = message.split("# Packaged references");
    expect(references).toContain("guides/diagram-types.md");
    expect(references).toContain(refs.xmlAuthoring);
  });

  it("teaches all three motion authoring paths and how to review the sampled storyboard", () => {
    const message = drawmeWorkflow("animate the request flow", "guides", cli, refs);
    const final = message.split("\n").find((line) => line.startsWith("9. **Final export**"));
    expect(final).toMatch(/`auto: true`.*generate.*explicit `steps`.*edit.*`input` alone.*reuse/i);
    expect(final).toMatch(/up to 12.*mid-step.*end.*playback-only/i);
    expect(final).toMatch(/if attached.*if not.*without claiming inspection.*each retry counts/i);
    expect(final).toContain("static PNG fallback");
  });
});
