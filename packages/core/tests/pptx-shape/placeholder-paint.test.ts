import { expect, it } from "vitest";
import { collectPlaceholderBoxes, walkShapeTree } from "../../src/adapters/pptx/pptx-shapes.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2763 cascades placeholder fill, outline and geometry independently", () => {
  const shape = (pr: string) =>
    `<p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${pr}</p:spPr><p:txBody><a:p><a:r><a:t>Text</a:t></a:r></a:p></p:txBody></p:sp>`;
  const master = shape(
    '<a:prstGeom prst="ellipse"/><a:solidFill><a:srgbClr val="00AA00"/></a:solidFill><a:ln w="38100"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln>',
  );
  const layout = shape('<a:solidFill><a:srgbClr val="FFAABB"/></a:solidFill>');
  const slide = walkShapeTree(shape("") + shape("<a:noFill/><a:ln><a:noFill/></a:ln>"), {
    rels: new Map(),
    chartMap: new Map(),
    theme: parseThemeColors(""),
    slideNumber: 1,
    layoutBoxes: collectPlaceholderBoxes(layout),
    masterBoxes: collectPlaceholderBoxes(master),
  });
  expect(slide.textBoxes[0]).toMatchObject({
    fillColor: "#ffaabb",
    strokeColor: "#ff0000",
    strokeWidth: 3,
    shapeType: "ellipse",
  });
  expect(slide.textBoxes[1]?.fillColor).toBeUndefined();
  expect(slide.textBoxes[1]?.strokeColor).toBeUndefined();
  expect(slide.textBoxes[1]?.shapeType).toBe("ellipse");
});
