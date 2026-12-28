import { expect, it } from "vitest";
import { collectPlaceholderBoxes, walkShapeTree } from "../../src/adapters/pptx/pptx-shapes.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

const solid = (color: string) => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;
const theme = parseThemeColors(
  '<a:theme><a:themeElements><a:fmtScheme><a:effectStyleLst><a:effectStyle><a:effectLst><a:outerShdw dist="127000"><a:srgbClr val="222222"/></a:outerShdw></a:effectLst></a:effectStyle></a:effectStyleLst></a:fmtScheme></a:themeElements></a:theme>',
);
const themeShadow = '<p:style><a:effectRef idx="1"/></p:style>';
const shape = (properties: string, style = "") =>
  `<p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${properties}</p:spPr>${style}<p:txBody><a:p><a:r><a:t>Text</a:t></a:r></a:p></p:txBody></p:sp>`;
const master = collectPlaceholderBoxes(
  shape(`${solid("FFFFFF")}<a:ln w="38100">${solid("EE0033")}</a:ln>`, themeShadow),
);
const layout = collectPlaceholderBoxes(shape('<a:ln><a:prstDash val="dash"/></a:ln>'));
const walk = (properties: string, style = "") =>
  walkShapeTree(shape(properties, style), {
    rels: new Map(),
    chartMap: new Map(),
    theme,
    slideNumber: 1,
    layoutBoxes: layout,
    masterBoxes: master,
  }).textBoxes[0];

it("#3380 merges width, dash and paint across all ancestors and retains the effect", () => {
  expect(walk('<a:ln w="63500"/>')).toMatchObject({
    strokeColor: "#ee0033",
    strokeWidth: 5,
    dashStyle: "dash",
    shadow: { color: "#222222", offsetX: 10 },
  });
  expect(walk(`<a:ln>${solid("2244AA")}</a:ln>`)).toMatchObject({
    strokeColor: "#2244aa",
    strokeWidth: 3,
    dashStyle: "dash",
  });
});

it("#3380 explicit noFill, solid dash or disabled effect stop the matching inheritance", () => {
  expect(
    walk("<a:ln><a:noFill/></a:ln>", '<p:style><a:effectRef idx="0"/></p:style>')?.strokeColor,
  ).toBeUndefined();
  expect(
    walk("<a:ln><a:noFill/></a:ln>", '<p:style><a:effectRef idx="0"/></p:style>')?.shadow,
  ).toBeUndefined();
  const solidLine = walk('<a:ln><a:prstDash val="solid"/></a:ln><a:effectLst/>');
  expect(solidLine?.strokeColor).toBe("#ee0033");
  expect(solidLine?.dashStyle).toBeUndefined();
  expect(solidLine?.shadow).toBeUndefined();
});
