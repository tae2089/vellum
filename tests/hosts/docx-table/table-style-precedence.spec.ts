import { expect, test } from "@playwright/test";
import { captureTable, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";

const styles =
  '<w:style w:type="paragraph" w:styleId="Red"><w:rPr><w:color w:val="FF0000"/></w:rPr></w:style>' +
  '<w:style w:type="table" w:styleId="T"><w:tblStylePr w:type="firstRow"><w:rPr><w:color w:val="0000FF"/></w:rPr></w:tblStylePr></w:style>';
const text = (id: string) =>
  `<w:tc><w:p>${id ? `<w:pPr><w:pStyle w:val="${id}"/></w:pPr>` : ""}<w:r><w:t>MMMMMMMM</w:t></w:r></w:p></w:tc>`;

test("DOCX paragraph style colour beats the table style first row #2777", async ({
  page: p,
}, info) => {
  const canvas = await openDocx(
    p,
    table(
      `<w:tr>${text("Red")}${text("")}</w:tr><w:tr>${text("Red")}${text("")}</w:tr>`,
      '<w:tblStyle w:val="T"/><w:tblLook w:firstRow="1"/>',
    ),
    styles,
  );
  await captureTable(p, info, 2777);
  // Counts strongly red and strongly blue pixels in the left and right columns.
  const ink = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("No canvas");
    const scale = c.width / 595;
    const px = ctx.getImageData(0, 0, c.width, c.height).data;
    const found = { leftRed: 0, leftBlue: 0, rightBlue: 0 };
    for (let i = 0; i < px.length; i += 4) {
      const left = (i / 4) % c.width < 204 * scale;
      const red = px[i] > 180 && px[i + 1] < 100 && px[i + 2] < 100;
      const blue = px[i + 2] > 180 && px[i] < 100 && px[i + 1] < 100;
      if (left && red) found.leftRed++;
      if (left && blue) found.leftBlue++;
      if (!left && blue) found.rightBlue++;
    }
    return found;
  });
  expect(ink.leftRed).toBeGreaterThan(20);
  expect(ink.leftBlue).toBe(0);
  expect(ink.rightBlue).toBeGreaterThan(10);
});
