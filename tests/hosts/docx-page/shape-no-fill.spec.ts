import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";

const color = (hex: string) => `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;
const outline = (hex: string) => `<a:ln w="25400">${color(hex)}</a:ln>`;
const hidden = `<a:extLst><a:ext uri="{909E8E84-426E-40DD-AFC4-6F175D3DCCD1}"><a14:hiddenFill xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main">${color("00AA00")}</a14:hiddenFill></a:ext></a:extLst>`;
const textbox = (props: string) =>
  `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="2540000" cy="635000"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/>${props}</wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

/** Colors of the pixels inside each shape, a quarter of the way across, clear of text and edges. */
test("#2593 DOCX shapes without a fill stay transparent", async ({ page: p }, info) => {
  const canvas = await openTable(
    p,
    textbox(`<a:noFill/>${outline("FF0000")}`) +
      textbox(outline("000000")) +
      textbox(`<a:noFill/>${outline("0000FF")}${hidden}`),
  );
  const edges = await canvas.evaluate((c: HTMLCanvasElement) => {
    const x = Math.round((c.width * (54 + 40)) / 595);
    const data = c.getContext("2d")?.getImageData(x, 0, 1, c.height).data;
    const runs: { ink: boolean; size: number }[] = [];
    for (let y = 0; data && y < c.height; y++) {
      const [r = 255, g = 255, b = 255] = data.slice(y * 4, y * 4 + 3);
      const ink = Math.min(r, g, b) < 200;
      const last = runs.at(-1);
      if (last?.ink === ink) last.size++;
      else runs.push({ ink, size: 1 });
    }
    return { height: c.height, runs };
  });
  // Outlines are thin horizontal strokes; a filled shape would be one tall inked run.
  const inked = edges.runs.filter((run) => run.ink);
  expect(inked.length).toBeGreaterThanOrEqual(4);
  for (const run of inked) expect(run.size / edges.height).toBeLessThan(10 / 842);
  await captureTable(p, info, 2593);
});
