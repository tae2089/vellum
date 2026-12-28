import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";

const para = (pPr: string, rPr: string) =>
  `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:rPr>${rPr}</w:rPr><w:t>HHHH</w:t></w:r></w:p>`;
const samples =
  para("", '<w:b w:val="off"/>') +
  para("", '<w:sz w:val="24pt"/>') +
  para('<w:ind w:left="1in"/>', "") +
  para('<w:spacing w:after="1in"/>', "") +
  para("", "");

test("DOCX over 64KB reads off and unit lengths like a small one #2990", async ({
  page: p,
}, info) => {
  const first = async (body: string) => (await inkLines(await openDocx(p, body))).slice(0, 5);
  const small = await first(samples);
  const padding = para("", "").repeat(1500);
  expect((samples + padding).length).toBeGreaterThan(64 * 1024);
  const large = await first(samples + padding);
  await captureTable(p, info, 2990);
  expect(large).toHaveLength(5);
  for (const [i, line] of large.entries()) {
    for (const side of ["top", "bottom", "left", "right"] as const)
      expect(Math.abs(line[side] - small[i][side])).toBeLessThan(2);
    expect(Math.abs(line.count / small[i].count - 1)).toBeLessThan(0.1);
  }
  // Guards against both files being wrong in the same way.
  expect(large[2].left - large[0].left).toBeGreaterThan(70);
});
