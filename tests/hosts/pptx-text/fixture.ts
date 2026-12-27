import type { Locator } from "@playwright/test";

const EMU = 12700;

export const run = (text: string, props = 'sz="2000"') =>
  `<a:r><a:rPr ${props}/><a:t>${text}</a:t></a:r>`;
export const para = (runs: string, pPr = "") => `<a:p>${pPr}${runs}</a:p>`;

/** A text box positioned in points on the 720 x 405 pt slide. */
export function textBox(
  x: number,
  y: number,
  w: number,
  h: number,
  paragraphs: string,
  lstStyle = "",
  ph = "",
) {
  return `<p:sp><p:nvSpPr><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x * EMU}" y="${y * EMU}"/><a:ext cx="${w * EMU}" cy="${h * EMU}"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle>${lstStyle}</a:lstStyle>${paragraphs}</p:txBody></p:sp>`;
}

/** Dark pixels inside a region given in slide points; edges are returned in points. */
export function ink(canvas: Locator, region: [number, number, number, number]) {
  return canvas.evaluate((c: HTMLCanvasElement, [x, y, w, h]) => {
    const scale = c.width / 720;
    const [px, py, pw, ph] = [x, y, w, h].map((v) => Math.round(v * scale)) as [
      number,
      number,
      number,
      number,
    ];
    const data = c.getContext("2d")?.getImageData(px, py, pw, ph).data ?? new Uint8ClampedArray();
    let count = 0;
    let left = pw;
    let right = -1;
    let top = ph;
    let bottom = -1;
    for (let i = 0; i < data.length; i += 4) {
      if ((data[i] ?? 255) + (data[i + 1] ?? 255) + (data[i + 2] ?? 255) > 450) continue;
      const cx = (i / 4) % pw;
      const cy = Math.floor(i / 4 / pw);
      count += 1;
      left = Math.min(left, cx);
      right = Math.max(right, cx);
      top = Math.min(top, cy);
      bottom = Math.max(bottom, cy);
    }
    return {
      count,
      left: x + left / scale,
      right: x + (right + 1) / scale,
      top: y + top / scale,
      bottom: y + (bottom + 1) / scale,
    };
  }, region);
}
