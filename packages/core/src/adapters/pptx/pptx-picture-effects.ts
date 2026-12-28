import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { parseDrawingPercent } from "./pptx-shape/drawing-percent.js";
import { type PptxThemeColors, resolveDrawingColor } from "./pptx-theme.js";

type Color = [number, number, number];
interface PaintColor {
  rgb: Color;
  alpha?: number;
}
type ReplaceEffect =
  | { kind: "change"; from: PaintColor; to: PaintColor; useAlpha: boolean }
  | { kind: "replace"; to: PaintColor };
export type PictureEffect =
  | ReplaceEffect
  | { kind: "gray" }
  | { kind: "duo"; low: Color; high: Color }
  | { kind: "lum"; bright: number; contrast: number };

function percent(attrs: string, key: string) {
  const n = parseDrawingPercent(getXmlAttr(attrs, key)) ?? 0;
  return Math.min(1, Math.max(-1, n));
}
function channels(css: string | null): Color | undefined {
  if (!css || !/^#[0-9a-f]{6}$/i.test(css)) return;
  return [
    Number.parseInt(css.slice(1, 3), 16),
    Number.parseInt(css.slice(3, 5), 16),
    Number.parseInt(css.slice(5), 16),
  ];
}
function paintColor(xml: string, theme: PptxThemeColors): PaintColor | undefined {
  const css = resolveDrawingColor(xml, theme);
  const rgb = channels(css);
  if (rgb) return { rgb };
  const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(css ?? "");
  if (!rgba) return undefined;
  return {
    rgb: [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])],
    alpha: Math.round(Number(rgba[4]) * 255),
  };
}

function colorChange(
  attrs: string,
  xml: string,
  theme: PptxThemeColors,
): ReplaceEffect | undefined {
  const child = (tag: string) => paintColor(matchTagBlocks(xml, tag)[0]?.body ?? "", theme);
  const from = child("a:clrFrom");
  const to = child("a:clrTo");
  if (!from || !to) return undefined;
  const alpha = getXmlAttr(attrs, "useA");
  return { kind: "change", from, to, useAlpha: alpha !== "0" && alpha !== "false" };
}

const effectTags = ["a:grayscl", "a:duotone", "a:lum", "a:clrChange", "a:clrRepl"];

function readEffect(
  node: { tag: string; body: string; attrs: string },
  theme: PptxThemeColors,
): PictureEffect | undefined {
  switch (node.tag) {
    case "a:grayscl":
      return { kind: "gray" };
    case "a:lum":
      return {
        kind: "lum",
        bright: percent(node.attrs, "bright"),
        contrast: percent(node.attrs, "contrast"),
      };
    case "a:clrChange":
      return colorChange(node.attrs, node.body, theme);
    case "a:clrRepl": {
      const to = paintColor(node.body, theme);
      return to ? { kind: "replace", to } : undefined;
    }
    case "a:duotone": {
      const [low, high] = matchBalancedTags(node.body, [
        "a:srgbClr",
        "a:schemeClr",
        "a:prstClr",
        "a:sysClr",
        "a:hslClr",
        "a:scrgbClr",
      ]).map((c) => channels(resolveDrawingColor(c.full, theme)));
      return low && high ? { kind: "duo", low, high } : undefined;
    }
  }
}

export function pictureEffects(xml: string | undefined, theme: PptxThemeColors) {
  if (!xml) return {};
  const corrections = matchBalancedTags(xml, effectTags)
    .map((node) => readEffect(node, theme))
    .filter((effect) => effect !== undefined);
  return corrections.length ? { corrections } : {};
}

function matchPixel(
  data: Uint8ClampedArray,
  i: number,
  effect: Extract<ReplaceEffect, { kind: "change" }>,
): boolean {
  const { rgb, alpha } = effect.from;
  return (
    data[i] === rgb[0] &&
    data[i + 1] === rgb[1] &&
    data[i + 2] === rgb[2] &&
    (!effect.useAlpha || alpha === undefined || data[i + 3] === alpha)
  );
}

function replacePixels(data: Uint8ClampedArray, effect: ReplaceEffect): void {
  const { rgb, alpha } = effect.to;
  const changesAlpha = effect.kind === "replace" || effect.useAlpha;
  const replacesAlpha = effect.kind === "change" && effect.from.alpha !== undefined;
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (effect.kind === "change" && !matchPixel(data, i, effect)) continue;
    data[i] = rgb[0];
    data[i + 1] = rgb[1];
    data[i + 2] = rgb[2];
    if (changesAlpha && alpha !== undefined) {
      data[i + 3] = replacesAlpha ? alpha : ((data[i + 3] ?? 0) * alpha) / 255;
    }
  }
}

export function adjustPixels(data: Uint8ClampedArray, effect: PictureEffect) {
  if (effect.kind === "change" || effect.kind === "replace") {
    replacePixels(data, effect);
    return;
  }
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.22 * data[i] + 0.72 * data[i + 1] + 0.06 * data[i + 2];
    for (let channel = 0; channel < 3; channel++) {
      const j = i + channel;
      if (effect.kind === "gray") data[j] = lum;
      else if (effect.kind === "duo")
        data[j] = effect.low[channel] + ((effect.high[channel] - effect.low[channel]) * lum) / 255;
      else data[j] = (data[j] - 127.5) * (1 + effect.contrast) + 127.5 + effect.bright * 255;
    }
  }
}

export function correctedPicture(bmp: ImageBitmap, effects?: PictureEffect[]) {
  if (!effects?.length) return bmp;
  // Work on a bounded copy; the decoded bitmap may be shared by other pictures.
  const scale = Math.min(
    1,
    4096 / Math.max(bmp.width, bmp.height),
    Math.sqrt(4194304 / (bmp.width * bmp.height)),
  );
  const w = Math.max(1, Math.round(bmp.width * scale)),
    h = Math.max(1, Math.round(bmp.height * scale));
  const c =
    typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(w, h)
      : document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d") as CanvasRenderingContext2D | null;
  if (!ctx) return bmp;
  ctx.drawImage(bmp, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h);
  for (const effect of effects) adjustPixels(pixels.data, effect);
  ctx.putImageData(pixels, 0, 0);
  return c;
}
