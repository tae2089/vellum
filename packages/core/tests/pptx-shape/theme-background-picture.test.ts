import { expect, it } from "vitest";
import { readThemeRelationships } from "../../src/adapters/pptx/pptx-shape/theme-background-rels.js";
import {
  parseSlideBackgroundRich,
  parseThemeColors,
  resolveSlideColorMap,
} from "../../src/adapters/pptx/pptx-theme.js";

const blip =
  '<a:blipFill><a:blip r:embed="rId1"/><a:tile sx="50000" sy="50000" algn="tl"/></a:blipFill>';
const themeXml = `<a:theme><a:themeElements><a:fmtScheme><a:bgFillStyleLst>${blip}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
const ref = '<p:bg><p:bgRef idx="1001"><a:srgbClr val="113388"/></p:bgRef></p:bg>';
const slideRels = new Map([["rId1", "ppt/media/slide.png"]]);

it("#3379 uses the chosen theme relationship despite a colliding slide relationship", async () => {
  const rels = await readThemeRelationships(
    "ppt/theme/theme2.xml",
    async (p) => {
      expect(p).toBe("ppt/theme/_rels/theme2.xml.rels");
      return '<Relationships><Relationship Id="rId1" Target="../media/theme.png"/><Relationship Id="outside" Target="../media/link.png" TargetMode="External"/></Relationships>';
    },
    themeXml,
  );
  expect(rels?.has("outside")).toBe(false);
  const theme = parseThemeColors(themeXml, undefined, rels);
  const override = resolveSlideColorMap(
    theme,
    '<p:clrMapOvr><a:overrideClrMapping accent1="accent2"/></p:clrMapOvr>',
    "",
  );
  expect(override).toBeTruthy();
  expect(parseSlideBackgroundRich(ref, override?.theme ?? theme, slideRels)).toMatchObject({
    imagePath: "ppt/media/theme.png",
    imageTile: { scaleX: 0.5, scaleY: 0.5 },
  });
});

it("#3379 a direct background still uses its own relationships, and a missing theme image keeps the reference color", () => {
  const theme = parseThemeColors(themeXml);
  expect(
    parseSlideBackgroundRich(`<p:bg><p:bgPr>${blip}</p:bgPr></p:bg>`, theme, slideRels)?.imagePath,
  ).toBe("ppt/media/slide.png");
  expect(parseSlideBackgroundRich(ref, theme, slideRels)).toEqual({ color: "#113388" });
  expect(
    parseSlideBackgroundRich(
      '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="334455"/></a:solidFill></p:bgPr></p:bg>',
      theme,
    ),
  ).toEqual({ color: "#334455" });
});
