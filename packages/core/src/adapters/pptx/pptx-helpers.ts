import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import type { ZipEntryMeta } from "../office-zip.js";
import { type PptxThemeColors, resolveDrawingColor } from "./pptx-theme.js";
import type { PptxTable, PptxTableCell } from "./pptx-types.js";

const EMU_PER_PT = 12700;
const DEFAULT_SLIDE_W_PT = 720;
const DEFAULT_SLIDE_H_PT = 405;

export function emuToPt(raw: string | null, fallback = 0): number {
  if (!raw) return fallback;
  const val = Number.parseFloat(raw);
  return Number.isFinite(val) ? val / EMU_PER_PT : fallback;
}

export function normalizeZipPath(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const out: string[] = [];
  for (const part of `${base}/${target}`.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
}

export function findEntry(entries: ZipEntryMeta[], target: string): ZipEntryMeta | undefined {
  const lower = target.toLowerCase();
  return entries.find((e) => e.name.toLowerCase() === lower);
}

export function parseSlideSize(presXml: string): { width: number; height: number } {
  const sldSz = matchTagBlocks(presXml, "p:sldSz")[0];
  if (!sldSz) return { width: DEFAULT_SLIDE_W_PT, height: DEFAULT_SLIDE_H_PT };
  return {
    width: Math.max(200, emuToPt(getXmlAttr(sldSz.header, "cx"), DEFAULT_SLIDE_W_PT)),
    height: Math.max(150, emuToPt(getXmlAttr(sldSz.header, "cy"), DEFAULT_SLIDE_H_PT)),
  };
}

export function collectSlidePaths(
  presXml: string,
  presRels: Map<string, string>,
  entries: ZipEntryMeta[],
): string[] {
  const paths: string[] = [];
  for (const sldId of matchTagBlocks(presXml, "p:sldId")) {
    const rId = getXmlAttr(sldId.header, "r:id");
    const target = rId ? presRels.get(rId) : undefined;
    if (target) paths.push(target);
  }
  if (paths.length > 0) return paths;
  return entries
    .filter((entry) => /^ppt\/slides\/slide\d+\.xml$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

function parseCellText(tcBody: string): string {
  return matchTagBlocks(tcBody, "a:p")
    .map((p) =>
      matchBalancedTags(p.body, ["a:r", "a:fld", "a:br"])
        .map((n) =>
          n.tag === "a:br"
            ? "\n"
            : matchTagBlocks(n.body, "a:t")
                .map((t) => decodeXmlEntities(t.body))
                .join(""),
        )
        .join(""),
    )
    .join("\n");
}

function isBoolAttrTrue(header: string, name: string): boolean {
  const val = getXmlAttr(header, name)?.toLowerCase();
  return val === "1" || val === "true";
}

const FALLBACK_THEME: PptxThemeColors = new Map<string, string>([
  ["dk1", "#000000"],
  ["lt1", "#ffffff"],
  ["dk2", "#1f2937"],
  ["lt2", "#f3f4f6"],
  ["accent1", "#2563eb"],
  ["accent2", "#16a34a"],
  ["accent3", "#d97706"],
  ["accent4", "#7c3aed"],
  ["accent5", "#0891b2"],
  ["accent6", "#dc2626"],
  ["hlink", "#2563eb"],
  ["folHlink", "#7c3aed"],
]);

function parseCellBorder(
  tcPrBody: string,
  theme?: PptxThemeColors,
): { borderColor?: string; borderWidth?: number } {
  const palette = theme ?? FALLBACK_THEME;
  for (const tag of ["a:lnL", "a:lnR", "a:lnT", "a:lnB"]) {
    const ln = matchTagBlocks(tcPrBody, tag)[0];
    if (!ln || matchTagBlocks(ln.body, "a:noFill").length > 0) continue;
    const solid = matchTagBlocks(ln.body, "a:solidFill")[0];
    const color = solid ? resolveDrawingColor(solid.body, palette) : null;
    const w = emuToPt(getXmlAttr(ln.header, "w"), 0);
    if (color || w > 0) {
      return {
        ...(color ? { borderColor: color } : {}),
        ...(w > 0 ? { borderWidth: Math.max(0.5, w) } : {}),
      };
    }
  }
  return {};
}

function parseBoolFlag(raw: string | null): boolean | undefined {
  if (raw === "1") return true;
  if (raw === "0") return false;
  return undefined;
}

function mapParaAlign(algn: string | null): PptxTableCell["align"] {
  if (algn === "ctr") return "center";
  if (algn === "r") return "right";
  if (algn === "l") return "left";
  return undefined;
}

function parseCellRunProps(
  tcBody: string,
  theme?: PptxThemeColors,
): Pick<PptxTableCell, "fontSize" | "bold" | "italic" | "color" | "align"> {
  const pPr = matchTagBlocks(tcBody, "a:pPr")[0];
  const align = mapParaAlign(pPr ? getXmlAttr(pPr.header, "algn") : null);
  const rPr = matchTagBlocks(tcBody, "a:rPr")[0];
  if (!rPr) return align ? { align } : {};
  const sz = Number.parseInt(getXmlAttr(rPr.header, "sz") ?? "0", 10);
  const bold = parseBoolFlag(getXmlAttr(rPr.header, "b"));
  const italic = parseBoolFlag(getXmlAttr(rPr.header, "i"));
  const solid = matchTagBlocks(rPr.body, "a:solidFill")[0];
  const color = solid && theme ? resolveDrawingColor(solid.body, theme) : null;
  return {
    ...(align ? { align } : {}),
    ...(sz > 0 ? { fontSize: sz / 100 } : {}),
    ...(bold !== undefined ? { bold } : {}),
    ...(italic !== undefined ? { italic } : {}),
    ...(color ? { color } : {}),
  };
}

function parseTableCellMeta(header: string, body: string, theme?: PptxThemeColors): PptxTableCell {
  const text = parseCellText(body);
  const gridSpan = Number.parseInt(getXmlAttr(header, "gridSpan") ?? "1", 10);
  const rowSpan = Number.parseInt(getXmlAttr(header, "rowSpan") ?? "1", 10);
  const hMerge = isBoolAttrTrue(header, "hMerge");
  const vMerge = isBoolAttrTrue(header, "vMerge");
  const tcPr = matchTagBlocks(body, "a:tcPr")[0]?.body ?? "";
  const directNodes = matchBalancedTags(tcPr, [
    "a:lnL",
    "a:lnR",
    "a:lnT",
    "a:lnB",
    "a:lnTlToBr",
    "a:lnBlToTr",
    "a:solidFill",
  ]);
  const fillBlock = directNodes.find((n) => n.tag === "a:solidFill");
  const fillColor = fillBlock && theme ? resolveDrawingColor(fillBlock.body, theme) : null;
  const border = parseCellBorder(tcPr, theme);
  const textStyle = parseCellRunProps(body, theme);
  return {
    text,
    ...textStyle,
    ...(fillColor ? { fillColor } : {}),
    ...border,
    ...(Number.isFinite(gridSpan) && gridSpan > 1 ? { colSpan: gridSpan } : {}),
    ...(Number.isFinite(rowSpan) && rowSpan > 1 ? { rowSpan } : {}),
    ...(hMerge ? { hMerge: true } : {}),
    ...(vMerge ? { vMerge: true } : {}),
  };
}

export function parseGraphicTable(
  frameXml: string,
  box: { x: number; y: number; width: number; height: number },
  theme?: PptxThemeColors,
): PptxTable | null {
  const tbl = matchTagBlocks(frameXml, "a:tbl")[0];
  if (!tbl) return null;
  const grid = matchTagBlocks(tbl.body, "a:tblGrid")[0];
  const colWidths = grid
    ? matchTagBlocks(grid.body, "a:gridCol").map((c) => emuToPt(getXmlAttr(c.header, "w"), 0))
    : [];
  const rows: string[][] = [];
  const cellsMatrix: PptxTableCell[][] = [];
  const rowHeights: number[] = [];
  for (const tr of matchTagBlocks(tbl.body, "a:tr")) {
    rowHeights.push(emuToPt(getXmlAttr(tr.header, "h"), 0));
    const parsedCells = matchTagBlocks(tr.body, "a:tc").map((tc) =>
      parseTableCellMeta(tc.header, tc.body, theme),
    );
    if (parsedCells.length > 0) {
      rows.push(parsedCells.map((c) => c.text));
      cellsMatrix.push(parsedCells);
    }
  }
  if (rows.length === 0) return null;
  return {
    ...box,
    rows,
    cells: cellsMatrix,
    ...(colWidths.some((w) => w > 0) ? { colWidths } : {}),
    ...(rowHeights.some((h) => h > 0) ? { rowHeights } : {}),
  };
}
