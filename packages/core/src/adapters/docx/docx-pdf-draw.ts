import { graphemes } from "../../graphemes.js";
import type { LayoutLine } from "./docx-layout.js";
import type { LayoutImage, LayoutParagraphBox } from "./docx-layout-types.js";
import { getRunDisplayText } from "./docx-metrics.js";
import type { DocxBorderEdge } from "./docx-types.js";

export { drawChartCmdsPdf } from "./docx-pdf-chart.js";

export function hexToRgb01(hex?: string): [number, number, number] {
  const clean = (hex ?? "#000000").replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [0, 0, 0];
  return [
    Number.parseInt(clean.slice(0, 2), 16) / 255,
    Number.parseInt(clean.slice(2, 4), 16) / 255,
    Number.parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

export function selectAsciiPdfFont(style: LayoutLine["runs"][number]["style"]): string {
  if (style.bold && style.italic) return "/F1BI";
  if (style.bold) return "/F1B";
  if (style.italic) return "/F1I";
  return "/F1";
}

export function drawRunDecorationsPdf(
  cmds: string[],
  rx: number,
  yBaseline: number,
  width: number,
  style: LayoutLine["runs"][number]["style"],
  isLink: boolean,
  escapeAscii: (s: string) => string,
): void {
  void escapeAscii;
  if (style.highlight) {
    const [hr, hg, hb] = hexToRgb01(style.highlight);
    cmds.push(
      `${hr.toFixed(3)} ${hg.toFixed(3)} ${hb.toFixed(3)} rg ${rx.toFixed(2)} ${(yBaseline - style.fontSize * 0.2).toFixed(2)} ${width.toFixed(2)} ${(style.fontSize * 1.2).toFixed(2)} re f`,
    );
  }
  const strokeColor = isLink ? "#2563eb" : style.color;
  const [sr, sg, sb] = hexToRgb01(strokeColor);
  const lw = Math.max(0.75, style.fontSize / 16).toFixed(2);
  if (style.underline || isLink) {
    const uy = yBaseline - style.fontSize * 0.14;
    const [ur, ug, ub] = hexToRgb01(isLink ? "#2563eb" : (style.underlineColor ?? style.color));
    cmds.push(
      `${ur.toFixed(3)} ${ug.toFixed(3)} ${ub.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${uy.toFixed(2)} m ${(rx + width).toFixed(2)} ${uy.toFixed(2)} l S`,
    );
    if (style.underlineStyle === "double") {
      const uy2 = uy - 2.0;
      cmds.push(
        `${ur.toFixed(3)} ${ug.toFixed(3)} ${ub.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${uy2.toFixed(2)} m ${(rx + width).toFixed(2)} ${uy2.toFixed(2)} l S`,
      );
    }
  }
  if (style.strike || style.doubleStrike) {
    const sy = yBaseline + style.fontSize * 0.34;
    if (style.doubleStrike) {
      const sy1 = sy - 1.2;
      const sy2 = sy + 1.2;
      cmds.push(
        `${sr.toFixed(3)} ${sg.toFixed(3)} ${sb.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${sy1.toFixed(2)} m ${(rx + width).toFixed(2)} ${sy1.toFixed(2)} l S`,
        `${sr.toFixed(3)} ${sg.toFixed(3)} ${sb.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${sy2.toFixed(2)} m ${(rx + width).toFixed(2)} ${sy2.toFixed(2)} l S`,
      );
    } else {
      cmds.push(
        `${sr.toFixed(3)} ${sg.toFixed(3)} ${sb.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${sy.toFixed(2)} m ${(rx + width).toFixed(2)} ${sy.toFixed(2)} l S`,
      );
    }
  }
}

export function drawMissingImagePdfPlaceholder(
  cmds: string[],
  x: number,
  y: number,
  w: number,
  h: number,
  mediaPath: string,
  escapeAscii: (s: string) => string,
): void {
  const base = mediaPath.split("/").pop() || mediaPath;
  cmds.push(
    `0.945 0.961 0.976 rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`,
    `0.580 0.639 0.722 RG 1 w [4 3] 0 d ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S [] 0 d`,
    `BT /F1 9 Tf 0.278 0.333 0.412 rg 1 0 0 1 ${(x + 8).toFixed(2)} ${(y + h / 2 - 3).toFixed(2)} Tm ([Image unavailable: ${escapeAscii(base)}]) Tj ET`,
  );
}

const DASHES: Record<string, string> = { dashed: "[3 2] 0 d ", dotted: "[1 1.5] 0 d " };

function edgeCommand(edge: DocxBorderEdge, x1: number, y1: number, x2: number, y2: number): string {
  const [r, g, b] = hexToRgb01(edge.color);
  const dash = DASHES[edge.style ?? ""] ?? "";
  return `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG ${edge.sizePt.toFixed(2)} w ${dash}${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S${dash ? " [] 0 d" : ""}`;
}

function pushShading(cmds: string[], box: LayoutParagraphBox, top: number, bottom: number): void {
  if (!box.shading) return;
  const [r, g, b] = hexToRgb01(box.shading);
  cmds.push(
    `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${box.x.toFixed(2)} ${bottom.toFixed(2)} ${box.width.toFixed(2)} ${(top - bottom).toFixed(2)} re f`,
  );
}

function pushBox(
  cmds: string[],
  box: LayoutParagraphBox,
  prev: LayoutParagraphBox | undefined,
  next: LayoutParagraphBox | undefined,
  pageH: number,
): void {
  const top = pageH - (prev ? (prev.y + prev.height + box.y) / 2 : box.y);
  const bottom = pageH - (next ? (box.y + box.height + next.y) / 2 : box.y + box.height);
  const right = box.x + box.width;
  pushShading(cmds, box, top, bottom);
  const borders = box.borders ?? {};
  const edges: [DocxBorderEdge | undefined, number, number, number, number][] = [
    [prev ? borders.between : borders.top, box.x, top, right, top],
    [next ? undefined : borders.bottom, box.x, bottom, right, bottom],
    [borders.left, box.x, top, box.x, bottom],
    [borders.right, right, top, right, bottom],
  ];
  for (const [edge, ...at] of edges) if (edge) cmds.push(edgeCommand(edge, ...at));
}

/** Paragraph shading and borders; paragraphs that share a border meet halfway (#2511). */
export function pushParagraphBoxesPdf(
  cmds: string[],
  boxes: readonly LayoutParagraphBox[] | undefined,
  pageH: number,
): void {
  for (const [i, box] of (boxes ?? []).entries()) {
    const prev = box.joinsPrevious ? boxes?.[i - 1] : undefined;
    const next = boxes?.[i + 1]?.joinsPrevious ? boxes[i + 1] : undefined;
    pushBox(cmds, box, prev, next, pageH);
  }
}

/** `under` sits below the header text, `behind` below the body, `front` above it. */
export type PdfImageLayer = "under" | "behind" | "front";

const layerOf = (image: LayoutImage & { underText?: boolean }): PdfImageLayer =>
  image.underText ? "under" : image.behindDoc ? "behind" : "front";

type PdfClip = { x: number; y: number; width: number; height: number };

/** Writes what `draw` adds inside `clip`, as the screen cuts a drawing at an exact row (#3486). */
function pushClippedPdf(
  cmds: string[],
  clip: PdfClip | undefined,
  pageH: number,
  draw: () => void,
): void {
  if (!clip) {
    draw();
    return;
  }
  const y = (pageH - clip.y - clip.height).toFixed(2);
  cmds.push(
    `q ${clip.x.toFixed(2)} ${y} ${clip.width.toFixed(2)} ${clip.height.toFixed(2)} re W n`,
  );
  draw();
  cmds.push("Q");
}

/** Draws each item, cut at its own `clip` when it has one. */
export function pushEachClipped<T extends { clip?: PdfClip }>(
  cmds: string[],
  items: readonly T[],
  pageH: number,
  draw: (item: T) => void,
): void {
  for (const item of items) pushClippedPdf(cmds, item.clip, pageH, () => draw(item));
}

/** One picture where it sits, cut at its `clip`. */
export function pushImagePdf(
  cmds: string[],
  img: LayoutImage,
  pageH: number,
  names: ReadonlyMap<string, string>,
  escapeAscii: (s: string) => string,
): void {
  pushClippedPdf(cmds, img.clip, pageH, () => {
    const y = pageH - img.y - img.height;
    const name = names.get(img.mediaPath);
    if (name)
      cmds.push(
        `q ${img.width.toFixed(2)} 0 0 ${img.height.toFixed(2)} ${img.x.toFixed(2)} ${y.toFixed(2)} cm /${name} Do Q`,
      );
    else
      drawMissingImagePdfPlaceholder(
        cmds,
        img.x,
        y,
        img.width,
        img.height,
        img.mediaPath,
        escapeAscii,
      );
  });
}

export function pushImagesPdf(
  cmds: string[],
  images: readonly LayoutImage[],
  pageH: number,
  names: ReadonlyMap<string, string>,
  layer: PdfImageLayer,
  escapeAscii: (s: string) => string,
): void {
  for (const img of images) {
    // A group's picture is painted in its turn among the group's shapes (#3431).
    if (!img.grouped && layerOf(img) === layer) pushImagePdf(cmds, img, pageH, names, escapeAscii);
  }
}

type PdfRun = LayoutLine["runs"][number];
/** Writes one piece of a run with its baseline start at `x`, `y`; returns its width. */
export type EmitPdfPiece = (
  cmds: string[],
  text: string,
  run: PdfRun,
  x: number,
  y: number,
  size: number,
) => number;

export function pushPageBackgroundPdf(
  cmds: string[],
  color: string | undefined,
  page: { width: number; height: number },
): void {
  // White text is readable only on the page colour it was written for.
  if (!color) return;
  const rgb = hexToRgb01(color)
    .map((v) => v.toFixed(3))
    .join(" ");
  cmds.push(`${rgb} rg 0 0 ${page.width.toFixed(2)} ${page.height.toFixed(2)} re f`);
}

export function pushFootnoteDividerPdf(
  cmds: string[],
  page: { height: number; footnoteDividerY?: number },
  setup: { marginLeft: number },
): void {
  if (page.footnoteDividerY === undefined) return;
  const y = (page.height - page.footnoteDividerY).toFixed(2);
  const x = setup.marginLeft;
  cmds.push(`0.58 0.64 0.72 RG 0.75 w ${x.toFixed(2)} ${y} m ${(x + 140).toFixed(2)} ${y} l S`);
}

/** `w:cols w:sep`: the lines between text columns (#3471). */
export function pushColumnRulesPdf(
  cmds: string[],
  rules: ReadonlyArray<{ x: number; top: number; bottom: number }> | undefined,
  pageH: number,
): void {
  for (const rule of rules ?? []) {
    const x = (rule.x - 0.375).toFixed(2);
    const height = (rule.bottom - rule.top).toFixed(2);
    cmds.push(`0.067 0.094 0.153 rg ${x} ${(pageH - rule.bottom).toFixed(2)} 0.75 ${height} re f`);
  }
}

/** `w:lnNumType`: the numbers right of which each column of body lines starts, as on screen (#3471). */
export function pushLineNumbersPdf(
  cmds: string[],
  page: { height: number; lines: readonly LayoutLine[] },
  setup: { marginLeft: number; lineNumbering?: { distance: number } },
): void {
  if (!setup.lineNumbering) return;
  for (const line of page.lines) {
    if (line.lineNumber === undefined) continue;
    const text = String(line.lineNumber);
    const right = Math.max(0, (line.columnX ?? setup.marginLeft) - setup.lineNumbering.distance);
    // Every Helvetica digit is 0.556 em wide; 3pt below the middle of the line is its baseline.
    const x = (right - text.length * 0.556 * 9).toFixed(2);
    const y = (page.height - line.y - line.height / 2 - 3).toFixed(2);
    cmds.push(`BT /F1 9.0 Tf 0.278 0.333 0.412 rg 1 0 0 1 ${x} ${y} Tm (${text}) Tj ET`);
  }
}

export function pushUniqueDocWarning(doc: { warnings?: string[] }, msg: string): void {
  if (!doc.warnings) doc.warnings = [];
  if (!doc.warnings.includes(msg)) doc.warnings.push(msg);
}

type PdfBoxShape = {
  x: number;
  y: number;
  width: number;
  height: number;
  rot?: number;
  fill?: string;
  stroke?: string;
};

/** A shape's box, and a frame turned as the screen turns it around its middle (`q` … `Q`). */
export function openShapePdf(cmds: string[], shape: PdfBoxShape, pageH: number): void {
  cmds.push("q");
  if (shape.rot) {
    const turn = (shape.rot * Math.PI) / 180;
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    const [cx, cy] = [shape.x + shape.width / 2, pageH - shape.y - shape.height / 2];
    const moved = [cx - c * cx - s * cy, cy + s * cx - c * cy];
    cmds.push(
      `${[c, -s, s, c].map((v) => v.toFixed(4)).join(" ")} ${moved[0]?.toFixed(2)} ${moved[1]?.toFixed(2)} cm`,
    );
  }
  const box = shapeRect(shape, pageH);
  if (shape.fill) cmds.push(`${rgbOperands(shape.fill)} rg ${box} re f`);
  if (shape.stroke) cmds.push(`${rgbOperands(shape.stroke)} RG 1 w ${box} re S`);
}

/** Clips what follows to the shape's box, as the screen clips a text box's content. */
export function clipShapePdf(cmds: string[], shape: PdfBoxShape, pageH: number): void {
  cmds.push(`${shapeRect(shape, pageH)} re W n`);
}

const shapeRect = (shape: PdfBoxShape, pageH: number) =>
  `${shape.x.toFixed(2)} ${(pageH - shape.y - shape.height).toFixed(2)} ${shape.width.toFixed(2)} ${shape.height.toFixed(2)}`;

const rgbOperands = (hex: string) =>
  hexToRgb01(hex)
    .map((v) => v.toFixed(3))
    .join(" ");

const PDF_BRACKETS = new Map([
  ["round", ["(", ")"]],
  ["square", ["[", "]"]],
  ["angle", ["〈", "〉"]],
  ["curly", ["{", "}"]],
]);
/**
 * `w:eastAsianLayout` as the screen draws it: two half-size lines between brackets, or upright
 * characters one under another (#3470).
 */
function pushEastAsianBox(
  cmds: string[],
  run: PdfRun,
  text: string,
  x: number,
  y: number,
  size: number,
  emit: EmitPdfPiece,
): void {
  const layout = run.style.eastAsianLayout;
  const put = (piece: string, fontSize: number, at: number, dy: number, anchor: number) => {
    // The screen draws these pieces without the run's direction override.
    const style = {
      ...run.style,
      fontSize,
      directionOverride: undefined,
      eastAsianLayout: undefined,
      vertAlign: undefined,
    };
    const own: string[] = [];
    const width = emit(own, piece, { ...run, text: piece, style }, 0, 0, fontSize);
    const tx = (at - width * anchor).toFixed(2);
    cmds.push(`q 1 0 0 1 ${tx} ${(y + dy).toFixed(2)} cm`, ...own, "Q");
  };
  const units = [...graphemes(text)];
  const middle = x + run.width / 2;
  if (layout?.vert) {
    units.forEach((unit, i) => {
      put(unit, size, middle, -i * size, 0.5);
    });
    return;
  }
  const [left, right] = PDF_BRACKETS.get(layout?.brackets ?? "") ?? [];
  if (left) put(left, size, x, 0, 0);
  if (right) put(right, size, x + run.width, 0, 1);
  const mid = Math.ceil(units.length / 2);
  put(units.slice(0, mid).join(""), size * 0.5, middle, size * 0.4, 0.5);
  if (units.length > mid) put(units.slice(mid).join(""), size * 0.5, middle, -size * 0.1, 0.5);
}

/** The text of one run, in the shape the screen gives it; returns the width it takes. */
export function pushPdfRunText(
  cmds: string[],
  run: PdfRun,
  x: number,
  y: number,
  size: number,
  emit: EmitPdfPiece,
): number {
  const text = getRunDisplayText(run.text, run.style);
  if (!run.style.eastAsianLayout?.vert && !run.style.eastAsianLayout?.combine)
    return emit(cmds, text, run, x, y, size);
  pushEastAsianBox(cmds, run, text, x, y, size, emit);
  return run.width;
}
