import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../../office-zip.js";
import { resolveDrawingColor } from "../../pptx/pptx-theme.js";
import { extractAnchorPicsAndShapes, type ParsedAnchorGeometry } from "../xlsx-drawings.js";
import { parseSheetRels } from "../xlsx-links.js";
import type { XlsxSheetShape } from "../xlsx-types.js";
import { rebuildXlsxSmartArtProcess } from "./smart-art-process.js";

const MAX_SAVED_SHAPES = 1024;
type Region = NonNullable<XlsxSheetShape["anchorRegion"]>;

function localEntry(entries: readonly ZipEntryMeta[], path: string | undefined) {
  const key = path?.toLowerCase();
  return key?.startsWith("xl/")
    ? entries.find((entry) => entry.name.toLowerCase() === key)
    : undefined;
}

/** Prefer the data model's explicit cached drawing reference, in either relationship scope. */
async function savedDrawingPart(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  dataEntry: ZipEntryMeta,
  dataXml: string,
  parentRels: ReadonlyMap<string, string>,
  budget: ZipReadBudget,
): Promise<ZipEntryMeta | undefined> {
  const extension = matchTagBlocks(dataXml, "dataModelExt")[0]?.header ?? "";
  const relId = getXmlAttr(extension, "relId") ?? getXmlAttr(extension, "r:id");
  const slash = dataEntry.name.lastIndexOf("/");
  const dir = dataEntry.name.slice(0, slash);
  const relPart = localEntry(entries, `${dir}/_rels/${dataEntry.name.slice(slash + 1)}.rels`);
  const relXml = relPart ? await readZipEntryText(bytes, relPart, { budget }) : "";
  const local = parseSheetRels(relXml, dir);
  if (relId) return localEntry(entries, local.get(relId) ?? parentRels.get(relId));
  const diagramLinks = matchTagBlocks(relXml, "Relationship").filter(({ header }) =>
    getXmlAttr(header, "Type")?.endsWith("/diagramDrawing"),
  );
  const only = diagramLinks.length === 1 && getXmlAttr(diagramLinks[0]?.header ?? "", "Id");
  return only ? localEntry(entries, local.get(only)) : undefined;
}

function rectangle(xfrm: string, child = false): Region | undefined {
  const position = matchTagBlocks(xfrm, child ? "chOff" : "off")[0];
  const extent = matchTagBlocks(xfrm, child ? "chExt" : "ext")[0];
  if (!extent) return undefined;
  const x = Number(getXmlAttr(position?.header ?? "", "x"));
  const y = Number(getXmlAttr(position?.header ?? "", "y"));
  const w = Number(getXmlAttr(extent.header, "cx"));
  const h = Number(getXmlAttr(extent.header, "cy"));
  return [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0 ? { x, y, w, h } : undefined;
}

function diagramSpace(tree: string, boxes: Region[]): Region {
  const transform = matchTagBlocks(tree, "grpSpPr")[0]?.body ?? "";
  const declared = rectangle(transform, true);
  if (declared) return declared;
  const x = Math.min(0, ...boxes.map((b) => b.x));
  const y = Math.min(0, ...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
}

export function resolveSavedColors(xml: string, theme?: Map<string, string>): string {
  if (!theme || !xml.includes("a:schemeClr")) return xml;
  const colors = matchTagBlocks(xml, "a:schemeClr");
  let cursor = 0;
  let out = "";
  for (const color of colors) {
    const resolved = resolveDrawingColor(color.full, theme);
    if (!resolved || !/^#[0-9a-f]{6}$/i.test(resolved)) continue;
    out += `${xml.slice(cursor, color.start)}<a:srgbClr val="${resolved.slice(1)}"/>`;
    cursor = color.end;
  }
  return out + xml.slice(cursor);
}

function savedShapes(
  xml: string,
  geometry: ParsedAnchorGeometry,
  theme?: ReadonlyMap<string, string>,
): XlsxSheetShape[] {
  const root = matchTagBlocks(xml, "drawing")[0];
  const tree = root && matchTagBlocks(root.body, "spTree")[0];
  if (!tree) return [];
  const boxes = matchTagBlocks(tree.body, "sp")
    .slice(0, MAX_SAVED_SHAPES)
    .flatMap((block) => {
      const transform = matchTagBlocks(block.body, "spPr")[0]?.body ?? "";
      const region = rectangle(matchTagBlocks(transform, "xfrm")[0]?.body ?? "");
      return region ? [{ xml: block.full, region }] : [];
    });
  if (!boxes.length) return [];
  const frame = diagramSpace(
    tree.body,
    boxes.map((b) => b.region),
  );
  if (!(frame.w > 0 && frame.h > 0)) return [];
  const colors = theme ? new Map(theme) : undefined;
  const shapes: XlsxSheetShape[] = [];
  for (const { xml: shapeXml, region } of boxes) {
    const items: XlsxSheetShape[] = [];
    extractAnchorPicsAndShapes(
      resolveSavedColors(shapeXml, colors),
      geometry,
      new Map(),
      () => false,
      [],
      items,
      [],
      theme,
    );
    for (const shape of items) {
      shapes.push({
        ...shape,
        anchorRegion: {
          x: (region.x - frame.x) / frame.w,
          y: (region.y - frame.y) / frame.h,
          w: region.w / frame.w,
          h: region.h / frame.h,
        },
      });
    }
  }
  return shapes;
}

export async function readSavedXlsxSmartArt(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  anchor: string,
  geometry: ParsedAnchorGeometry,
  drawingRels: ReadonlyMap<string, string>,
  budget: ZipReadBudget,
  theme?: ReadonlyMap<string, string>,
): Promise<XlsxSheetShape[]> {
  if (!anchor.includes("relIds")) return [];
  const graphical = matchTagBlocks(anchor, "graphicData").find(({ body }) =>
    body.includes("relIds"),
  );
  const rels = graphical && matchTagBlocks(graphical.body, "dgm:relIds")[0];
  const id = rels && getXmlAttr(rels.header, "r:dm");
  const data = id && localEntry(entries, drawingRels.get(id));
  if (!data) return [];
  const dataXml = await readZipEntryText(bytes, data, { budget });
  const drawing = await savedDrawingPart(bytes, entries, data, dataXml, drawingRels, budget);
  if (drawing) {
    const saved = savedShapes(await readZipEntryText(bytes, drawing, { budget }), geometry, theme);
    if (saved.length) return saved;
  }
  const layoutId = getXmlAttr(rels?.header ?? "", "r:lo");
  const layout = layoutId && localEntry(entries, drawingRels.get(layoutId));
  return layout
    ? rebuildXlsxSmartArtProcess(
        dataXml,
        await readZipEntryText(bytes, layout, { budget }),
        geometry,
        theme,
      )
    : [];
}
