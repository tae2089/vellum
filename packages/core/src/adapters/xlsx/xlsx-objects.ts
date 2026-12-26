import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { normalizeArgb } from "./xlsx-colors.js";
import { parseCellRef } from "./xlsx-cols.js";
import { applyWorkbookSheetComments } from "./xlsx-comments.js";
import { parseSheetRels } from "./xlsx-links.js";
import type { XlsxGridLayout } from "./xlsx-renderer.js";
import { applyWorkbookSheetTables } from "./xlsx-tables.js";
import type { XlsxFormControl, XlsxSheet, XlsxSparkline } from "./xlsx-types.js";

function stripSheetPrefix(ref: string): string {
  const bang = ref.lastIndexOf("!");
  return (bang >= 0 ? ref.slice(bang + 1) : ref).replace(/\$/g, "").trim();
}

function readRangeNumbers(rangeRef: string, sheet: XlsxSheet): number[] {
  const clean = stripSheetPrefix(rangeRef);
  if (!clean) return [];
  const [a = "", b = a] = clean.split(":");
  const s = parseCellRef(a);
  const e = parseCellRef(b);
  const r0 = Math.min(s.row, e.row);
  const r1 = Math.max(s.row, e.row);
  const c0 = Math.min(s.col, e.col);
  const c1 = Math.max(s.col, e.col);
  if ((r1 - r0 + 1) * (c1 - c0 + 1) > 1000) return [];
  const out: number[] = [];
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const cell = sheet.cells.get(`${r}:${c}`);
      const num =
        cell?.rawNumericValue !== undefined
          ? cell.rawNumericValue
          : cell?.value
            ? Number(cell.value.replace(/,/g, ""))
            : Number.NaN;
      if (Number.isFinite(num)) out.push(num);
    }
  }
  return out;
}

function firstTagOf(xml: string, a: string, b: string) {
  return matchTagBlocks(xml, a)[0] ?? matchTagBlocks(xml, b)[0];
}

function parseSingleSparklineGroup(
  grp: { header: string; body: string },
  sheet: XlsxSheet,
): XlsxSparkline[] {
  const rawType = (getXmlAttr(grp.header, "type") ?? "line").toLowerCase();
  const type: XlsxSparkline["type"] =
    rawType === "column" || rawType === "stacked" ? rawType : "line";
  const seriesTag = firstTagOf(grp.body, "x14:colorSeries", "colorSeries");
  const negTag = firstTagOf(grp.body, "x14:colorNegative", "colorNegative");
  const color =
    (seriesTag ? normalizeArgb(getXmlAttr(seriesTag.header, "rgb")) : undefined) ?? "#2563eb";
  const negativeColor = negTag ? normalizeArgb(getXmlAttr(negTag.header, "rgb")) : "#dc2626";
  const items = [
    ...matchTagBlocks(grp.body, "x14:sparkline"),
    ...matchTagBlocks(grp.body, "sparkline"),
  ];
  const out: XlsxSparkline[] = [];
  for (const sp of items) {
    const f = firstTagOf(sp.body, "xm:f", "f")?.body.trim();
    const sqref = firstTagOf(sp.body, "xm:sqref", "sqref")?.body.trim();
    if (!f || !sqref) continue;
    const target = parseCellRef(stripSheetPrefix(sqref));
    out.push({
      row: target.row,
      col: target.col,
      type,
      values: readRangeNumbers(f, sheet),
      color,
      ...(negativeColor ? { negativeColor } : {}),
    });
    sheet.rows = Math.max(sheet.rows, target.row + 1);
    sheet.cols = Math.max(sheet.cols, target.col + 1);
  }
  return out;
}

/** Parses OOXML `<x14:sparklineGroups>` (line, column, stacked win/loss) into `sheet.sparklines` (#1696). */
export function parseXlsxSparklines(sheetXml: string, sheet: XlsxSheet): void {
  if (!sheetXml.includes("sparkline")) return;
  const groups = [
    ...matchTagBlocks(sheetXml, "x14:sparklineGroup"),
    ...matchTagBlocks(sheetXml, "sparklineGroup"),
  ];
  const out = groups.flatMap((grp) => parseSingleSparklineGroup(grp, sheet));
  if (out.length > 0) sheet.sparklines = out;
}

function parseVmlAnchor(
  text: string,
): { fromCol: number; fromRow: number; toCol: number; toRow: number } | null {
  const nums = text.split(",").map((p) => Number.parseInt(p.trim(), 10));
  if (nums.length < 7 || nums.some((n) => !Number.isFinite(n))) return null;
  const fromCol = Math.max(0, nums[0] ?? 0);
  const fromRow = Math.max(0, nums[2] ?? 0);
  const toCol = Math.max(fromCol, nums[4] ?? fromCol);
  const toRow = Math.max(fromRow, nums[6] ?? fromRow);
  return { fromCol, fromRow, toCol, toRow };
}

function extractVmlControlText(shapeBody: string): string {
  const tb = matchTagBlocks(shapeBody, "v:textbox")[0] ?? matchTagBlocks(shapeBody, "textbox")[0];
  if (!tb) return "";
  return decodeXmlEntities(tb.body.replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

function parseSingleVmlShape(
  sh: { body: string },
  propIdx: number,
  ctrlProps: ReadonlyArray<{ kind: string; checked: boolean; name: string }>,
  sheetName: string,
  warnings: string[],
): { control?: XlsxFormControl; consumed: boolean } {
  const cd = firstTagOf(sh.body, "x:ClientData", "ClientData");
  if (!cd) return { consumed: false };
  const objType = (getXmlAttr(cd.header, "ObjectType") ?? "").toLowerCase();
  if (objType === "note") return { consumed: false };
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
  const checkedTag = firstTagOf(cd.body, "x:Checked", "Checked");
  const vmlChecked = Boolean(checkedTag && checkedTag.body.trim() !== "0");
  const matched = ctrlProps[propIdx];
  return {
    consumed: true,
    control: {
      kind: objType === "radio" ? "radio" : "checkbox",
      label: extractVmlControlText(sh.body) || matched?.name || "",
      checked: matched ? matched.checked : vmlChecked,
      ...anchor,
    },
  };
}

function parseVmlControls(
  vmlXml: string,
  ctrlProps: ReadonlyArray<{ kind: string; checked: boolean; name: string }>,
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
): Promise<Array<{ kind: string; checked: boolean; name: string }>> {
  const ctrlProps: Array<{ kind: string; checked: boolean; name: string }> = [];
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
      name: getXmlAttr(ctrl.header, "name") ?? "",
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

/** Runs table styles, comments, sparklines, and form controls post-processing for a worksheet (#1603, #1694, #1696, #1712). */
export async function applyWorkbookSheetExtras(
  bytes: Uint8Array,
  entries: readonly ZipEntryMeta[],
  sheetPath: string,
  sheetXml: string,
  sheet: XlsxSheet,
  themeSlots: readonly string[],
  warnings: string[],
  budget: ZipReadBudget,
): Promise<void> {
  await applyWorkbookSheetTables(bytes, entries, sheetPath, sheetXml, sheet, themeSlots, budget);
  await applyWorkbookSheetComments(bytes, entries, sheetPath, sheet, warnings, budget);
  parseXlsxSparklines(sheetXml, sheet);
  await applyWorkbookSheetControls(bytes, entries, sheetPath, sheetXml, sheet, warnings, budget);
}

function drawSparklineBars(
  ctx: CanvasRenderingContext2D,
  sp: XlsxSparkline,
  px: number,
  py: number,
  pw: number,
  ph: number,
): void {
  const vals = sp.values;
  const barW = Math.max(2, pw / vals.length - 1);
  const midY = py + ph / 2;
  const maxAbs = Math.max(...vals.map(Math.abs), 1);
  vals.forEach((v, i) => {
    const bx = px + i * (pw / vals.length);
    ctx.fillStyle = v < 0 ? (sp.negativeColor ?? "#dc2626") : sp.color;
    if (sp.type === "stacked") {
      ctx.fillRect(bx, v >= 0 ? py + 1 : midY + 1, barW, Math.max(2, ph / 2 - 2));
      return;
    }
    const bh = Math.max(2, (Math.abs(v) / maxAbs) * (ph - 2));
    ctx.fillRect(bx, v >= 0 ? py + ph - bh : midY, barW, bh);
  });
}

/** Draws cell sparklines (line, column, stacked win/loss) inside target cell bounds (#1696). */
export function drawSheetSparklines(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
): void {
  for (const sp of sheet.sparklines ?? []) {
    if (sp.row < layout.rowStart || sp.row >= layout.rowEnd || sp.values.length === 0) continue;
    const x = layout.colXs[sp.col];
    const y = layout.rowYs[sp.row - layout.rowStart];
    const w = layout.colWidths[sp.col] ?? 0;
    const h = layout.rowHeights[sp.row - layout.rowStart] ?? 0;
    if (x === undefined || y === undefined || w < 10 || h < 8) continue;
    const px = x + 3;
    const py = y + 3;
    const pw = w - 6;
    const ph = h - 6;
    ctx.save();
    if (sp.type === "line") {
      const min = Math.min(...sp.values);
      const span = Math.max(...sp.values) - min || 1;
      ctx.strokeStyle = sp.color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      sp.values.forEach((v, i) => {
        const vx = px + (sp.values.length === 1 ? pw / 2 : (i / (sp.values.length - 1)) * pw);
        const vy = py + ph - ((v - min) / span) * ph;
        if (i === 0) ctx.moveTo(vx, vy);
        else ctx.lineTo(vx, vy);
      });
      ctx.stroke();
    } else {
      drawSparklineBars(ctx, sp, px, py, pw, ph);
    }
    ctx.restore();
  }
}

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
    if (ctrl.checked) {
      ctx.fillStyle = "#2563eb";
      ctx.beginPath();
      ctx.arc(x + 6, cy, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }
  ctx.fillStyle = ctrl.checked ? "#2563eb" : "#ffffff";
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

/** Draws legacy worksheet form controls (checkboxes & radio buttons) (#1712). */
export function drawSheetControls(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  fontStack: string,
): void {
  for (const ctrl of sheet.controls ?? []) {
    if (ctrl.toRow < layout.rowStart || ctrl.fromRow >= layout.rowEnd) continue;
    const x = (layout.colXs[ctrl.fromCol] ?? 42) + 6;
    const cy = (layout.rowYs[Math.max(0, ctrl.fromRow - layout.rowStart)] ?? 60) + 12;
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
