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
