import { type OoxmlChart, parseOoxmlChartXml } from "../office-charts-omml.js";
import { parsePictureStyle } from "../office-picture.js";
import { parseAnchor } from "./docx-anchor.js";
import { shapeProperties } from "./docx-drawing-shape.js";
import { notePieces } from "./docx-page/note-text.js";
import { type GridNote, readNoteGrid } from "./docx-page/notes/grid.js";
import { shapeColors } from "./docx-page/shape-colors.js";
import { fitGroup, groupMembers, groupRotation } from "./docx-page/shape-group.js";
import { fittedHeight, parseTextbox } from "./docx-page/textbox.js";
import { stripBalancedXmlTags } from "./docx-run-parser.js";
import { dropDeletedContent } from "./docx-table/deleted-content.js";
import type {
  DocxChartBlock,
  DocxFootnote,
  DocxImageBlock,
  DocxRelationship,
  DocxRun,
  DocxShapeBlock,
} from "./docx-types.js";
import { getXmlAttr, matchTagBlocks, parseRunStyle } from "./docx-xml.js";
import { decodeXmlTextWithCdata } from "./docx-xml-utils.js";

const EMU_PER_PT = 12700;

export function resolveWordPath(target: string): string {
  const clean = target.replace(/^\/+/, "");
  return clean.startsWith("word/") ? clean : `word/${clean}`;
}

/** `wp:docPr hidden="1"` takes a drawing out of the page (#2832). */
function isHidden(runXml: string): boolean {
  return /<wp:docPr\b[^>]*\bhidden="(?:1|true|on)"/.test(runXml);
}

export function extractImageFromRun(
  runXml: string,
  rels: Map<string, DocxRelationship>,
): DocxImageBlock | null {
  const blip = matchTagBlocks(runXml, "a:blip")[0];
  if (!blip || isHidden(runXml)) return null;
  const embedId = getXmlAttr(blip.header, "r:embed");
  const rel = embedId ? rels.get(embedId) : undefined;
  if (!embedId && !getXmlAttr(blip.header, "r:link")) return null;
  // A linked or broken picture keeps its size as a placeholder; nothing is fetched (#2830).
  const missing = embedId ? "missing-image" : "linked-image";
  const extent = matchTagBlocks(runXml, "wp:extent")[0];
  const cx = Number.parseInt(extent ? (getXmlAttr(extent.header, "cx") ?? "0") : "0", 10);
  const cy = Number.parseInt(extent ? (getXmlAttr(extent.header, "cy") ?? "0") : "0", 10);
  const widthPt = cx > 0 ? cx / EMU_PER_PT : 180;
  const heightPt = cy > 0 ? cy / EMU_PER_PT : 110;
  const docPr = matchTagBlocks(runXml, "wp:docPr")[0];
  const floating = runXml.includes("<wp:anchor");
  return {
    kind: "image",
    pictureStyle: parsePictureStyle(runXml, undefined, EMU_PER_PT),
    mediaPath: rel ? resolveWordPath(rel.target) : missing,
    widthPt,
    heightPt,
    alt: docPr ? (getXmlAttr(docPr.header, "descr") ?? undefined) : undefined,
    ...(floating ? { floating: true, anchor: parseAnchor(runXml) } : {}),
  };
}

function parseVmlStyleDimPt(style: string, prop: "width" | "height", fallback: number): number {
  const m = new RegExp(`\\b${prop}\\s*:\\s*(\\d+(?:\\.\\d+)?)\\s*(pt|px|in|cm|mm)?`, "i").exec(
    style,
  );
  if (!m?.[1]) return fallback;
  const val = Number.parseFloat(m[1]);
  if (!Number.isFinite(val) || val <= 0) return fallback;
  const unit = (m[2] ?? "pt").toLowerCase();
  if (unit === "in") return val * 72;
  if (unit === "cm") return (val * 72) / 2.54;
  if (unit === "mm") return (val * 72) / 25.4;
  if (unit === "px") return val * 0.75;
  return val;
}

/** Extracts legacy VML `<w:pict>` `<v:imagedata>` images or emits a warning (#1468). */
export function extractVmlImageFromRun(
  runXml: string,
  rels: Map<string, DocxRelationship>,
  warnings?: string[],
): DocxImageBlock | null {
  for (const pict of matchTagBlocks(runXml, "w:pict")) {
    const imgTag = /<v:imagedata\b[^>]*>/i.exec(pict.body)?.[0];
    if (imgTag) {
      const rId = getXmlAttr(imgTag, "r:id") ?? getXmlAttr(imgTag, "o:relid");
      const rel = rId ? rels.get(rId) : undefined;
      if (rel) {
        const shapeHeader = matchTagBlocks(pict.body, "v:shape")[0]?.header ?? "";
        const style = getXmlAttr(shapeHeader, "style") ?? "";
        return {
          kind: "image",
          mediaPath: resolveWordPath(rel.target),
          widthPt: parseVmlStyleDimPt(style, "width", 180),
          heightPt: parseVmlStyleDimPt(style, "height", 120),
        };
      }
      warnings?.push("Unsupported legacy VML picture omitted.");
      continue;
    }
    const hasTextbox = /<(?:v:textbox|w:txbxContent)\b/i.test(pict.body);
    if (!hasTextbox) warnings?.push("Unsupported legacy VML picture omitted.");
  }
  return null;
}

export function extractChartFromRun(
  runXml: string,
  rels: Map<string, DocxRelationship>,
  charts: Map<string, OoxmlChart>,
): DocxChartBlock | null {
  const chartTag = /<c:chart\b[^>]*>/.exec(runXml);
  if (!chartTag || isHidden(runXml)) return null;
  const rId = getXmlAttr(chartTag[0], "r:id");
  const extent = matchTagBlocks(runXml, "wp:extent")[0];
  const cx = Number.parseInt(extent ? (getXmlAttr(extent.header, "cx") ?? "0") : "0", 10);
  const cy = Number.parseInt(extent ? (getXmlAttr(extent.header, "cy") ?? "0") : "0", 10);
  const widthPt = cx > 0 ? cx / EMU_PER_PT : 280;
  const heightPt = cy > 0 ? cy / EMU_PER_PT : 160;
  const rel = rId ? rels.get(rId) : undefined;
  const chartPath = rel ? resolveWordPath(rel.target).toLowerCase() : "";
  const chart = charts.get(chartPath);
  const anchor = parseAnchor(runXml);
  const floating = anchor ? { anchor } : {};
  if (chart) return Object.assign({ kind: "chart" as const, chart, widthPt, heightPt }, floating);
  const fallback: DocxChartBlock = {
    kind: "chart",
    chart: { type: "bar", title: "[Unsupported chart]", series: [] },
    widthPt,
    heightPt,
    fallbackText: "[Unsupported chart]",
  };
  return Object.assign(fallback, floating);
}

export function parseChartXmlSafe(xml: string): OoxmlChart {
  return parseOoxmlChartXml(xml);
}

export function parseColumnCount(bodyXml: string): number {
  const cols = matchTagBlocks(bodyXml, "w:cols")[0];
  if (!cols) return 1;
  const raw = Number.parseInt(getXmlAttr(cols.header, "w:num") ?? "1", 10);
  return Number.isFinite(raw) && raw >= 2 ? Math.min(4, raw) : 1;
}

export function parseVMerge(tcPrXml: string): "restart" | "continue" | undefined {
  const vm = matchTagBlocks(tcPrXml, "w:vMerge")[0];
  if (!vm) return undefined;
  const val = getXmlAttr(vm.header, "w:val")?.toLowerCase();
  return val === "restart" ? "restart" : "continue";
}

function noteRuns(pieces: ReturnType<typeof notePieces>): DocxRun[] {
  const base = { headingLevel: null, fontSize: 9, color: "#475569" };
  return pieces.map((piece) => ({
    text: piece.text,
    style: parseRunStyle(piece.rPr, base),
    ...(piece.linkId ? { linkId: piece.linkId } : {}),
    ...(piece.pageField ? { pageField: piece.pageField } : {}),
  }));
}

/** A note from its body; one with a table keeps its cells apart (#3418). */
function readNote(id: string, body: string): GridNote | undefined {
  const table = readNoteGrid(
    body,
    (xml) => noteRuns(notePieces(xml)),
    (text) => noteRuns([{ text, rPr: "" }])[0] as DocxRun,
  );
  const pieces = table ? [] : notePieces(body);
  const text = (table?.runs ?? pieces)
    .map((piece) => piece.text)
    .join("")
    .trim();
  if (!text) return undefined;
  if (table) return { id, text, runs: table.runs, grid: table.grid };
  const styled = body.includes("<w:rPr") || pieces.some((p) => p.linkId || p.pageField);
  return { id, text, ...(styled ? { runs: noteRuns(pieces) } : {}) };
}

export function parseFootnotesXml(
  xml: string,
  tag: "w:footnote" | "w:endnote",
  /** How a note reads with its deletions and hidden marks applied. */
  view: (body: string) => string = dropDeletedContent,
): DocxFootnote[] {
  const notes: DocxFootnote[] = [];
  for (const block of matchTagBlocks(xml, tag)) {
    const id = getXmlAttr(block.header, "w:id") ?? "";
    const numericId = Number.parseInt(id, 10);
    if (!id || (Number.isFinite(numericId) && numericId <= 0)) continue;
    // Each note on its own: a deleted paragraph mark joins only within it (#3364).
    const note = readNote(id, view(block.body));
    if (note) notes.push(note);
  }
  return notes;
}

function extractShapeText(wspBody: string): string | undefined {
  const txbx = matchTagBlocks(wspBody, "wps:txbx")[0];
  if (!txbx) return undefined;
  const tbls = matchTagBlocks(txbx.body, "w:tbl");
  let cleanBody = txbx.body;
  if (tbls.length > 0) {
    cleanBody = "";
    let cursor = 0;
    for (const tbl of tbls) {
      cleanBody += txbx.body.slice(cursor, tbl.start);
      cursor = tbl.end;
    }
    cleanBody += txbx.body.slice(cursor);
  }
  const text = matchTagBlocks(cleanBody, "w:t")
    .map((t) => decodeXmlTextWithCdata(t.body))
    .join("")
    .trim();
  return text || undefined;
}

function readExtentPt(spPr: string, runXml: string): { widthPt: number; heightPt: number } {
  // Only the transform has a size; `a:ext` elements inside `a:extLst` are extensions.
  const xfrm = matchTagBlocks(spPr, "a:xfrm")[0]?.body ?? "";
  const ext = matchTagBlocks(xfrm, "a:ext")[0] ?? matchTagBlocks(runXml, "wp:extent")[0];
  const cx = Number.parseInt(ext ? (getXmlAttr(ext.header, "cx") ?? "0") : "0", 10);
  const cy = Number.parseInt(ext ? (getXmlAttr(ext.header, "cy") ?? "0") : "0", 10);
  return {
    widthPt: cx > 0 ? cx / EMU_PER_PT : 140,
    heightPt: cy > 0 ? cy / EMU_PER_PT : 48,
  };
}

/** A picture of a group keeps the link it carries (#3548). */
function linkedMember(pic: string, rels: Map<string, DocxRelationship>): DocxImageBlock | null {
  const image = extractImageFromRun(pic, rels);
  const click = matchTagBlocks(pic, "a:hlinkClick")[0];
  const href = rels.get((click && getXmlAttr(click.header, "r:id")) ?? "")?.target;
  if (image && href) image.pictureStyle = { ...image.pictureStyle, href };
  return image;
}

/** A shape group is one block whose members are placed after layout (#2475). */
function extractGroupFromRun(
  runXml: string,
  rels?: Map<string, DocxRelationship>,
): DocxShapeBlock | null {
  const group = matchTagBlocks(runXml, "wpg:wgp")[0];
  if (!group || isHidden(runXml)) return null;
  const members = groupMembers(group.body, extractShapeFromRun, (pic) =>
    rels ? linkedMember(pic, rels) : null,
  );
  if (!members.length) return null;
  const anchor = parseAnchor(runXml);
  const block: DocxShapeBlock = { kind: "shape", shapeType: "group", ...readExtentPt("", runXml) };
  const groupRot = groupRotation(group.body);
  const grouped = Object.assign(
    block,
    { members },
    anchor ? { anchor } : {},
    groupRot ? { groupRot } : {},
  );
  fitGroup(grouped);
  return grouped;
}

export function extractShapeFromRun(
  runXml: string,
  rels?: Map<string, DocxRelationship>,
): DocxShapeBlock | null {
  if (runXml.includes("<wpg:wgp")) return extractGroupFromRun(runXml, rels);
  const wsp = matchTagBlocks(runXml, "wps:wsp")[0];
  if (!wsp || isHidden(runXml)) return null;
  const prst = matchTagBlocks(wsp.body, "a:prstGeom")[0];
  const rawType = prst ? (getXmlAttr(prst.header, "prst") ?? "rect") : "rect";
  const rawSpPr = matchTagBlocks(wsp.body, "wps:spPr")[0]?.body ?? wsp.body;
  // Extensions such as `a14:hiddenFill` keep colors Office does not paint (#2593).
  const spPr = stripBalancedXmlTags(rawSpPr, matchTagBlocks(rawSpPr, "a:extLst"));
  const { widthPt, heightPt } = readExtentPt(spPr, runXml);
  const { fill, stroke, text: textColor } = shapeColors(spPr, wsp.body);
  const text = extractShapeText(wsp.body);

  const anchor = parseAnchor(runXml);
  const block: DocxShapeBlock = {
    kind: "shape",
    shapeType: rawType,
    ...shapeProperties(spPr, wsp.body),
    widthPt,
    heightPt,
    ...(fill ? { fill } : {}),
    ...(stroke ? { stroke } : {}),
    ...(text ? { text } : {}),
  };
  const textbox = parseTextbox(wsp.body, textColor, rels, (run) =>
    rels ? extractImageFromRun(run, rels) : null,
  );
  // An unpainted floating box grows to its table, so that no row is cut off (#3546).
  if (textbox?.tableXml.length && !fill && !stroke && runXml.includes("<wp:anchor"))
    textbox.autoFit = true;
  if (textbox?.autoFit) block.heightPt = fittedHeight(textbox, block.widthPt, block.heightPt);
  if (spPr.includes("schemeClr") || wsp.body.includes("<wps:style"))
    Object.assign(block, { themeSource: { spPr, wsp: wsp.body } });
  return Object.assign(block, anchor ? { anchor } : {}, textbox ? { textbox } : {});
}
