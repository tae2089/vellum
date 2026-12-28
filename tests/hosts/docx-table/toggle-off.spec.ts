import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";

const run = (props = "") =>
  `<w:p><w:pPr><w:spacing w:after="200"/></w:pPr><w:r><w:rPr>${props}</w:rPr><w:t>abcdef hkmnor</w:t></w:r></w:p>`;
const styled = (id: string) =>
  `<w:p><w:pPr><w:pStyle w:val="${id}"/><w:spacing w:after="200"/></w:pPr><w:r><w:t>abcdef hkmnor</w:t></w:r></w:p>`;
const style = (id: string, rPr: string, basedOn = "") =>
  `<w:style w:type="paragraph" w:styleId="${id}">${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ""}<w:rPr>${rPr}</w:rPr></w:style>`;

test('DOCX w:val="off" turns bold and all caps off, directly and in styles #2696', async ({
  page: p,
}, info) => {
  const styles =
    style("Loud", "<w:b/><w:caps/>") +
    style("Quiet", '<w:b w:val="off"/><w:caps w:val="off"/>', "Loud");
  const canvas = await openDocx(
    p,
    run() +
      run('<w:b w:val="off"/>') +
      run('<w:caps w:val="off"/>') +
      styled("Quiet") +
      run("<w:b/><w:caps/>"),
    styles,
  );
  await captureTable(p, info, 2696);
  const [plain, ...rest] = await inkLines(canvas);
  expect(rest).toHaveLength(4);
  const width = (l: { left: number; right: number }) => l.right - l.left;
  for (const line of rest.slice(0, 3)) {
    expect(Math.abs(width(line) - width(plain))).toBeLessThan(1);
    expect(Math.abs(line.count / plain.count - 1)).toBeLessThan(0.08);
  }
  // Control: bold capitals really do differ, so the comparison above is meaningful.
  expect(width(rest[3]) - width(plain)).toBeGreaterThan(5);
});
