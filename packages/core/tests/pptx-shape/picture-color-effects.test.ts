import { expect, it } from "vitest";
import { adjustPixels, pictureEffects } from "../../src/adapters/pptx/pptx-picture-effects.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2665 replaces only matching colors and retains the image alpha mask for clrRepl", () => {
  const xml =
    '<a:clrChange><a:clrFrom><a:srgbClr val="FF0000"/></a:clrFrom><a:clrTo><a:srgbClr val="FF0000"><a:alpha val="0"/></a:srgbClr></a:clrTo></a:clrChange><a:clrRepl><a:srgbClr val="00AA00"/></a:clrRepl>';
  const effects = pictureEffects(xml, parseThemeColors("")).corrections ?? [];
  expect(effects).toHaveLength(2);
  const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 128]);
  const first = effects[0];
  const second = effects[1];
  if (!first || !second) throw new Error("Missing effects");
  adjustPixels(data, first);
  expect(Array.from(data)).toEqual([255, 0, 0, 0, 0, 0, 255, 128]);
  adjustPixels(data, second);
  expect(Array.from(data)).toEqual([0, 170, 0, 0, 0, 170, 0, 128]);

  const ignored = pictureEffects(
    xml.replace("<a:clrChange>", '<a:clrChange useA="false">'),
    parseThemeColors(""),
  ).corrections?.[0];
  if (!ignored) throw new Error("Missing useA=false effect");
  const red = new Uint8ClampedArray([255, 0, 0, 128]);
  adjustPixels(red, ignored);
  expect(red[3]).toBe(128);
});
