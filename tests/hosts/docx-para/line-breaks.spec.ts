import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX reserves an extra empty line after a terminal line break #2843", async ({
  page,
}, info) => {
  const bordered = (text: string, br = "") =>
    `<w:p><w:pPr><w:pBdr>${["top", "left", "bottom", "right"].map((edge) => `<w:${edge} w:val="single" w:sz="8" w:color="D00000"/>`).join("")}</w:pBdr></w:pPr><w:r><w:t>${text}</w:t>${br}</w:r></w:p>`;
  await recordTextPaint(page);
  await openTable(
    page,
    [
      bordered("Reference start"),
      paragraph("Reference end"),
      bordered("Break start", "<w:br/>"),
      paragraph("Break end"),
    ].join(""),
  );
  const paint = await readTextPaint(page);
  const baseline = (text: string) => {
    const point = paint.find((point) => point.text === text);
    expect(point, text).toBeDefined();
    return point?.y ?? 0;
  };
  const single = baseline("Reference end") - baseline("Reference start");
  const doubled = baseline("Break end") - baseline("Break start");
  expect(single).toBeGreaterThan(0);
  expect(doubled / single).toBeGreaterThan(1.5);
  await captureTable(page, info, 2843);
});

test("DOCX empty paragraph height follows the paragraph mark size #2842", async ({
  page,
}, info) => {
  const blank = (size = "") =>
    `<w:p><w:pPr><w:shd w:fill="DCE8F5"/>${size ? `<w:rPr><w:sz w:val="${size}"/></w:rPr>` : ""}</w:pPr></w:p>`;
  await recordTextPaint(page);
  await openTable(
    page,
    [
      paragraph("Large paragraph mark"),
      blank("72"),
      paragraph("Normal paragraph mark"),
      blank(),
      paragraph("Small paragraph mark"),
      blank("8"),
      paragraph("After small paragraph mark"),
    ].join(""),
  );
  const points = await readTextPaint(page);
  const y = (label: string) => {
    const point = points.find(({ text }) => text === label);
    expect(point).toBeDefined();
    return point?.y ?? 0;
  };
  const large = y("Normal paragraph mark") - y("Large paragraph mark");
  const normal = y("Small paragraph mark") - y("Normal paragraph mark");
  const small = y("After small paragraph mark") - y("Small paragraph mark");
  expect(large).toBeGreaterThan(normal + 3);
  expect(normal).toBeGreaterThan(small + 3);
  await captureTable(page, info, 2842);
});
