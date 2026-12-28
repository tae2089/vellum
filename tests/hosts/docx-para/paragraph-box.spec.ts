import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

const redBorder = (edge: string) => `<w:${edge} w:val="single" w:sz="12" w:color="C00000"/>`;

test("DOCX paragraph frame and shading include the hanging first line #2955", async ({
  page,
}, info) => {
  const edges = ["top", "left", "bottom", "right"].map(redBorder).join("");
  await recordTextPaint(page);
  const canvas = await openTable(
    page,
    `<w:p><w:pPr><w:ind w:left="1440" w:hanging="720"/><w:pBdr>${edges}</w:pBdr><w:shd w:fill="A5CDF4"/></w:pPr><w:r><w:t>Hanging first line</w:t><w:br/><w:t>Indented continuation</w:t></w:r></w:p>`,
  );
  const paint = await readTextPaint(page);
  const first = paint.find(({ text }) => text === "Hanging first line");
  const rest = paint.find(({ text }) => text === "Indented continuation");
  expect(first).toBeDefined();
  expect(rest).toBeDefined();
  const x = first?.x ?? 0;
  const y = first?.y ?? 0;
  expect((rest?.x ?? 0) - x).toBeGreaterThan(20);
  const ink = await canvas.evaluate(
    (element: HTMLCanvasElement, point) => {
      const ctx = element.getContext("2d");
      const edge =
        ctx?.getImageData(Math.round(point.x - 2), Math.round(point.y - 5), 5, 5).data ?? [];
      const fill = ctx?.getImageData(Math.round(point.x + 5), Math.round(point.y + 3), 1, 1).data;
      return {
        border: edge.some((red, i) => i % 4 === 0 && red > 110 && (edge[i + 1] ?? 255) < 80),
        shading: (fill?.[2] ?? 0) > (fill?.[0] ?? 0) + 30,
      };
    },
    { x, y },
  );
  expect(ink).toEqual({ border: true, shading: true });
  await captureTable(page, info, 2955);
});

test("DOCX shades the spacing inside joined paragraph borders #2956", async ({ page }, info) => {
  const edges = ["top", "left", "bottom", "right"].map(redBorder).join("");
  const row = (text: string, fill: string) =>
    `<w:p><w:pPr><w:spacing w:after="720"/><w:pBdr>${edges}</w:pBdr><w:shd w:fill="${fill}"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  const canvas = await openTable(
    page,
    row("First paragraph", "A5CDF4") + row("Second paragraph", "A5CDF4"),
  );
  const paint = await readTextPaint(page);
  const first = paint.find(({ text }) => text === "First paragraph");
  const second = paint.find(({ text }) => text === "Second paragraph");
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  const midpoint = ((first?.y ?? 0) + (second?.y ?? 0)) / 2;
  const sample = await canvas.evaluate(
    (element: HTMLCanvasElement, { x, y }) => {
      const rgba = element.getContext("2d")?.getImageData(Math.round(x), Math.round(y), 1, 1).data;
      return (rgba?.[2] ?? 0) - (rgba?.[0] ?? 0);
    },
    { x: (first?.x ?? 0) + 50, y: midpoint },
  );
  expect(sample).toBeGreaterThan(30);
  await captureTable(page, info, 2956);
});

test("DOCX offsets paragraph borders from text by the specified space #2855", async ({
  page,
}, info) => {
  const edges = ["top", "left"]
    .map((edge) => redBorder(edge).replace("/>", ' w:space="12"/>'))
    .join("");
  await recordTextPaint(page);
  const canvas = await openTable(
    page,
    `<w:p><w:pPr><w:pBdr>${edges}</w:pBdr></w:pPr><w:r><w:t>Spaced border</w:t></w:r></w:p>`,
  );
  const point = (await readTextPaint(page)).find(({ text }) => text === "Spaced border");
  expect(point).toBeDefined();
  const found = await canvas.evaluate(
    (element: HTMLCanvasElement, { x, y }) => {
      const ctx = element.getContext("2d");
      const hasRed = (sx: number, sy: number, width: number, height: number) =>
        ctx
          ?.getImageData(Math.round(sx), Math.round(sy), width, height)
          .data.some((r, i, data) => i % 4 === 0 && r > 120 && (data[i + 1] ?? 255) < 100) ?? false;
      return {
        left: hasRed(x - 15, y - 4, 7, 5),
        top: hasRed(x + 12, y - 27, 9, 11),
        adjacent: hasRed(x - 2, y - 4, 5, 5),
      };
    },
    { x: point?.x ?? 0, y: point?.y ?? 0 },
  );
  expect(found).toEqual({ left: true, top: true, adjacent: false });
  await captureTable(page, info, 2855);
});
