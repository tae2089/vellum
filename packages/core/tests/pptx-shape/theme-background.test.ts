import { expect, it } from "vitest";
import { parseSlideBackgroundRich, parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2750 resolves indexed background entries and the referenced placeholder color", () => {
  const group =
    '<a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000CC"/></a:gs></a:gsLst>';
  const theme = parseThemeColors(
    `<a:theme><a:themeElements><a:fmtScheme><a:bgFillStyleLst><a:noFill/><a:gradFill>${group}<a:lin ang="5400000"/></a:gradFill><a:gradFill>${group}<a:lin ang="0"/></a:gradFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
  );
  const bg = (idx: number) =>
    parseSlideBackgroundRich(
      `<p:bg><p:bgRef idx="${idx}"><a:srgbClr val="C00000"/></p:bgRef></p:bg>`,
      theme,
    );
  expect(bg(1002)?.gradient).toEqual({
    angleDeg: 90,
    stops: [
      { pos: 0, color: "#c00000" },
      { pos: 1, color: "#0000cc" },
    ],
  });
  expect(bg(1003)?.gradient?.angleDeg).toBe(0);
});
