import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOMParser } from "@xmldom/xmldom";
import { marked } from "marked";
import { describe, it, expect } from "vitest";
import { DEFAULT_XML_BYTES, DiagramLimitError } from "../src/diagram-files";
import { explainFile, explainXml } from "../src/explain";

const GRAPH = `<mxGraphModel><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="tier" value="Backend" vertex="1" parent="1"><mxGeometry x="0" y="0" width="400" height="300" as="geometry"/></mxCell>
  <mxCell id="api" value="API" vertex="1" parent="tier"><mxGeometry x="10" y="10" width="120" height="60" as="geometry"/></mxCell>
  <mxCell id="db" value="Database" vertex="1" parent="tier" style="shape=cylinder"><mxGeometry x="10" y="120" width="120" height="60" as="geometry"/></mxCell>
  <mxCell id="e1" value="reads" edge="1" parent="1" source="api" target="db"><mxGeometry relative="1" as="geometry"/></mxCell>
</root></mxGraphModel>`;
const CONTAINERED = `<mxfile><diagram name="Page-1">${GRAPH}</diagram></mxfile>`;

function renderMarkdown(markdown: string) {
  return new DOMParser().parseFromString(`<main>${marked.parse(markdown, { async: false })}</main>`, "text/html");
}

describe("explainXml", () => {
  it("explains the same graph as a bare model or a wrapped page", () => {
    expect(explainXml(GRAPH)).toBe(explainXml(CONTAINERED));
  });

  it("renders diagram text literally without creating unintended Markdown tokens", () => {
    const xml = `<mxfile><diagram name="[First](#page)&#10;## Extra page"><mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="g" value="![Badge](#group)" vertex="1" parent="1"/>
      <mxCell id="api" value="[API](#component) *raw*" vertex="1" parent="g" style="shape=cylinder"/>
      <mxCell id="[unknown](#id)" vertex="1" parent="g"/>
      <mxCell id="db" value="Store" vertex="1" parent="g"/>
      <mxCell id="e" value="[feeds](#verb)" edge="1" parent="1" source="api" target="db"/>
    </root></mxGraphModel></diagram><diagram><mxGraphModel><root/></mxGraphModel></diagram></mxfile>`;
    const markdown = explainXml(xml, "[System](#title)\n# Extra title");
    const structure: string[] = [];
    marked.walkTokens(marked.lexer(markdown), (token) => {
      if (token.type === "heading") structure.push(`h${token.depth}`);
      if (token.type === "link" || token.type === "image") structure.push(token.type);
    });
    expect.soft(structure).toEqual(["h1", "h2", "h3", "h3", "h2", "h3", "h3"]);

    const html = renderMarkdown(markdown);
    const firstText = (tag: string) => html.getElementsByTagName(tag).item(0)?.textContent?.replace(/\s+/g, " ");
    expect.soft([firstText("h1"), firstText("h2"), firstText("strong"), firstText("em")]).toEqual([
      "[System](#title) # Extra title",
      "Page 1: [First](#page) ## Extra page",
      "![Badge](#group)",
      "data store",
    ]);
    expect.soft(html.documentElement?.textContent).toContain("(unlabeled [unknown](#id))");
    expect(html.documentElement?.textContent).toContain("[API](#component) *raw* —[feeds](#verb)→ Store");
  });

  it("preserves literal URLs and task markers without creating GFM autolinks or checkboxes", () => {
    const xml = `<diagram><mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="gfm" value="[ ] &lt;https://example.test&gt; www.example.test ops@example.test" vertex="1" parent="1"/>
    </root></mxGraphModel></diagram>`;
    const html = renderMarkdown(explainXml(xml));
    expect(html.getElementsByTagName("a")).toHaveLength(0);
    expect(html.getElementsByTagName("input")).toHaveLength(0);
    expect(html.getElementsByTagName("li").item(0)?.textContent).toBe(
      "[ ] <https://example.test> www.example.test ops@example.test",
    );
  });

  it("lists components grouped by container and annotates shape types", () => {
    const md = explainXml(CONTAINERED, "svc");
    expect(md).toContain("# svc");
    expect(md).toContain("### Components (2)");
    expect(md).toContain("- **Backend**");
    expect(md).toContain("  - API");
    expect(md).toContain("Database _data store_"); // cylinder -> data store
  });

  it("renders relations with the edge label as the verb", () => {
    const md = explainXml(CONTAINERED, "svc");
    expect(md).toContain("### Relations (1)");
    expect(md).toContain("- API —reads→ Database");
  });

  it("strips HTML formatting from labels", () => {
    const xml = `<mxfile><diagram><mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="api" value="&lt;b&gt;API&lt;/b&gt;&lt;br&gt;Gateway" vertex="1" parent="1">
        <mxGeometry x="0" y="0" width="80" height="40" as="geometry"/>
      </mxCell>
    </root></mxGraphModel></diagram></mxfile>`;
    expect(explainXml(xml)).toContain("- API Gateway");
  });

  it("decodes doubly encoded numeric entities and preserves empty delimiters", () => {
    const xml = `<diagram><mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="encoded" value="&amp;#x41;&amp;#80;&amp;nbsp;&lt;&gt;" vertex="1" parent="1">
        <mxGeometry x="0" y="0" width="80" height="40" as="geometry"/>
      </mxCell>
    </root></mxGraphModel></diagram>`;
    expect(explainXml(xml)).toContain("- AP <>");
  });

  it("keeps explaining other cells and relations after an out-of-range numeric reference", () => {
    const xml = CONTAINERED.replace(
      '<mxCell id="e1"',
      '<mxCell id="bad" value="Before &amp;#x110000; after" vertex="1" parent="tier"/><mxCell id="e1"',
    );
    const text = renderMarkdown(explainXml(xml)).documentElement?.textContent;
    expect(text).toContain("Before");
    expect(text).toContain("after");
    expect(text).toContain("API —reads→ Database");
  });

  it("unwraps UserObject and object cells", () => {
    const xml = `<mxfile><diagram><mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <UserObject id="user" label="User wrapper"><mxCell vertex="1" parent="1"><mxGeometry x="0" y="0" width="80" height="40" as="geometry"/></mxCell></UserObject>
      <object id="object" value="Object wrapper"><mxCell vertex="1" parent="1"><mxGeometry x="100" y="0" width="80" height="40" as="geometry"/></mxCell></object>
    </root></mxGraphModel></diagram></mxfile>`;
    const md = explainXml(xml);
    expect(md).toContain("- User wrapper");
    expect(md).toContain("- Object wrapper");
  });

  it("describes unlabeled and id-less vertices", () => {
    const xml = `<mxfile><diagram><mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="mystery" vertex="1" parent="1"><mxGeometry x="0" y="0" width="80" height="40" as="geometry"/></mxCell>
      <mxCell vertex="1"><mxGeometry x="100" y="0" width="80" height="40" as="geometry"/></mxCell>
    </root></mxGraphModel></diagram></mxfile>`;
    const md = explainXml(xml);
    expect(md).toContain("- (unlabeled mystery)");
    expect(md).toContain("- (unlabeled null)");
  });

  it("describes compressed pages without throwing", () => {
    const md = explainXml(`<mxfile><diagram name="Packed">compressed-data</diagram></mxfile>`);
    expect(md).toContain("_(compressed page — cannot describe)_");
  });

  it("skips edges with a dangling endpoint", () => {
    const xml = `<mxfile><diagram name="P"><mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="a" value="A" vertex="1" parent="1"><mxGeometry x="0" y="0" width="80" height="40" as="geometry"/></mxCell>
      <mxCell id="e" edge="1" parent="1" source="a" target="ghost"><mxGeometry relative="1" as="geometry"/></mxCell>
    </root></mxGraphModel></diagram></mxfile>`;
    const md = explainXml(xml);
    expect(md).toContain("### Relations (0)");
    expect(md).toContain("_(none)_");
  });

  it("recovers wrapped and child edge verbs and distinguishes unlabeled from dangling terminals", () => {
    const xml = `<diagram><mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="a" value="API" vertex="1" parent="1"/>
      <mxCell id="b" value="Store" vertex="1" parent="1"/>
      <mxCell id="u" vertex="1" parent="1"/>
      <UserObject id="wrapped" label="reads"><mxCell edge="1" parent="1" source="a" target="b"/></UserObject>
      <mxCell id="child" edge="1" parent="1" source="b" target="a"/>
      <mxCell id="verb" value="notifies" vertex="1" parent="child" style="edgeLabel"/>
      <mxCell id="empty" edge="1" parent="1" source="a" target="u"/>
      <mxCell id="dangling" edge="1" parent="1" source="a" target="ghost"/>
    </root></mxGraphModel></diagram>`;
    const html = renderMarkdown(explainXml(xml));
    const heading = Array.from(html.getElementsByTagName("h3")).find((el) => el.textContent?.startsWith("Relations"));
    const relations = Array.from(html.getElementsByTagName("ul")).at(-1);
    expect.soft(heading?.textContent).toBe("Relations (3)");
    expect(Array.from(relations?.getElementsByTagName("li") ?? [], (el) => el.textContent)).toEqual([
      "API —reads→ Store",
      "Store —notifies→ API",
      "API → (unlabeled u)",
    ]);
  });

  it("keeps the connector text and multiple child labels in file order on one relation", () => {
    const xml = `<diagram><mxGraphModel><root>
      <mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="a" value="API" vertex="1" parent="1"/>
      <mxCell id="b" value="Store" vertex="1" parent="1"/>
      <mxCell id="z" value="first" vertex="1" parent="e" style="edgeLabel"/>
      <object id="e" value="reads"><mxCell edge="1" parent="1" source="a" target="b"/></object>
      <UserObject id="y" label="second"><mxCell vertex="1" parent="e" style="edgeLabel"/></UserObject>
    </root></mxGraphModel></diagram>`;
    const html = renderMarkdown(explainXml(xml));
    const relations = Array.from(html.getElementsByTagName("ul")).at(-1);
    expect(Array.from(relations?.getElementsByTagName("li") ?? [], (el) => el.textContent)).toEqual([
      "API —reads; first; second→ Store",
    ]);
  });

  it("adds page headings for a multi-page file", () => {
    const xml = `<mxfile>
      <diagram name="One"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
        <mxCell id="x" value="X" vertex="1" parent="1"><mxGeometry x="0" y="0" width="80" height="40" as="geometry"/></mxCell>
      </root></mxGraphModel></diagram>
      <diagram><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
        <mxCell id="y" value="Y" vertex="1" parent="1"><mxGeometry x="0" y="0" width="80" height="40" as="geometry"/></mxCell>
      </root></mxGraphModel></diagram>
    </mxfile>`;
    const md = explainXml(xml);
    expect(md).toContain("## Page 1: One");
    expect(md).toContain("## Page 2\n");
  });
});

describe("explainFile", () => {
  it("rejects files that exceed the shared XML byte limit", async () => {
    const dir = await mkdtemp(join(tmpdir(), "drawme-explain-"));
    try {
      const file = join(dir, "graph.drawio");
      await writeFile(file, GRAPH);
      await truncate(file, DEFAULT_XML_BYTES + 1);
      await expect(explainFile(file)).rejects.toBeInstanceOf(DiagramLimitError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
