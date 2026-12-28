import { expect, it } from "vitest";
import { parseShapeFillStroke } from "../../src/adapters/pptx/pptx-style-refs.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2749 resolves fill, line, dash, and shadow refs and keeps direct noFill", () => {
  const theme = parseThemeColors(`<a:theme><a:themeElements><a:fmtScheme>
  <a:fillStyleLst><a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000CC"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill></a:fillStyleLst>
  <a:lnStyleLst><a:ln w="50800"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="dash"/></a:ln></a:lnStyleLst>
  <a:effectStyleLst><a:effectStyle><a:effectLst><a:outerShdw dist="152400" dir="0" blurRad="0"><a:schemeClr val="phClr"/></a:outerShdw></a:effectLst></a:effectStyle></a:effectStyleLst>
</a:fmtScheme></a:themeElements></a:theme>`);
  const refs = `<p:style><a:fillRef idx="1"><a:srgbClr val="C00000"/></a:fillRef><a:lnRef idx="1"><a:srgbClr val="102030"/></a:lnRef><a:effectRef idx="1"><a:srgbClr val="505050"/></a:effectRef></p:style>`;
  expect(parseShapeFillStroke(`<p:spPr/>${refs}`, theme)).toMatchObject({
    fillGradient: {
      stops: [
        { pos: 0, color: "#c00000" },
        { pos: 1, color: "#0000cc" },
      ],
    },
    strokeColor: "#102030",
    strokeWidth: 4,
    dashStyle: "dash",
    shadow: { color: "#505050", offsetX: 12, offsetY: 0, blur: 0 },
  });
  const direct = parseShapeFillStroke(
    `<p:spPr><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>${refs}`,
    theme,
  );
  expect(direct.fillGradient).toBeUndefined();
  expect(direct.strokeColor).toBeUndefined();
});
