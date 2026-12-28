import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import type { DocxParagraph } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const base = {
  x: 0,
  y: 0,
  width: 120,
  height: 0,
  horizontal: "margin" as const,
  vertical: "text" as const,
  horizontalSpace: 6,
  verticalSpace: 4,
  wrap: true,
};
function box(frame: Partial<NonNullable<DocxParagraph["frame"]>>) {
  const doc = parsedDocx(["framed words", "body"]);
  (doc.blocks[0] as DocxParagraph).frame = { ...base, ...frame };
  return layoutDocxDocument(doc).pages[0]?.paraBoxes?.[0];
}

describe("#2927 frame alignment and automatic width", () => {
  it("places xAlign and yAlign against their anchors", () => {
    expect(box({ xAlign: "right" })?.x).toBe(595 - 54 - 120);
    const corner = box({
      horizontal: "page",
      vertical: "page",
      xAlign: "center",
      yAlign: "bottom",
    });
    expect(corner?.x).toBe((595 - 120) / 2);
    expect((corner?.y ?? 0) + (corner?.height ?? 0)).toBe(842);
    expect(box({ vertical: "margin", yAlign: "center" })?.y).toBeGreaterThan(380);
  });

  it("sizes a frame without a width from its text", () => {
    const auto = box({ width: 0, horizontal: "page", x: 350 });
    expect(auto?.x).toBe(350);
    expect(auto?.width).toBeGreaterThan(30);
    expect(auto?.width).toBeLessThan(120);
  });
});
