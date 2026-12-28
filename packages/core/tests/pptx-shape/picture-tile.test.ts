import { expect, it } from "vitest";
import { parseShapeFillStroke } from "../../src/adapters/pptx/pptx-style-refs.js";
import { parseSlideBackgroundRich, parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2454 keeps tile scale, position, alignment, and flip for shapes and slide background", () => {
  const xml =
    '<a:blipFill><a:blip r:embed="r1"/><a:tile sx="30%" sy="50000" tx="12700" ty="-25400" algn="br" flip="xy"/></a:blipFill>';
  const theme = parseThemeColors("");
  const rels = new Map([["r1", "ppt/media/texture.png"]]);
  const tile = { scaleX: 0.3, scaleY: 0.5, offsetX: 1, offsetY: -2, alignment: "br", flip: "xy" };
  expect(parseShapeFillStroke(`<p:spPr>${xml}</p:spPr>`, theme, rels).fillImageTile).toEqual(tile);
  expect(
    parseSlideBackgroundRich(`<p:bg><p:bgPr>${xml}</p:bgPr></p:bg>`, theme, rels)?.imageTile,
  ).toEqual(tile);
});
