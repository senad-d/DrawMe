import type { Element } from "@xmldom/xmldom";
import { elements, parseXml } from "./motion-artifacts";

export const geometry = (cell: Element) => elements(cell, "mxGeometry")[0];
export const point = (element: Element) => ({
  x: Number(element.getAttribute("x")), y: Number(element.getAttribute("y")),
});
export const styleValue = (cell: Element, key: string) =>
  cell.getAttribute("style")?.split(";").find((decl) => decl.startsWith(`${key}=`))?.slice(key.length + 1);

/** Inspect the static model actually handed to draw.io, not the compiler's frame objects. */
export function boardTiles(source: string) {
  const cells = elements(parseXml(source), "mxCell");
  return cells.flatMap((cell) => {
    const caption = cell.getAttribute("value") ?? "";
    const match = /^\d+\s*·\s*([\d.]+)\s*s\b/.exec(caption);
    if (!match) return [];
    // Associate the cloned edge, nodes and decorations using the caption's
    // tile identifier, but do not assume any particular names for the markers.
    const captionId = cell.getAttribute("id")!;
    const prefix = captionId.slice(0, captionId.indexOf("-") + 1);
    if (!prefix) throw new Error(`Unknown board tile identifier: ${captionId}`);
    return [{ caption, ms: Number(match[1]) * 1000, cells: cells.filter((member) => member.getAttribute("id")?.startsWith(prefix)) }];
  });
}

export function cellByLabel(cells: Element[], label: string) {
  const cell = cells.find((candidate) => candidate.getAttribute("value") === label);
  if (!cell) throw new Error(`Board tile is missing the '${label}' cell`);
  return cell;
}
