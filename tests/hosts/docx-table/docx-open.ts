import { expect, type Page } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

/** Opens a synthetic DOCX (with optional `word/styles.xml`) through the file picker. */
export async function openDocx(
  p: Page,
  body: string,
  styles = "",
  extra: Array<{ name: string; data: Uint8Array }> = [],
) {
  const encode = (xml: string) => new TextEncoder().encode(xml);
  const parts = [
    {
      name: "word/document.xml",
      data: encode(`<w:document ${NS}><w:body>${body}</w:body></w:document>`),
    },
  ];
  if (styles)
    parts.push({ name: "word/styles.xml", data: encode(`<w:styles ${NS}>${styles}</w:styles>`) });
  parts.push(...extra);
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "table.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from(buildStoredZip(parts)),
  });
  await expect(button(p, "Page 1")).toBeVisible();
  const canvas = p.locator(".viewport canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate(
        (c: HTMLCanvasElement) =>
          c.width > 0 && c.height > 0 && c.getContext("2d")?.getImageData(4, 4, 1, 1).data[3],
      ),
    )
    .toBe(255);
  return canvas;
}

export interface Ink {
  top: number;
  bottom: number;
  left: number;
  right: number;
  count: number;
}

/** Horizontal bands of dark pixels (one per text line), in page points. */
export function inkLines(canvas: ReturnType<Page["locator"]>): Promise<Ink[]> {
  return canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("No canvas");
    const scale = c.width / 595;
    const px = ctx.getImageData(0, 0, c.width, c.height).data;
    const bands: Ink[] = [];
    let band: Ink | null = null;
    for (let y = 0; y < c.height; y++) {
      let left = c.width;
      let right = -1;
      let count = 0;
      for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        if (px[i] < 100 && px[i + 1] < 100 && px[i + 2] < 100) {
          left = Math.min(left, x);
          right = x;
          count++;
        }
      }
      if (!count) {
        band = null;
        continue;
      }
      if (!band) {
        band = {
          top: y / scale,
          bottom: y / scale,
          left: left / scale,
          right: right / scale,
          count,
        };
        bands.push(band);
        continue;
      }
      band.bottom = y / scale;
      band.left = Math.min(band.left, left / scale);
      band.right = Math.max(band.right, right / scale);
      band.count += count;
    }
    return bands;
  });
}
