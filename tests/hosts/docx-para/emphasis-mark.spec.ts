import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX comma emphasis differs in shape from dot emphasis #2819", async ({ page }, info) => {
  const mark = (name: string) =>
    `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="1920" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:sz w:val="96"/><w:em w:val="${name}"/></w:rPr><w:t>XXXX</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  const canvas = await openTable(page, ["dot", "dot", "comma"].map(mark).join(""));
  const samples = (await readTextPaint(page)).filter(({ text }) => text === "XXXX").slice(0, 3);
  expect(samples).toHaveLength(3);
  const result = await canvas.evaluate((element: HTMLCanvasElement, points) => {
    const ctx = element.getContext("2d");
    const factor = ((points[1]?.y ?? 0) - (points[0]?.y ?? 0)) / 96;
    const patch = (point: { x: number; y: number }) => {
      const width = Math.ceil(factor * 35);
      const height = Math.ceil(factor * 16);
      const data = ctx?.getImageData(
        Math.round(point.x),
        Math.round(point.y - 52 * factor),
        width,
        height,
      ).data;
      return Array.from({ length: width * height }, (_, i) => (data?.[i * 4] ?? 255) < 128);
    };
    const [dot, control, comma] = points.map(patch);
    const difference = (other: boolean[] = []) =>
      dot?.filter((pixel, i) => pixel !== other[i]).length ?? 0;
    return {
      counts: [dot, control, comma].map((ink) => ink?.filter(Boolean).length ?? 0),
      controlDiff: difference(control),
      commaDiff: difference(comma),
    };
  }, samples);
  expect(Math.min(...result.counts)).toBeGreaterThan(5);
  expect(result.commaDiff).toBeGreaterThan(result.controlDiff + 5);
  await captureTable(page, info, 2819);
});
