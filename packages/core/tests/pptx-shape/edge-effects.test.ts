import { expect, it } from "vitest";
import { hasUnsupportedEffects } from "../../src/adapters/pptx/pptx-effects.js";
import { softenEdge } from "../../src/adapters/pptx/pptx-shape/edge-effect-mask.js";
import { collectPlaceholderBoxes, walkShapeTree } from "../../src/adapters/pptx/pptx-shapes.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

const theme = parseThemeColors(
  '<a:theme><a:themeElements><a:fmtScheme><a:effectStyleLst><a:effectStyle><a:effectLst><a:glow rad="127000"><a:schemeClr val="phClr"/></a:glow></a:effectLst></a:effectStyle></a:effectStyleLst></a:fmtScheme></a:themeElements></a:theme>',
);
const glow = '<a:glow rad="152400"><a:srgbClr val="FB2255"/></a:glow>';
const soft = '<a:softEdge rad="101600"/>';
const list = (body: string) => `<a:effectLst>${body}</a:effectLst>`;
const placeholder = '<p:nvPr><p:ph type="pic" idx="1"/></p:nvPr>';
const geometry = (effects: string) =>
  `<p:spPr><a:solidFill><a:srgbClr val="44AA77"/></a:solidFill>${effects}</p:spPr>`;
const shape = (effects: string, style = "") =>
  `<p:sp><p:nvSpPr>${placeholder}</p:nvSpPr>${geometry(effects)}${style}</p:sp>`;
const picture = (effects: string) =>
  `<p:pic><p:nvPicPr>${placeholder}</p:nvPicPr><p:blipFill><a:blip r:embed="picture"/></p:blipFill>${geometry(effects)}</p:pic>`;
const walk = (xml: string, layout = "", master = "") =>
  walkShapeTree(xml, {
    rels: new Map([["picture", "ppt/media/picture.png"]]),
    chartMap: new Map(),
    theme,
    slideNumber: 1,
    layoutBoxes: collectPlaceholderBoxes(layout),
    masterBoxes: collectPlaceholderBoxes(master),
  });

it("#3739 reads glow color and edge radii from shape or picture effects", () => {
  const expected = { glow: { color: "#fb2255", radius: 12 }, softEdge: 8 };
  expect(walk(shape(list(glow + soft))).textBoxes[0]).toMatchObject({ edgeEffects: expected });
  expect(walk(picture(list(glow + soft))).images[0]).toMatchObject({ edgeEffects: expected });
});

it("#3739 inherits the nearest effect list but respects explicit removal or replacement", () => {
  expect(walk(shape(""), shape(list(glow)), shape(list(soft))).textBoxes[0]).toMatchObject({
    edgeEffects: { glow: { radius: 12 } },
  });
  expect(walk(picture(""), shape(list(soft))).images[0]).toMatchObject({
    edgeEffects: { softEdge: 8 },
  });
  expect(walk(shape(""), "", shape(list(glow))).textBoxes[0]?.edgeEffects?.glow?.radius).toBe(12);
  expect(
    walk(shape("<a:effectLst/>"), shape(list(glow))).textBoxes[0]?.edgeEffects,
  ).toBeUndefined();
  expect(walk(picture(list(soft)), shape(list(glow))).images[0]?.edgeEffects).toEqual({
    softEdge: 8,
  });
  expect(
    walk(shape(""), shape(list(glow)), shape(list(soft))).textBoxes[0]?.edgeEffects?.softEdge,
  ).toBeUndefined();
});

it("#3739 resolves the theme placeholder color and ignores empty or malformed effects", () => {
  expect(
    walk(
      shape("", '<p:style><a:effectRef idx="1"><a:srgbClr val="DDBB44"/></a:effectRef></p:style>'),
    ).textBoxes[0]?.edgeEffects,
  ).toEqual({ glow: { color: "#ddbb44", radius: 10 } });
  expect(
    walk(shape("", '<p:style><a:effectRef idx="0"/></p:style>'), shape(list(glow))).textBoxes[0]
      ?.edgeEffects,
  ).toBeUndefined();
  expect(
    walk(shape(list('<a:softEdge rad="0"/><a:glow rad="NaN"><a:srgbClr val="FB2255"/></a:glow>')))
      .textBoxes[0]?.edgeEffects,
  ).toBeUndefined();
  expect(walk(shape("")).textBoxes[0]?.edgeEffects).toBeUndefined();
});

it("#3739 no longer warns for supported shape and picture effects", () => {
  expect(hasUnsupportedEffects(shape(list(glow)) + picture(list(soft)))).toBe(false);
  expect(hasUnsupportedEffects(shape(list(`${glow}<a:reflection/>`)))).toBe(true);
  expect(hasUnsupportedEffects(`<p:cxnSp>${geometry(list(soft))}</p:cxnSp>`)).toBe(true);
  expect(
    hasUnsupportedEffects(`<p:sp><p:spPr><a:prstGeom prst="line"/>${list(glow)}</p:spPr></p:sp>`),
  ).toBe(true);
  expect(
    hasUnsupportedEffects(`<p:sp><p:txBody><a:rPr>${list(soft)}</a:rPr></p:txBody></p:sp>`),
  ).toBe(true);
});

it("#3739 feathers toward the interior of a painted mask, including transparent holes", () => {
  const width = 19;
  const data = new Uint8ClampedArray(width * width * 4);
  const offset = (x: number, y: number) => (y * width + x) * 4;
  for (let y = 2; y < 17; y++) {
    for (let x = 2; x < 17; x++) data.set([68, 170, 119, 180], offset(x, y));
  }
  data[offset(14, 9) + 3] = 0;
  softenEdge({ width, height: width, colorSpace: "srgb", data }, 3);
  const alpha = (x: number, y: number) => data[offset(x, y) + 3] ?? 0;
  expect(alpha(1, 9)).toBe(0);
  expect(alpha(2, 9)).toBeGreaterThan(0);
  expect(alpha(3, 9)).toBeGreaterThan(alpha(2, 9));
  expect(alpha(14, 9)).toBe(0);
  expect(alpha(13, 9)).toBe(alpha(2, 9));
  expect([...data.slice(offset(9, 9), offset(9, 9) + 4)]).toEqual([68, 170, 119, 180]);
});
