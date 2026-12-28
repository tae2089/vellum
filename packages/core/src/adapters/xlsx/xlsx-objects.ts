import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { applyConditionalRuleDetails } from "./xlsx-cf-rules.js";
import { applyWorkbookSheetComments } from "./xlsx-comments.js";
import { formulaResultWarnings } from "./xlsx-formula-warnings.js";
import { parseSheetRels } from "./xlsx-links.js";
import { readHeaderFooterPictures } from "./xlsx-page/header-footer-images.js";
import { applyInCellImages } from "./xlsx-page/in-cell-images.js";
import { applyPivotStyles } from "./xlsx-page/pivot-tables.js";
import { readSheetBackground } from "./xlsx-page/sheet-background.js";
import { parseXlsxPrintSettings } from "./xlsx-print-settings.js";
import type { XlsxGridLayout } from "./xlsx-renderer.js";
import { readXlsxFrozenPane } from "./xlsx-sheet-meta.js";
import { parseXlsxSparklines } from "./xlsx-sparkline.js";
import { applyWorkbookSheetTables } from "./xlsx-tables.js";
import type { XlsxFormControl, XlsxSheet } from "./xlsx-types.js";

export { drawSheetSparklines } from "./xlsx-sparkline-draw.js";

function firstTagOf(xml: string, a: string, b: string) {
  return matchTagBlocks(xml, a)[0] ?? matchTagBlocks(xml, b)[0];
}

type ControlAnchor = Omit<XlsxFormControl, "kind" | "label" | "checked" | "mixed" | "vAlign">;
type ControlState = Pick<XlsxFormControl, "checked" | "mixed">;

interface CtrlProp extends ControlState {
  kind: string;
  name: string;
  vAlign: string | null;
}

function toControlVAlign(value: string | null | undefined): XlsxFormControl["vAlign"] {
  const align = value?.trim().toLowerCase();
  // One distributed line sits in the middle.
  if (align === "center" || align === "distributed") return "center";
  return align === "bottom" ? "bottom" : undefined;
}

/** Reads `x:Checked`: 0 is cleared, 2 is mixed and anything else is checked. */
function parseVmlCheckState(clientData: string): ControlState {
  const tag = firstTagOf(clientData, "x:Checked", "Checked");
  const value = tag?.body.trim();
  if (value === "2") return { checked: false, mixed: true };
  return { checked: value !== undefined && value !== "0" };
}

/** Reads `x:Anchor`: left column, offset, top row, offset, right column, offset, bottom row, offset. */
function parseVmlAnchor(text: string): ControlAnchor | null {
  const nums = text.split(",").map((p) => Number.parseInt(p.trim(), 10));
  if (nums.length < 7 || nums.some((n) => !Number.isFinite(n))) return null;
  const fromCol = Math.max(0, nums[0] ?? 0);
  const fromRow = Math.max(0, nums[2] ?? 0);
  const toCol = Math.max(fromCol, nums[4] ?? fromCol);
  const toRow = Math.max(fromRow, nums[6] ?? fromRow);
  const offset = (i: number) => Math.max(0, nums[i] ?? 0);
  return {
    fromCol,
    fromRow,
    toCol,
    toRow,
    fromColOffPx: offset(1),
    fromRowOffPx: offset(3),
    toColOffPx: offset(5),
    toRowOffPx: offset(7),
  };
}

/** True when the shape's own VML style sets `visibility:hidden`. */
function isVmlShapeHidden(header: string): boolean {
  let visibility = "";
  for (const declaration of (getXmlAttr(header, "style") ?? "").split(";")) {
    const [name, value] = declaration.split(":");
    if (name?.trim().toLowerCase() === "visibility") visibility = value?.trim().toLowerCase() ?? "";
  }
  return visibility === "hidden";
}

function extractVmlControlText(shapeBody: string): string {
  const tb = matchTagBlocks(shapeBody, "v:textbox")[0] ?? matchTagBlocks(shapeBody, "textbox")[0];
  if (!tb) return "";
  return decodeXmlEntities(tb.body.replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

function parseSingleVmlShape(
  sh: { header: string; body: string },
  propIdx: number,
  ctrlProps: readonly CtrlProp[],
  sheetName: string,
  warnings: string[],
): { control?: XlsxFormControl; consumed: boolean } {
  const cd = firstTagOf(sh.body, "x:ClientData", "ClientData");
  if (!cd) return { consumed: false };
  const objType = (getXmlAttr(cd.header, "ObjectType") ?? "").toLowerCase();
  if (objType === "note") return { consumed: false };
  // A hidden control still uses up its ctrlProp, so later controls keep their own.
  if (isVmlShapeHidden(sh.header)) return { consumed: true };
  if (objType !== "checkbox" && objType !== "radio") {
    warnings.push(`Sheet "${sheetName}": unsupported form control "${objType || "unknown"}".`);
    return { consumed: true };
  }
  const anchorTag = firstTagOf(cd.body, "x:Anchor", "Anchor");
  const anchor = (anchorTag ? parseVmlAnchor(anchorTag.body) : null) ?? {
    fromCol: 0,
    fromRow: propIdx,
    toCol: 2,
    toRow: propIdx,
  };
  const matched = ctrlProps[propIdx];
  return {
    consumed: true,
    control: {
      kind: objType === "radio" ? "radio" : "checkbox",
      label: extractVmlControlText(sh.body) || matched?.name || "",
      ...(matched
        ? { checked: matched.checked, mixed: matched.mixed }
        : parseVmlCheckState(cd.body)),
      ...anchor,
      vAlign: toControlVAlign(
        matched?.vAlign ?? firstTagOf(cd.body, "x:TextVAlign", "TextVAlign")?.body,
      ),
    },
  };
}

function parseVmlControls(
  vmlXml: string,
  ctrlProps: readonly CtrlProp[],
  sheetName: string,
  warnings: string[],
): XlsxFormControl[] {
  const out: XlsxFormControl[] = [];
  let propIdx = 0;
  for (const sh of matchTagBlocks(vmlXml, "v:shape")) {
    const res = parseSingleVmlShape(sh, propIdx, ctrlProps, sheetName, warnings);
    if (res.consumed) propIdx += 1;
    if (res.control) out.push(res.control);
  }
  return out;
}

async function readCtrlProps(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  sheetXml: string,
  rels: Map<string, string>,
  budget: ZipReadBudget,
): Promise<CtrlProp[]> {
  const ctrlProps: CtrlProp[] = [];
  for (const ctrl of matchTagBlocks(sheetXml, "control")) {
    const rId = getXmlAttr(ctrl.header, "r:id");
    const target = rId ? rels.get(rId)?.toLowerCase() : undefined;
    const entry = target ? entries.find((e) => e.name.toLowerCase() === target) : undefined;
    if (!entry) continue;
    const fp = matchTagBlocks(await readZipEntryText(bytes, entry, { budget }), "formControlPr")[0];
    const kind = (fp ? getXmlAttr(fp.header, "objectType") : null) ?? "CheckBox";
    const checkedAttr = (fp ? getXmlAttr(fp.header, "checked") : null)?.toLowerCase();
    ctrlProps.push({
      kind,
      checked: checkedAttr === "checked",
      mixed: checkedAttr === "mixed",
      name: getXmlAttr(ctrl.header, "name") ?? "",
      vAlign: fp ? getXmlAttr(fp.header, "textVAlign") : null,
    });
  }
  return ctrlProps;
}

async function applyWorkbookSheetControls(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  sheetPath: string,
  sheetXml: string,
  sheet: XlsxSheet,
  warnings: string[],
  budget: ZipReadBudget,
): Promise<void> {
  if (!sheetXml.includes("control") && !sheetXml.includes("legacyDrawing")) return;
  const slash = sheetPath.lastIndexOf("/");
  const dir = slash >= 0 ? sheetPath.slice(0, slash) : "xl/worksheets";
  const file = slash >= 0 ? sheetPath.slice(slash + 1) : sheetPath;
  const relsEntry = entries.find(
    (e) => e.name.toLowerCase() === `${dir}/_rels/${file}.rels`.toLowerCase(),
  );
  if (!relsEntry) return;
  const rels = parseSheetRels(await readZipEntryText(bytes, relsEntry, { budget }), dir);
  const ctrlProps = await readCtrlProps(bytes, entries, sheetXml, rels, budget);
  const ldId = getXmlAttr(matchTagBlocks(sheetXml, "legacyDrawing")[0]?.header ?? "", "r:id");
  const vmlPath = ldId ? rels.get(ldId)?.toLowerCase() : undefined;
  const vmlEntry = vmlPath ? entries.find((e) => e.name.toLowerCase() === vmlPath) : undefined;
  const controls: XlsxFormControl[] = vmlEntry
    ? parseVmlControls(
        await readZipEntryText(bytes, vmlEntry, { budget }),
        ctrlProps,
        sheet.name,
        warnings,
      )
    : ctrlProps
        .filter((p) => /^(?:checkbox|radio)$/i.test(p.kind))
        .map((p, i) => ({
          kind: p.kind.toLowerCase() === "radio" ? "radio" : "checkbox",
          label: p.name,
          checked: p.checked,
          mixed: p.mixed,
          vAlign: toControlVAlign(p.vAlign),
          fromCol: 0,
          fromRow: i,
          toCol: 2,
          toRow: i,
        }));
  if (controls.length === 0) return;
  sheet.controls = controls;
  for (const c of controls) {
    sheet.rows = Math.max(sheet.rows, c.toRow + 1);
    sheet.cols = Math.max(sheet.cols, c.toCol + 1);
  }
}

/** Runs table styles, comments, conditional formatting details, sparklines, and form controls post-processing for a worksheet (#1603, #1694, #1696, #1712). */
export async function applyWorkbookSheetExtras(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  sheetPath: string,
  sheetXml: string,
  sheet: XlsxSheet,
  themeSlots: readonly string[],
  warnings: string[],
  budget: ZipReadBudget,
  wbXml = "",
): Promise<void> {
  if (sheetXml.includes("chartsheet") && matchTagBlocks(sheetXml, "chartsheet").length > 0) {
    sheet.chartSheet = true;
  }
  sheet.backgroundPicture = await readSheetBackground(
    bytes,
    entries,
    sheetPath,
    sheetXml,
    warnings,
    budget,
  );
  await applyWorkbookSheetTables(bytes, entries, sheetPath, sheetXml, sheet, themeSlots, budget);
  await applyPivotStyles(bytes, entries, sheetPath, sheetXml, sheet, themeSlots, budget);
  await applyWorkbookSheetComments(bytes, entries, sheetPath, sheet, warnings, budget);
  applyConditionalRuleDetails(sheetXml, sheet, themeSlots, warnings);
  parseXlsxSparklines(sheetXml, sheet, themeSlots);
  await applyWorkbookSheetControls(bytes, entries, sheetPath, sheetXml, sheet, warnings, budget);
  if (wbXml) {
    const pictures = await readHeaderFooterPictures(bytes, entries, sheetPath, sheetXml, budget);
    parseXlsxPrintSettings(wbXml, sheetXml, sheet, warnings, themeSlots, pictures);
  }
  sheet.frozenPane = readXlsxFrozenPane(sheetXml);
  await applyInCellImages(bytes, entries, sheetXml, sheet, warnings, budget);
  warnings.push(...formulaResultWarnings(sheet));
}

const MIXED_FILL = "#94a3b8";

function drawControlGlyph(
  ctx: CanvasRenderingContext2D,
  ctrl: XlsxFormControl,
  x: number,
  cy: number,
): void {
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 1.2;
  if (ctrl.kind === "radio") {
    ctx.beginPath();
    ctx.arc(x + 6, cy, 5.5, 0, Math.PI * 2);
    ctx.stroke();
    if (ctrl.checked || ctrl.mixed) {
      ctx.fillStyle = ctrl.mixed ? MIXED_FILL : "#2563eb";
      ctx.beginPath();
      ctx.arc(x + 6, cy, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }
  ctx.fillStyle = ctrl.mixed ? MIXED_FILL : ctrl.checked ? "#2563eb" : "#ffffff";
  ctx.fillRect(x, cy - 5.5, 11, 11);
  ctx.strokeRect(x, cy - 5.5, 11, 11);
  if (!ctrl.checked) return;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(x + 2, cy);
  ctx.lineTo(x + 4.8, cy + 3);
  ctx.lineTo(x + 9, cy - 3);
  ctx.stroke();
}

const CONTROL_INSET_X = 6;
const CONTROL_LINE_H = 16;

/** X of an anchor edge. Offsets run in reading direction and stay inside their column. */
function controlEdgeX(layout: XlsxGridLayout, col: number, off: number | undefined): number {
  const last = Math.max(0, layout.colXs.length - 1);
  const x = layout.colXs[Math.min(col, last)] ?? 42;
  const w = layout.colWidths[Math.min(col, last)] ?? 0;
  const within = col > last ? w : Math.min(off ?? w, w);
  const rtl = layout.colXs.length >= 2 && (layout.colXs[0] ?? 0) > (layout.colXs[1] ?? 0);
  return rtl ? x + w - within : x + within;
}

function controlEdgeY(layout: XlsxGridLayout, row: number, off: number | undefined): number {
  const h = layout.rowHeights[row] ?? 0;
  return (layout.rowYs[row] ?? 60) + Math.min(off ?? h, h);
}

/** Left edge and vertical middle of a control's line, or null when this page shows none of it. */
function placeControl(
  ctrl: XlsxFormControl,
  layout: XlsxGridLayout,
): { x: number; cy: number } | null {
  if (ctrl.toRow < layout.rowStart || ctrl.fromRow >= layout.rowEnd) return null;
  const startsHere = ctrl.fromRow >= layout.rowStart;
  const top = startsHere
    ? controlEdgeY(layout, ctrl.fromRow - layout.rowStart, ctrl.fromRowOffPx ?? 0)
    : controlEdgeY(layout, 0, 0);
  const bottom =
    ctrl.toRow < layout.rowEnd
      ? controlEdgeY(layout, ctrl.toRow - layout.rowStart, ctrl.toRowOffPx)
      : controlEdgeY(layout, layout.rowEnd - layout.rowStart - 1, undefined);
  if (!startsHere && bottom <= top) return null;
  const left = Math.min(
    controlEdgeX(layout, ctrl.fromCol, ctrl.fromColOffPx ?? 0),
    controlEdgeX(layout, ctrl.toCol, ctrl.toColOffPx),
  );
  const slack = Math.max(0, bottom - top - CONTROL_LINE_H);
  const shift = ctrl.vAlign === "center" ? slack / 2 : ctrl.vAlign === "bottom" ? slack : 0;
  return { x: left + CONTROL_INSET_X, cy: top + shift + CONTROL_LINE_H / 2 };
}

/** Draws legacy worksheet form controls (checkboxes & radio buttons) (#1712). */
export function drawSheetControls(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  fontStack: string,
): void {
  for (const ctrl of sheet.controls ?? []) {
    const place = placeControl(ctrl, layout);
    if (!place) continue;
    const { x, cy } = place;
    ctx.save();
    drawControlGlyph(ctx, ctrl, x, cy);
    if (ctrl.label) {
      ctx.fillStyle = "#0f172a";
      ctx.font = `400 11px ${fontStack}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(ctrl.label, x + 16, cy);
    }
    ctx.restore();
  }
}
