import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";

const styles =
  '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:b/><w:caps/></w:rPr></w:style>' +
  '<w:style w:type="character" w:styleId="C"><w:rPr><w:b/><w:caps/></w:rPr></w:style>';
const para = (pPr: string, rPr: string) =>
  `<w:p><w:pPr>${pPr}<w:spacing w:after="200"/></w:pPr><w:r><w:rPr>${rPr}</w:rPr><w:t>abcdef hkmnor</w:t></w:r></w:p>`;

test("DOCX bold and caps from both styles cancel out #2571", async ({ page: p }, info) => {
  const styled = '<w:pStyle w:val="P"/>';
  const canvas = await openDocx(
    p,
    para("", "") + para(styled, '<w:rStyle w:val="C"/>') + para(styled, ""),
    styles,
  );
  await captureTable(p, info, 2571);
  const [plain, both, loud] = await inkLines(canvas);
  const width = (line: { left: number; right: number }) => line.right - line.left;
  expect(Math.abs(width(both) - width(plain))).toBeLessThan(2);
  expect(width(loud) - width(plain)).toBeGreaterThan(5);
});
