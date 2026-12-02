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
});
