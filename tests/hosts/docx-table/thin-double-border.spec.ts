import { expect, test } from "@playwright/test";
import { table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";

test("DOCX a thin double border shows two lines #3437", async ({ page: p }) => {
  const row = `<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="double" w:sz="4" w:color="000000"/><w:left w:val="nil"/><w:right w:val="nil"/><w:bottom w:val="nil"/></w:tcBorders></w:tcPr><w:p/></w:tc></w:tr>`;
  const canvas = await openDocx(p, table(row, "", [6000]));
  // Separate runs of inked pixels down a line through the top border.
  const runs = () =>
    canvas.evaluate((c: HTMLCanvasElement) => {
      const ctx = c.getContext("2d");
      if (!ctx) throw Error("No canvas");
      const scale = c.width / 595;
      const top = Math.round(46 * scale);
      const px = ctx.getImageData(Math.round(100 * scale), top, 1, Math.round(16 * scale)).data;
      let found = 0;
      let inked = false;
      for (let i = 0; i < px.length; i += 4) {
        const now = px[i] < 200;
        if (now && !inked) found++;
        inked = now;
      }
      return found;
    });
  await expect.poll(runs).toBe(2);
});
