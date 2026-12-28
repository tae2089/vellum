import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openDocx } from "./docx-open";

const para = (fonts: string) =>
  `<w:p><w:pPr><w:spacing w:after="210"/></w:pPr><w:r><w:rPr>${fonts}</w:rPr><w:t>iiiiiiiiii 123</w:t></w:r></w:p>`;

test("DOCX Latin letters use the ascii font, not the East Asian one #2753", async ({
  page: p,
}, info) => {
  const latin = 'w:ascii="Courier New" w:hAnsi="Courier New"';
  const canvas = await openDocx(
    p,
    para(`<w:rFonts ${latin} w:eastAsia="Arial"/>`) +
      para(`<w:rFonts ${latin}/>`) +
      para('<w:rFonts w:eastAsia="Courier New"/>') +
      para(""),
  );
  await captureTable(p, info, 2753);
  // Right edge of the text of each line; lines are 22pt apart from the 54pt margin.
  const widths = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("No canvas");
    const scale = c.width / 595;
    return [0, 1, 2, 3].map((line) => {
      const [w, h] = [Math.round(300 * scale), Math.round(18 * scale)];
      const px = ctx.getImageData(0, Math.round((54 + line * 22) * scale), w, h).data;
      let edge = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] < 170) edge = Math.max(edge, (i / 4) % w);
      return edge / scale;
    });
  });
  const [both, mono, eastOnly, plain] = widths;
  expect(Math.abs(both - mono)).toBeLessThan(2);
  expect(Math.abs(eastOnly - plain)).toBeLessThan(2);
  // Monospaced "i"s are far wider than proportional ones.
  expect(mono - plain).toBeGreaterThan(20);
});
