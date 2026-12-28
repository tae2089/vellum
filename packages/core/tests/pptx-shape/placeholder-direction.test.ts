import { expect, it } from "vitest";
import { walkShapeTree } from "../../src/adapters/pptx/pptx-shapes.js";
import { buildPptxTextStyleCascade } from "../../src/adapters/pptx/pptx-text-styles.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2764 inherits layout and master direction unless the slide explicitly overrides it", () => {
  const shape = (type: string, vert: string) =>
    `<p:sp><p:nvSpPr><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr ${vert}/><a:p><a:r><a:t>Text</a:t></a:r></a:p></p:txBody></p:sp>`;
  const theme = parseThemeColors("");
  const layout = shape("body", 'vert="vert"') + shape("title", "");
  const master = shape("title", 'vert="vert270"');
  const cascade = buildPptxTextStyleCascade("", master, layout, theme);
  const slide = walkShapeTree(
    shape("body", "") + shape("body", 'vert="horz"') + shape("title", ""),
    { rels: new Map(), chartMap: new Map(), theme, slideNumber: 1, styleCascade: cascade },
  );
  expect(slide.textBoxes.map((box) => box.vert)).toEqual(["vert", "horz", "vert270"]);
});
