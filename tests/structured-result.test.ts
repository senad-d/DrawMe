import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Type } from "typebox";
import drawme from "../src/index";
import { STRUCTURED_RESULT_SCHEMA, structuredToolRegistrar } from "../src/structured-result";
import { makeMockPi, withTempDir } from "./fixtures";

function register() {
  const { pi, tools } = makeMockPi();
  drawme(pi as never);
  return tools;
}

describe("structured results", () => {
  it("publishes plain JSON details and keeps the original content, images included", async () => {
    const { pi, tools } = makeMockPi();
    const content = [{ type: "image" as const, data: "AAAA", mimeType: "image/png" }];
    const details = { path: "/x.png", imageAttached: true, nested: { missing: undefined, list: [0, undefined, Infinity] } };
    structuredToolRegistrar(pi as never)({
      name: "example",
      label: "Example",
      description: "Test a structured result.",
      parameters: Type.Object({}),
      async execute() {
        return { content, details };
      },
    });
    const result = await tools.get("example")!.execute();
    expect(result.content).toBe(content);
    expect(result.details).toBe(details);
    expect(result.structuredContent).toEqual({
      path: "/x.png", imageAttached: true, nested: { list: [0, null, null] }, result: "success",
    });
  });

  it("declares the structured result on every tool", () => {
    const tools = register();
    expect(tools.size).toBe(11);
    for (const [name, tool] of tools) expect(tool.outputSchema, name).toBe(STRUCTURED_RESULT_SCHEMA);
  });

  it("does not mark a returned failure receipt as success", () => withTempDir("drawme-structured-", async (cwd) => {
    const { content, details, structuredContent } = await register().get("drawio_explain")!.execute(
      "call", { input: join(cwd, "missing.drawio") }, undefined, undefined, { cwd },
    );
    expect(content[0]).toMatchObject({ type: "text", text: expect.stringMatching(/^Explain failed:/) });
    expect(details).toEqual({ error: expect.any(String) });
    expect(structuredContent).toEqual({ error: expect.any(String), result: "error" });
  }));
});
