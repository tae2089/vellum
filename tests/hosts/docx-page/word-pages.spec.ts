import { expect, test } from "@playwright/test";
import { openTable, table } from "../docx-table-fixture";
import { button } from "../edit-fixture";

const line = (text: string, pPr = "") =>
  `<w:p><w:pPr>${pPr}<w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial"/><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const lines = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => line(`${name}${i}`)).join("");
const layer = (index: number) => `.page-slot[data-page="${index}"] .text-layer`;

test("DOCX Korean lines break at spaces like in Word #3722", async ({ page: p }) => {
  const text = "클라이언트와 서버가 암호화된 프로토콜을 사용하여 통신하는지 확인하고 기록한다";
  await openTable(p, line(text, '<w:ind w:right="6500"/>'));
  const rows = await p.locator(`${layer(0)} span`).evaluateAll((spans) => {
    const found = new Map<number, string>();
    for (const span of spans) {
      const top = Math.round(span.getBoundingClientRect().top);
      found.set(top, `${found.get(top) ?? ""}${span.textContent}`);
    }
    return [...found.values()];
  });
  expect(rows.length).toBeGreaterThan(2);
  const words = new Set(text.split(" "));
  for (const word of rows.flatMap((row) => row.trim().split(/\s+/))) expect(words).toContain(word);
});

test("DOCX a table row fills the page before it goes on like in Word #3722", async ({
  page: p,
}) => {
  const row = `<w:tr><w:tc>${lines("cell", 12)}</w:tc></w:tr>`;
  await openTable(p, `${lines("body", 52)}${table(row, "", [6000])}`);
  await expect(p.locator(layer(0))).toContainText("cell0");
  await expect(p.locator(layer(0))).not.toContainText("cell11");
  await button(p, "Page 2").click();
  await expect(p.locator(layer(1))).toContainText("cell11");
});

test("DOCX a section break after a page break adds no blank page #3722", async ({ page: p }) => {
  const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  await openTable(
    p,
    `${line("first")}${pageBreak}<w:p><w:pPr><w:sectPr/></w:pPr></w:p>${line("second")}`,
  );
  await expect(button(p, "Page 2")).toBeVisible();
  await expect(button(p, "Page 3")).toHaveCount(0);
  await button(p, "Page 2").click();
  await expect(p.locator(layer(1))).toContainText("second");
});
