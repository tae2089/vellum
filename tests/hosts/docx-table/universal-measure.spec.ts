import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";

const para = (pPr = "", rPr = "", before = "0") =>
  `<w:p><w:pPr><w:spacing w:before="${before}" w:after="0"/>${pPr}</w:pPr><w:r><w:rPr>${rPr}</w:rPr><w:t>HHHH</w:t></w:r></w:p>`;

test("DOCX lengths written with units indent, space and size text #2693", async ({
  page: p,
}, info) => {
  const indent = (v: string) => `<w:ind w:left="${v}"/>`;
  const canvas = await openDocx(
    p,
    para(indent("1in")) +
      para(indent("2.54cm")) +
      para(indent("1440")) +
      para("", "", "48pt") +
      para("", '<w:sz w:val="22pt"/>'),
  );
  await captureTable(p, info, 2693);
  const lines = await inkLines(canvas);
  expect(lines).toHaveLength(5);
  const [inch, metric, twips, spaced, big] = lines;
  expect(Math.abs(inch.left - twips.left)).toBeLessThan(1);
  expect(Math.abs(metric.left - twips.left)).toBeLessThan(1);
  expect(Math.abs(twips.left - spaced.left - 72)).toBeLessThan(1);
  expect(spaced.top - twips.top).toBeGreaterThan(55);
  expect((big.right - big.left) / (spaced.right - spaced.left)).toBeGreaterThan(1.8);
});
