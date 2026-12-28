import { expect, type Page, test } from "@playwright/test";
import { captureTable, table } from "../docx-table-fixture";
import { button } from "../edit-fixture";
import { openDocx } from "./docx-open";

const text = (value: string, rPr = "", tcPr = "") =>
  `<w:tc><w:tcPr><w:shd w:fill="FFFF00"/>${tcPr}</w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr>${rPr}</w:rPr><w:t>${value}</w:t></w:r></w:p></w:tc>`;
const gapRow = "<w:p/>";

/** Blank space above and below the dark glyphs of each yellow cell, top to bottom (points). */
function glyphGaps(canvas: ReturnType<Page["locator"]>) {
  return canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("No canvas");
    const scale = c.width / 595;
    // A strip inside the cell, clear of its left and right borders.
    const left = Math.round(56 * scale);
    const width = Math.round(100 * scale);
    const px = ctx.getImageData(left, 0, width, c.height).data;
    const rows = Array.from({ length: c.height }, (_, y) => {
      let fill = 0;
      let dark = 0;
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (px[i] > 200 && px[i + 1] > 200 && px[i + 2] < 80) fill++;
        if (px[i] < 120 && px[i + 1] < 120) dark++;
      }
      return { inside: fill > width / 3, dark: dark > 0 };
    });
    const gaps: Array<{ above: number; below: number }> = [];
    for (let y = 0; y < rows.length; y++) {
      if (!rows[y].inside) continue;
      let end = y;
      while (rows[end + 1]?.inside) end++;
      const dark = rows.slice(y, end + 1).map((row) => row.dark);
      const first = dark.indexOf(true);
      if (first >= 0)
        gaps.push({
          above: first / scale,
          below: (dark.length - 1 - dark.lastIndexOf(true)) / scale,
        });
      y = end;
    }
    return gaps;
  });
}

test("DOCX cell text has similar space above and below it #2848", async ({ page: p }, info) => {
  const margins = '<w:tcMar><w:top w:w="200"/><w:bottom w:w="200"/></w:tcMar>';
  const single = (cell: string, trPr = "") =>
    table(`<w:tr>${trPr}${cell}</w:tr>`, "", [3000]) + gapRow;
  const canvas = await openDocx(
    p,
    single(text("HHHH")) +
      single(text("표 글자")) +
      single(text("HHHH", '<w:sz w:val="12"/>')) +
      single(text("HHHH", "", margins)) +
      single(text("HHHH"), '<w:trPr><w:trHeight w:val="240" w:hRule="exact"/></w:trPr>'),
  );
  await captureTable(p, info, 2848);
  const gaps = await glyphGaps(canvas);
  expect(gaps).toHaveLength(5);
  for (const { above, below } of gaps) expect(Math.abs(above - below)).toBeLessThan(3);
  // Explicit 10pt margins are added on both sides.
  expect(gaps[3].above - gaps[0].above).toBeGreaterThan(8);
  expect(gaps[3].below - gaps[0].below).toBeGreaterThan(8);
});

test("DOCX search highlight and link stay on the moved cell text #2848", async ({
  page: p,
}, info) => {
  const link = `<w:tc><w:p><w:pPr><w:spacing w:after="0"/></w:pPr><w:hyperlink w:anchor="here"><w:r><w:t>needle</w:t></w:r></w:hyperlink><w:r><w:rPr><w:u w:val="single"/><w:highlight w:val="green"/><w:strike/></w:rPr><w:t> marked</w:t></w:r></w:p></w:tc>`;
  const canvas = await openDocx(
    p,
    `${table(`<w:tr>${link}</w:tr>`, "", [3000])}<w:p><w:bookmarkStart w:id="1" w:name="here"/><w:bookmarkEnd w:id="1"/></w:p>`,
  );
  await button(p, "Search").click();
  await p.locator(".search-input").fill("needle");
  await p.keyboard.press("Enter");
  const hit = p.locator(".search-hit").first();
  await expect(hit).toBeVisible();
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2848-marks.png`, scale: "css" });
  const page = await canvas.boundingBox();
  const box = await hit.boundingBox();
  if (!page || !box) throw Error("Nothing to measure");
  const scale = page.width / 595;
  const [top, bottom] = [(box.y - page.y) / scale, (box.y + box.height - page.y) / scale];
  // The one-line row runs from 54pt to about 66pt: the highlight stays inside it.
  expect(top).toBeGreaterThan(54);
  expect(top).toBeLessThan(59);
  expect(bottom).toBeLessThan(72);
});
