import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";

/** Counts red pixels and the separate rows of dark ink inside the box. */
function inkRows(c: HTMLCanvasElement) {
  const left = Math.round((c.width * 56) / 595);
  const width = Math.round((c.width * 190) / 595);
  const top = Math.round((c.height * 56) / 842);
  const height = Math.round((c.height * 195) / 842);
  const data = c.getContext("2d")?.getImageData(left, top, width, height).data ?? [];
  const inked: boolean[] = new Array(height).fill(false);
  let red = 0;
  for (let i = 0; i < data.length; i += 4) {
    if ((data[i] ?? 0) > 180 && (data[i + 1] ?? 0) < 90) red++;
    if ((data[i] ?? 255) < 120) inked[Math.floor(i / 4 / width)] = true;
  }
  return { red, lines: inked.filter((dark, y) => dark && !inked[y - 1]).length };
}

const run = (body: string, props = "") => `<w:r><w:rPr>${props}</w:rPr>${body}</w:r>`;
const t = (text: string) => `<w:t xml:space="preserve">${text}</w:t>`;

test("#2594 DOCX text box keeps paragraphs, wrapping and formatting", async ({ page: p }, info) => {
  const content = `<w:p>${run(t("first paragraph"))}</w:p><w:p>${run(t("second paragraph"))}</w:p><w:p>${run(t("a long sentence that must wrap inside the box ".repeat(3)))}</w:p><w:p>${run(t("RED"), '<w:color w:val="FF0000"/><w:sz w:val="48"/>')}</w:p>`;
  const shape = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="2540000" cy="2540000"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:ln><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></wps:spPr><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const canvas = await openTable(p, shape);
  // Rows with red ink, and dark rows inside the box: several separate text lines.
  const rows = await canvas.evaluate(inkRows);
  expect(rows.lines).toBeGreaterThanOrEqual(5);
  expect(rows.red).toBeGreaterThan(20);
  await captureTable(p, info, 2594);
});
