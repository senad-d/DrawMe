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
  it("scopes the no-re-read instruction to guides that actually preloaded", () => {
    const message = drawmeWorkflow("diagram the request handler", "guides", cli, { ...refs, diagramTypes: null });
    const [instructions, references] = message.split("# Packaged references");
    expect(instructions).toMatch(/references (?:marked|shown as) pre-loaded.*do not re-read/i);
    expect(references).toMatch(/could not be pre-loaded.*read `guides\/diagram-types\.md`/i);
    expect(references).toContain(refs.xmlAuthoring);
  });

  it("discloses that source read into Pi may reach a hosted provider despite local rendering", () => {
    const message = drawmeWorkflow("diagram the request handler", "guides", cli, refs);
    const disclosure = message.split("\n").find((line) => /rendering is local/i.test(line));
    expect(disclosure).toMatch(/source.*model context.*may be sent.*hosted provider/i);
  });

  it("uses supported layout tools only when they preserve the chosen composition", () => {
    const message = drawmeWorkflow("trace checkout", "guides", cli, refs);
    const author = message.match(/^3\. \*\*Author\*\*[\s\S]*?(?=^4\. )/m)?.[0];
    expect(author).toContain("`drawio_from_mermaid`");
    expect(author).toContain("`drawio_layout`");
    expect(author).toMatch(/only (?:if|when) .*preserv.*composition/i);
    expect(author).toMatch(/otherwise .*place.*XML/i);
  });

  it("does not waive the source evidence gate when the correction limit is reached", () => {
    const message = drawmeWorkflow("trace this implementation", "guides", cli, refs);
    expect(message).toMatch(/correction limit[^\n]*only if[^\n]*no (?:known )?unsupported or contradicted implementation claims/i);
    expect(message).toMatch(/without (?:offering|presenting) an implementation diagram or exporting it/i);
  });
});
