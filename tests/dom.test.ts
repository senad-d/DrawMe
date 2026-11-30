import { DOMParser } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";
import { ELEMENT_NODE, TEXT_NODE, type DomEl, attr, directText, firstByTag, graphModel } from "../src/dom";
import { collectCells, collectCellsWithIds, contentBounds, explicitEdgeLabelRect, routeLabelPoint } from "../src/geometry";

function node(nodeType: number, tagName?: string, nodeValue?: string | null, children: DomEl[] = []): DomEl {
  return {
    nodeType,
    tagName,
    nodeValue,
    childNodes: children,
    getAttribute: () => null,
    hasAttribute: () => false,
    setAttribute: () => undefined,
  };
}

describe("DOM helpers", () => {
  it("returns null when element children do not have the requested tag", () => {
    const parent = node(ELEMENT_NODE, "parent", null, [node(ELEMENT_NODE, "other")]);
    expect(firstByTag(parent, "wanted")).toBeNull();
  });

  it("ignores element children and null text values when reading direct text", () => {
    const parent = node(ELEMENT_NODE, "parent", null, [node(ELEMENT_NODE, "child"), node(TEXT_NODE, undefined, null)]);
    expect(directText(parent)).toBe("");
  });
});

describe("Graph geometry", () => {
  it("finds the same graph as a bare model or a direct page child, but not a compressed page", () => {
    const file = new DOMParser().parseFromString(`<mxfile>
      <diagram><mxGraphModel><root><mxCell id="0"/></root></mxGraphModel></diagram>
      <diagram name="compressed">jVPBcuIwDP0az0IP</diagram>
    </mxfile>`, "text/xml").documentElement as unknown as DomEl;
    const [page, compressed] = Array.from(file.childNodes).filter((child) => child.tagName === "diagram");
    const model = firstByTag(page, "mxGraphModel")!;

    expect(graphModel(model)).toBe(model);
    expect(graphModel(page)).toBe(model);
    expect(graphModel(compressed)).toBeNull();
    expect(graphModel(file)).toBeNull();
  });

  it("positions an inline label on a diagonal segment before applying its explicit offset", () => {
    const edge = new DOMParser().parseFromString(`<mxCell edge="1" value="Ready">
      <mxGeometry relative="1" x="-0.6" y="15" as="geometry"><mxPoint x="2" y="-4" as="offset"/></mxGeometry>
    </mxCell>`, "text/xml").documentElement as unknown as DomEl;

    // 20% of the 150px route is (18,24); the route normal contributes (12,-9).
    const point = routeLabelPoint(edge, [[0, 0], [30, 40], [30, 140]]);
    expect(point?.[0]).toBeCloseTo(32);
    expect(point?.[1]).toBeCloseTo(11);
  });

  it("bounds only visible, finite floating terminals without a terminal reference", () => {
    const root = new DOMParser().parseFromString(`<root>
      <mxCell id="1"/>
      <mxCell id="2" visible="0"/>
      <mxCell id="open" edge="1" parent="1"><mxGeometry as="geometry">
        <mxPoint x="12" y="8" as="sourcePoint"/><mxPoint x="Infinity" y="-1000" as="targetPoint"/>
      </mxGeometry></mxCell>
      <mxCell id="hidden" edge="1" parent="2"><mxGeometry as="geometry">
        <mxPoint x="-1000" y="-1000" as="sourcePoint"/>
      </mxGeometry></mxCell>
      <mxCell id="dangling" edge="1" parent="1" source="missing"><mxGeometry as="geometry">
        <mxPoint x="1000" y="1000" as="sourcePoint"/>
      </mxGeometry></mxCell>
    </root>`, "text/xml").documentElement as unknown as DomEl;
    const { cells, ids } = collectCellsWithIds(root);

    expect(contentBounds(cells, ids)).toEqual({ minX: 12, maxX: 12, minY: 8, maxY: 8 });
  });

  it("reads wrapper labels and fallback values like plain cell values for analysis", () => {
    const root = new DOMParser().parseFromString(`<root>
      <mxCell id="plain" value="Ready"/>
      <UserObject id="wrapped" label="Ready" value="Fallback"><mxCell/></UserObject>
      <object id="legacy" value="Ready"><mxCell/></object>
    </root>`, "text/xml").documentElement as unknown as DomEl;

    expect(collectCells(root).map((cell) => [attr(cell, "id"), attr(cell, "value")])).toEqual([
      ["plain", "Ready"], ["wrapped", "Ready"], ["legacy", "Ready"],
    ]);
  });

  it.each([
    { position: "horizontal with normal displacement", x: -0.6, y: 12, offset: "", box: [60, 3, 20, 10] },
    { position: "horizontal without displacement", x: -0.6, y: 0, offset: "", box: [60, 15, 20, 10] },
    { position: "vertical with normal displacement and explicit offset", x: 0.2, y: -12, offset: '<mxPoint x="3" y="-4" as="offset"/>', box: [91, 91, 20, 10] },
  ])("positions a child label in route coordinates ($position)", ({ x, y, offset, box }) => {
    const root = new DOMParser().parseFromString(`<root>
      <mxCell id="a" vertex="1"><mxGeometry x="0" y="10" width="20" height="20" as="geometry"/></mxCell>
      <mxCell id="b" vertex="1"><mxGeometry x="100" y="210" width="20" height="20" as="geometry"/></mxCell>
      <mxCell id="edge" edge="1" source="a" target="b"><mxGeometry relative="1" as="geometry">
        <Array as="points"><mxPoint x="110" y="20"/></Array>
      </mxGeometry></mxCell>
      <mxCell id="label" vertex="1" parent="edge" style="edgeLabel;">
        <mxGeometry relative="1" x="${x}" y="${y}" width="20" height="10" as="geometry">${offset}</mxGeometry>
      </mxCell>
    </root>`, "text/xml").documentElement as unknown as DomEl;
    const { ids } = collectCellsWithIds(root);

    // Route centers are (10,20) → (110,20) → (110,220), with segment lengths 100 and 200.
    expect(explicitEdgeLabelRect(ids.get("label")!, ids)).toEqual(box);
  });
});
