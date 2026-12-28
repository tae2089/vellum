import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { openDocxParts, readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX paints heavy and middle-dot tab leaders #2806", async ({ page }, info) => {
  const row = (leader: string, label: string) =>
    `<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="5400" w:leader="${leader}"/></w:tabs></w:pPr><w:r><w:rPr><w:sz w:val="38"/><w:color w:val="C00000"/></w:rPr><w:t>${label}</w:t><w:tab/><w:t>Match</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  const canvas = await openTable(
    page,
    row("heavy", "Heavy leader") + row("middleDot", "Middle dot leader"),
  );
  const paint = await readTextPaint(page);
  expect(paint.some(({ text }) => /^·{3,}$/.test(text))).toBe(true);
  const heavy = paint.find(({ text }) => text === "Heavy leader");
  expect(heavy).toBeDefined();
  const count = await canvas.evaluate(
    (element: HTMLCanvasElement, point) => {
      const data =
        element
          .getContext("2d")
          ?.getImageData(Math.round(point.x + 175), Math.round(point.y - 1), 28, 10).data ?? [];
      return data.filter((red, i) => i % 4 === 0 && red > 150 && (data[i + 1] ?? 255) < 100).length;
    },
    { x: heavy?.x ?? 0, y: heavy?.y ?? 0 },
  );
  expect(count).toBeGreaterThan(40);
  await captureTable(page, info, 2806);
});

test("DOCX uses document default tab spacing for column alignment #2613", async ({
  page,
}, info) => {
  const row = (label: string, suffix: string) =>
    `<w:p><w:r><w:t>${label}</w:t><w:tab/><w:t>Second ${suffix}</w:t><w:tab/><w:t>Third ${suffix}</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  await openDocxParts(page, row("Short", "A") + row("Longer text", "B"), {
    "word/settings.xml": '<w:settings><w:defaultTabStop w:val="1440"/></w:settings>',
  });
  const paint = await readTextPaint(page);
  const x = (label: string) => {
    const point = paint.find(({ text }) => text === label);
    expect(point, label).toBeDefined();
    return point?.x ?? 0;
  };
  const firstGap = x("Second A") - x("Short");
  const secondGap = x("Third A") - x("Second A");
  expect(firstGap).toBeGreaterThan(60);
  expect(Math.abs(firstGap - secondGap)).toBeLessThan(2);
  expect(Math.abs(x("Second A") - x("Second B"))).toBeLessThan(2);
  expect(Math.abs(x("Third A") - x("Third B"))).toBeLessThan(2);
  await captureTable(page, info, 2613);
});
