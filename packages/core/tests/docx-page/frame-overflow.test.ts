import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import type { DocxParagraph } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const base = {
  x: 50,
  y: 0,
  width: 150,
  height: 0,
  horizontal: "page" as const,
  vertical: "page" as const,
  horizontalSpace: 6,
  verticalSpace: 4,
  wrap: true,
};
function page(frame: object) {
  const doc = parsedDocx([...Array.from({ length: 6 }, (_, i) => `f${i}`), "body"]);
  for (let i = 0; i < 6; i++)
    (doc.blocks[i] as DocxParagraph).frame = { ...base, ...frame } as DocxParagraph["frame"];
  const laid = layoutDocxDocument(doc).pages[0];
  if (!laid) throw new Error("no page");
  return laid;
}

describe("#2927 frames of several paragraphs stay on the page", () => {
  it("aligns the whole frame to the bottom or middle", () => {
    for (const [yAlign, check] of [
      ["bottom", (_top: number, end: number) => expect(end).toBeCloseTo(842, 0)],
      ["center", (top: number, end: number) => expect((top + end) / 2).toBeCloseTo(421, 0)],
    ] as const) {
      const laid = page({ yAlign });
      const [box] = laid.paraBoxes ?? [];
      check(box?.y ?? 0, (box?.y ?? 0) + (box?.height ?? 0));
      const framed = laid.lines.filter((line) => line.runs[0]?.text.startsWith("f"));
      for (const line of framed) {
        expect(line.y).toBeGreaterThanOrEqual(box?.y ?? 0);
        const span = laid.spans.find((s) => s.text === line.runs[0]?.text);
        expect((span?.rect.top ?? 0) * laid.height).toBeCloseTo(line.y, 0);
      }
    }
  });

  it("moves a frame that would run off the page up", () => {
    const laid = page({ y: 800 });
    for (const line of laid.lines) expect(line.y + line.height).toBeLessThanOrEqual(842);
  });
});
