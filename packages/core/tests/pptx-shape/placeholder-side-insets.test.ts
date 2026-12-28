import { expect, it } from "vitest";
import { walkShapeTree } from "../../src/adapters/pptx/pptx-shapes.js";
import { buildPptxTextStyleCascade } from "../../src/adapters/pptx/pptx-text-styles.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#3456 slide placeholders inherit the text insets not specified on the slide", () => {
  const shape = (body: string) =>
    `<p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr ${body}/><a:p><a:r><a:t>Placeholder</a:t></a:r></a:p></p:txBody></p:sp>`;
  const theme = parseThemeColors("");
  const cascade = buildPptxTextStyleCascade(
    "",
    "",
    shape('lIns="127000" rIns="254000" tIns="381000" bIns="508000"'),
    theme,
  );
  const slide = walkShapeTree(shape('lIns="0"') + shape(""), {
    rels: new Map(),
    chartMap: new Map(),
    theme,
    slideNumber: 1,
    styleCascade: cascade,
  });
  expect(slide.textBoxes.map(({ insets }) => insets)).toEqual([
    { left: 0, right: 20, top: 30, bottom: 40 },
    { left: 10, right: 20, top: 30, bottom: 40 },
  ]);
});
