import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import type { ParsedAnchorGeometry } from "../xlsx-drawings.js";
import { parseShapeStyle } from "../xlsx-shape.js";
import type { XlsxSheetShape } from "../xlsx-types.js";

const MAX_PROCESS_STEPS = 16;
const MAX_MODEL_POINTS = 1024;
const BASIC_PROCESS =
  /^urn:microsoft\.com\/office\/officeart\/2005\/8\/layout\/(?:process1|basicProcess)$/i;
const ARROWS = {
  fromL: "rightArrow",
  fromR: "leftArrow",
  fromT: "downArrow",
  fromB: "upArrow",
} as const;
type Direction = keyof typeof ARROWS;

function processDirection(xml: string): Direction | undefined {
  const def = matchTagBlocks(xml, "dgm:layoutDef")[0];
  if (!def || !BASIC_PROCESS.test(getXmlAttr(def.header, "uniqueId") ?? "")) return undefined;
  const linear = matchTagBlocks(def.body, "dgm:alg").filter(
    ({ header }) => getXmlAttr(header, "type") === "lin",
  );
  if (linear.length !== 1) return undefined;
  const dir = matchTagBlocks(linear[0].body, "dgm:param").find(
    ({ header }) => getXmlAttr(header, "type") === "linDir",
  );
  const value = dir ? getXmlAttr(dir.header, "val") : "fromL";
  if (value === "fromL" || value === "fromR" || value === "fromT" || value === "fromB")
    return value;
  return undefined;
}

function orderedChildIds(data: string, root: string, nodes: ReadonlyMap<string, string>) {
  const list = matchTagBlocks(data, "dgm:cxnLst")[0]?.body ?? "";
  const children = new Map<string, number>();
  for (const { header } of matchTagBlocks(list, "dgm:cxn")) {
    if ((getXmlAttr(header, "type") ?? "parOf") !== "parOf") continue;
    const id = getXmlAttr(header, "destId");
    if (getXmlAttr(header, "srcId") !== root || !id || !nodes.has(id) || children.has(id))
      return [];
    const order = Number(getXmlAttr(header, "srcOrd") ?? children.size);
    children.set(id, Number.isFinite(order) ? order : children.size);
  }
  return children.size === nodes.size
    ? [...children].sort((a, b) => a[1] - b[1]).map(([id]) => id)
    : [];
}

const NON_STEP_TYPES = new Set(["doc", "pres", "sibTrans", "parTrans"]);

function processNodes(points: ReadonlyArray<{ header: string; body: string }>) {
  const nodes = new Map<string, string>();
  for (const { header, body } of points) {
    const type = getXmlAttr(header, "type") ?? "node";
    if (NON_STEP_TYPES.has(type)) continue;
    if (type !== "node") return undefined;
    const id = getXmlAttr(header, "modelId");
    if (!id || nodes.has(id) || nodes.size >= MAX_PROCESS_STEPS) return undefined;
    nodes.set(id, matchTagBlocks(body, "dgm:t")[0]?.body ?? "");
  }
  return nodes;
}

/** Basic Process is a set of direct, ordered children of the document point. */
function processSteps(data: string): string[] {
  const list = matchTagBlocks(data, "dgm:ptLst")[0]?.body ?? "";
  const points = matchTagBlocks(list, "dgm:pt");
  if (!points.length || points.length > MAX_MODEL_POINTS) return [];
  const roots = points.filter(({ header }) => getXmlAttr(header, "type") === "doc");
  const root = roots.length === 1 && getXmlAttr(roots[0].header, "modelId");
  const nodes = processNodes(points);
  if (!root || !nodes || nodes.has(root)) return [];
  return orderedChildIds(data, root, nodes).map((id) => nodes.get(id) ?? "");
}

/** The text of one step; steps are centred unless they say otherwise. */
export function stepShape(textXml: string, theme?: ReadonlyMap<string, string>) {
  const parsed = parseShapeStyle(textXml, undefined, theme);
  return {
    ...parsed,
    textBox: {
      ...parsed.textBox,
      anchor: parsed.textBox.anchor ?? "ctr",
      paragraphs: parsed.textBox.paragraphs.map((p) => ({ ...p, align: p.align ?? "ctr" })),
    },
  };
}

function placement(direction: Direction, along: number, extent: number, cross: number) {
  const start = direction === "fromR" || direction === "fromB" ? 1 - along - extent : along;
  const side = (1 - cross) / 2;
  return direction === "fromL" || direction === "fromR"
    ? { x: start, y: side, w: extent, h: cross }
    : { x: side, y: start, w: cross, h: extent };
}

/** Rebuild only the linear Basic Process family. Other diagrams keep their existing warning. */
export function rebuildXlsxSmartArtProcess(
  dataXml: string,
  layoutXml: string,
  geometry: ParsedAnchorGeometry,
  theme?: ReadonlyMap<string, string>,
): XlsxSheetShape[] {
  const direction = processDirection(layoutXml);
  if (!direction) return [];
  const steps = processSteps(dataXml);
  if (!steps.length) return [];
  const inset = 0.05;
  const gap = Math.min(0.085, 0.32 / Math.max(1, steps.length - 1));
  const size = (1 - 2 * inset - (steps.length - 1) * gap) / steps.length;
  const fill = theme?.get("accent1") ?? "#bfdbfe";
  const stroke = theme?.get("accent2") ?? "#64748b";
  return steps.flatMap((step, i) => {
    const start = inset + i * (size + gap);
    const box: XlsxSheetShape = {
      ...geometry,
      ...stepShape(`<xdr:txBody>${step}</xdr:txBody>`, theme),
      fill,
      stroke,
      prstGeom: "roundRect",
      anchorRegion: placement(direction, start, size, 0.57),
    };
    if (i === steps.length - 1) return [box];
    const arrow: XlsxSheetShape = {
      ...geometry,
      text: "",
      fill: stroke,
      stroke,
      prstGeom: ARROWS[direction],
      anchorRegion: placement(direction, start + size + gap * 0.17, gap * 0.66, 0.12),
    };
    return [box, arrow];
  });
}
