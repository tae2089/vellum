import type { LayoutLine } from "./docx-layout.js";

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
