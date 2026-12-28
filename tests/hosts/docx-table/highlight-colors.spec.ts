import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX highlight uses the full Word colours #2815", async ({ page: p }, info) => {
  const run = (name: string) =>
    `<w:r><w:rPr><w:highlight w:val="${name}"/></w:rPr><w:t>MMMM</w:t></w:r>`;
  const canvas = await openDocx(
    p,
    `<w:p>${["yellow", "green", "red", "blue"].map(run).join("")}</w:p>`,
  );
  await captureTable(p, info, 2815);
  const line = await countColors(canvas, { x: 50, y: 54, width: 250, height: 16 });
  for (const color of [line.yellow, line.green, line.red, line.blue])
    expect(color).toBeGreaterThan(150);
});
