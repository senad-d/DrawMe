import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export const STRUCTURED_RESULT_SCHEMA = Type.Object(
  {
    result: Type.Union([Type.Literal("success"), Type.Literal("partial_success"), Type.Literal("error")]),
  },
  { additionalProperties: true },
);

type JsonValue = null | boolean | number | string | JsonObject | JsonValue[];
interface JsonObject {
  [key: string]: JsonValue;
}

/** Copy plain tool details into JSON, omitting undefined fields and preserving array positions. */
function jsonValue(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return Array.from(value, (item) => jsonValue(item) ?? null);
  if (typeof value === "object") return jsonObject(value);
  return undefined;
}

function jsonObject(value: object): JsonObject {
  const entries: [string, JsonValue][] = [];
  for (const [key, field] of Object.entries(value)) {
    const normalized = jsonValue(field);
    if (normalized !== undefined) entries.push([key, normalized]);
  }
  return Object.fromEntries(entries);
}

function verdict(details: JsonObject): "success" | "partial_success" | "error" {
  if (typeof details.error === "string") return "error";
  if (details.complete === false) return "partial_success";
  return "success";
}

/** Register tools with a script-facing result while leaving text, images, and details intact. */
export function structuredToolRegistrar(pi: ExtensionAPI): ExtensionAPI["registerTool"] {
  return (tool) => {
    pi.registerTool({
      ...tool,
      outputSchema: STRUCTURED_RESULT_SCHEMA,
      async execute(...args) {
        const response = await tool.execute(...args);
        const raw = response.details;
        const details = raw && typeof raw === "object" && !Array.isArray(raw) ? jsonObject(raw) : {};
        return { ...response, structuredContent: { ...details, result: verdict(details) } };
      },
    });
  };
}
