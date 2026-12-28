import type { LayoutLine } from "./docx-layout.js";
import type { LayoutImage, LayoutParagraphBox } from "./docx-layout-types.js";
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

export function pushImagesPdf(
  cmds: string[],
  images: readonly LayoutImage[],
  pageH: number,
  names: ReadonlyMap<string, string>,
  layer: PdfImageLayer,
  escapeAscii: (s: string) => string,
): void {
  for (const img of images) {
    if (layerOf(img) !== layer) continue;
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
  }
}
