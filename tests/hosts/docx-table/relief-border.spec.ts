import { expect, test } from "@playwright/test";
import { table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";

test("DOCX an outset border is lighter at the top than at the bottom #3449", async ({
  page: p,
}) => {
  const edge = (side: string) => `<w:${side} w:val="outset" w:sz="48" w:color="000000"/>`;
  const row = `<w:tr><w:trPr><w:trHeight w:val="800" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:tcBorders>${["top", "left", "bottom", "right"].map(edge).join("")}</w:tcBorders></w:tcPr><w:p/></w:tc></w:tr>`;
  const canvas = await openDocx(p, table(row, "", [6000]));
  // The 40pt row runs from y=54; sample the middle of its top and bottom edges.
  const grey = (y: number) =>
    canvas.evaluate((c: HTMLCanvasElement, at: number) => {
      const ctx = c.getContext("2d");
      if (!ctx) throw Error("No canvas");
      const scale = c.width / 595;
      return ctx.getImageData(Math.round(200 * scale), Math.round(at * scale), 1, 1).data[0];
    }, y);
  await expect.poll(() => grey(54)).toBeGreaterThan(100);
  expect(await grey(54)).toBeLessThan(200);
  expect(await grey(94)).toBeLessThan(60);
});
