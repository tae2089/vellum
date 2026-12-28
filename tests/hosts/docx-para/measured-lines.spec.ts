import { expect, test } from "@playwright/test";
import { openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX measures a known explicit font but preserves default line spacing #3405", async ({
  page,
}) => {
  const row = (label: string, font = "") =>
    `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:sz w:val="56"/>${font ? `<w:rFonts w:ascii="${font}"/>` : ""}</w:rPr><w:t>${label} first</w:t><w:br/><w:t>${label} last</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openTable(
    page,
    row("Default") + row("Georgia", "Georgia") + row("Unavailable", "Vellum missing font 3405"),
  );
  const paint = await readTextPaint(page);
  const y = (name: string) => {
    const point = paint.find(({ text }) => text === name);
    expect(point, name).toBeDefined();
    return point?.y ?? 0;
  };
  const distance = (name: string) => y(`${name} last`) - y(`${name} first`);
  expect(distance("Default")).toBeCloseTo(28 * 1.45);
  expect(distance("Unavailable")).toBeCloseTo(distance("Default"));
  const canMeasure = await page.evaluate(() => {
    const ctx =
      typeof OffscreenCanvas === "function"
        ? new OffscreenCanvas(1, 1).getContext("2d")
        : document.createElement("canvas").getContext("2d");
    if (!ctx) return false;
    ctx.font = "100px sans-serif";
    const a = ctx.measureText("HgWmn123");
    ctx.font = '100px "Georgia", sans-serif';
    const b = ctx.measureText("HgWmn123");
    return (
      Number.isFinite(b.fontBoundingBoxAscent + b.fontBoundingBoxDescent) &&
      (a.width !== b.width || a.fontBoundingBoxAscent !== b.fontBoundingBoxAscent)
    );
  });
  if (canMeasure) expect(Math.abs(distance("Georgia") - distance("Default"))).toBeGreaterThan(2);
  else expect(distance("Georgia")).toBeCloseTo(distance("Default"));
});
