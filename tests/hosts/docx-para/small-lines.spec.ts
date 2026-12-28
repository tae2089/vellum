import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX compact ordinary and tabbed lines at 6pt #2848", async ({ page }, info) => {
  const row = (label: string, size: number, tab: boolean, fill: string) =>
    `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:shd w:fill="${fill}"/>${tab ? '<w:tabs><w:tab w:pos="900" w:val="left"/></w:tabs>' : ""}</w:pPr><w:r><w:rPr><w:sz w:val="${size}"/></w:rPr><w:t>${label}</w:t>${tab ? "<w:tab/><w:t>Tabbed</w:t>" : ""}</w:r></w:p>`;
  const body = [false, true]
    .flatMap((tab) =>
      [22, 12].flatMap((size) =>
        [1, 2].map((n) =>
          row(
            `${tab ? "Tab" : "Plain"} ${size === 22 ? "standard" : "small"} ${n}`,
            size,
            tab,
            size === 22 ? "DCE8F5" : "D5F1E4",
          ),
        ),
      ),
    )
    .join("");
  await recordTextPaint(page);
  await openTable(page, body);
  const paint = await readTextPaint(page);
  const y = (label: string) => {
    const point = paint.find(({ text }) => text === label);
    expect(point).toBeDefined();
    return point?.y ?? 0;
  };
  for (const type of ["Plain", "Tab"]) {
    const normal = y(`${type} standard 2`) - y(`${type} standard 1`);
    const compact = y(`${type} small 2`) - y(`${type} small 1`);
    expect(compact / normal).toBeLessThan(0.7);
  }
  await captureTable(page, info, 2848);
});
