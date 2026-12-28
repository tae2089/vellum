import { expect, test, vi } from "vitest";
import { createEmptyDocxPage } from "../../src/adapters/docx/docx-layout-extras.js";
import {
  drawParagraphBoxes,
  pushParagraphBox,
} from "../../src/adapters/docx/docx-paragraph-borders.js";
import type { DocxParagraph } from "../../src/adapters/docx/docx-types.js";

const paragraph: DocxParagraph = {
  kind: "paragraph",
  align: "left",
  runs: [],
  indentLeft: 72,
  indentRight: 12,
  spaceBefore: 0,
  spaceAfter: 0,
  shading: "#dce8f5",
};

test.each([
  [-36, 76, 252],
  [36, 112, 216],
])("#2955 fits first-line indent %i without moving the right edge", (firstLineIndent, x, width) => {
  const page = createEmptyDocxPage(1, 400, 600);
  pushParagraphBox(page, { ...paragraph, firstLineIndent }, 40, 300, 50, 80);
  expect(page.paraBoxes?.[0]).toMatchObject({ x, width });
});

test("#2956 shading of joined paragraph boxes covers spacing up to the shared midpoint", () => {
  const fillRect = vi.fn();
  const ctx = { fillRect } as unknown as CanvasRenderingContext2D;
  const a = { x: 10, y: 20, width: 100, height: 30, shading: "#ddeeff" };
  const b = { ...a, y: 70, joinsPrevious: true };
  const c = { ...a, y: 120 };
  drawParagraphBoxes(ctx, [a, b, c]);
  expect(fillRect.mock.calls).toEqual([
    [10, 20, 100, 80],
    [10, 120, 100, 30],
  ]);
  fillRect.mockClear();
  drawParagraphBoxes(ctx, [a, { ...b, shading: "#ddffee" }, c]);
  expect(fillRect.mock.calls).toEqual([
    [10, 20, 100, 40],
    [10, 60, 100, 40],
    [10, 120, 100, 30],
  ]);
});

test("#2855 puts paragraph borders outside their specified text gaps", () => {
  const page = createEmptyDocxPage(1, 400, 600);
  const ink = { sizePt: 1, color: "#c00000" };
  pushParagraphBox(
    page,
    {
      ...paragraph,
      borders: {
        left: { ...ink, spacePt: 12 },
        right: { ...ink, spacePt: 7 },
        top: { ...ink, spacePt: 10 },
        bottom: { ...ink, spacePt: 6 },
      },
    },
    40,
    300,
    50,
    80,
  );
  expect(page.paraBoxes?.[0]).toMatchObject({ x: 100, y: 39, width: 235, height: 48 });
});
