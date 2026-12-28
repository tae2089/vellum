import { graphemes } from "../../graphemes.js";
import type { MathItem } from "../office-math/items.js";
import type { LayoutLine } from "./docx-layout.js";
import type { LayoutImage, LayoutParagraphBox } from "./docx-layout-types.js";
import { getRunDisplayText } from "./docx-metrics.js";
import { drawBorderLine, pageBorderPlan } from "./docx-page/page-borders.js";
import { borderEdgePdf, PdfShapeCanvas } from "./docx-pdf-chart.js";
import { pictureEffectPdf, pushMathPdf } from "./docx-pdf-font.js";
import type { DocxBorderEdge, DocxPageSetup } from "./docx-types.js";

export { drawChartCmdsPdf } from "./docx-pdf-chart.js";
export { drawShapePathPdf } from "./docx-pdf-gradient.js";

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
  for (const [edge, ...at] of edges) if (edge) cmds.push(borderEdgePdf(edge, ...at));
}

/** A border of one style on all four sides of a box, given from its bottom-left corner. */
export function pushBoxBordersPdf(
  cmds: string[],
  edge: DocxBorderEdge,
  { x, y, width, height }: { x: number; y: number; width: number; height: number },
): void {
  const [right, top] = [x + width, y + height];
  cmds.push(
    borderEdgePdf(edge, x, top, right, top),
    borderEdgePdf(edge, right, top, right, y),
    borderEdgePdf(edge, right, y, x, y),
    borderEdgePdf(edge, x, y, x, top),
  );
}

/** Paragraph shading and borders; paragraphs that share a border meet halfway (#2511). */
export function pushParagraphBoxesPdf(
  cmds: string[],
  all: readonly LayoutParagraphBox[] | undefined,
  pageH: number,
  /** The header's own boxes (`inHeader`) are painted before its text, the rest after (#3430). */
  header = false,
): void {
  const boxes = all?.filter((box) => "inHeader" in box === header);
  for (const [i, box] of (boxes ?? []).entries()) {
    const prev = box.joinsPrevious ? boxes?.[i - 1] : undefined;
    const next = boxes?.[i + 1]?.joinsPrevious ? boxes[i + 1] : undefined;
    pushBox(cmds, box, prev, next, pageH);
  }
}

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

export function pushEachClipped<T extends { clip?: PdfClip }>(
  cmds: string[],
  items: readonly T[],
  pageH: number,
  draw: (item: T) => void,
): void {
  for (const item of items) pushClippedPdf(cmds, item.clip, pageH, () => draw(item));
}

/** Crop, turn, flips and outline as the screen paints them, `y` the box's bottom (#3557). */
function pushStyledPicturePdf(cmds: string[], img: LayoutImage, y: number, name: string): void {
  const style = img.pictureStyle;
  const { x, width, height } = img;
  const box = `${x.toFixed(2)} ${y.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)} re`;
  cmds.push("q");
  if (style?.rot || style?.flipH || style?.flipV) cmds.push(turnedAroundMiddle(img, y, style));
  const crop = style?.crop;
  const wide = width / (1 - (crop?.l ?? 0) - (crop?.r ?? 0));
  const tall = height / (1 - (crop?.t ?? 0) - (crop?.b ?? 0));
  const left = x - (crop?.l ?? 0) * wide;
  const bottom = y - (crop?.b ?? 0) * tall;
  if (crop) cmds.push(`${box} W n`);
  cmds.push(
    `q ${wide.toFixed(2)} 0 0 ${tall.toFixed(2)} ${left.toFixed(2)} ${bottom.toFixed(2)} cm /${name} Do Q`,
  );
  const edge = style?.border;
  if (edge) cmds.push(`${rgbOperands(edge.color)} RG ${edge.width.toFixed(2)} w ${box} S`);
  cmds.push("Q");
}

/** Turn (clockwise on screen) and flips about the middle of the box, as one `cm`. */
function turnedAroundMiddle(
  { x, width, height }: LayoutImage,
  y: number,
  style: NonNullable<LayoutImage["pictureStyle"]>,
): string {
  const turn = ((style.rot ?? 0) * Math.PI) / 180;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const [sx, sy] = [style.flipH ? -1 : 1, style.flipV ? -1 : 1];
  const [a, b, d, e] = [c * sx, -s * sx, s * sy, c * sy];
  const [cx, cy] = [x + width / 2, y + height / 2];
  const matrix = [a, b, d, e].map((v) => v.toFixed(4)).join(" ");
  return `${matrix} ${(cx - a * cx - d * cy).toFixed(2)} ${(cy - b * cx - e * cy).toFixed(2)} cm`;
}

export function pushImagePdf(
  cmds: string[],
  img: LayoutImage,
  pageH: number,
  names: ReadonlyMap<string, string>,
  escapeAscii: (s: string) => string,
  effects?: Parameters<typeof pictureEffectPdf>[0],
): void {
  const withEffects = (name: string) =>
    effects ? pictureEffectPdf(effects, name, img.pictureStyle) : name;
  pushClippedPdf(cmds, img.clip, pageH, () => {
    const y = pageH - img.y - img.height;
    const name = names.get(img.mediaPath);
    if (name) pushStyledPicturePdf(cmds, img, y, withEffects(name));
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
  effects?: Parameters<typeof pictureEffectPdf>[0],
): void {
  for (const img of images) {
    // A group's picture is painted in its turn among the group's shapes (#3431).
    if (!img.grouped && layerOf(img) === layer)
      pushImagePdf(cmds, img, pageH, names, escapeAscii, effects);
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

/** The page colour, then the page border over it, both under everything else. */
export function pushPageBackgroundPdf(
  cmds: string[],
  color: string | undefined,
  page: { width: number; height: number; pageIndex: number; sectionPageNumber?: number },
  setup: DocxPageSetup,
): void {
  const number = page.sectionPageNumber ?? page.pageIndex + 1;
  const plan = pageBorderPlan(setup, page.width, page.height, number);
  // White text is readable only on the page colour it was written for.
  if (color) fillPagePdf(cmds, color, page);
  // The screen's own stroking, on a canvas that writes PDF (#3717).
  const canvas = new PdfShapeCanvas(cmds, page.height) as unknown as CanvasRenderingContext2D;
  for (const line of Object.values(plan ?? {})) drawBorderLine(canvas, line);
}

function fillPagePdf(cmds: string[], color: string, page: { width: number; height: number }): void {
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
};

/** A frame for a shape's text, turned as the screen turns the shape around its middle (`q` … `Q`). */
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
  const { math } = run.style as { math?: MathItem[] };
  if (math) {
    // Stacked as on screen; the run's width is the narrower one layout gave the box (#3406).
    const fill = rgbOperands(run.style.color);
    // Search and copy read the formula on one line, as they do on screen.
    const units = Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
    const actual = units.map((u) => u.toString(16).padStart(4, "0")).join("");
    cmds.push(`/Span << /ActualText <FEFF${actual}> >> BDC`);
    pushMathPdf(cmds, math, x, y, size, fill, (piece, px, py, at) => {
      const style = { ...run.style, fontSize: at, math: undefined, vertAlign: undefined };
      emit(cmds, piece, { ...run, text: piece, style }, px, py, at);
    });
    cmds.push("EMC");
    return run.width;
  }
  if (!run.style.eastAsianLayout?.vert && !run.style.eastAsianLayout?.combine)
    return emit(cmds, text, run, x, y, size);
  pushEastAsianBox(cmds, run, text, x, y, size, emit);
  return run.width;
}
