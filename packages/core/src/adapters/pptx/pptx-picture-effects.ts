import { getXmlAttr } from "../docx/docx-xml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { type PptxThemeColors, resolveDrawingColor } from "./pptx-theme.js";

type Color = [number, number, number];
export type PictureEffect =
  | { kind: "gray" }
  | { kind: "duo"; low: Color; high: Color }
  | { kind: "lum"; bright: number; contrast: number };

function percent(attrs: string, key: string) {
  const raw = getXmlAttr(attrs, key) ?? "0";
  const n = Number.parseFloat(raw) / (raw.endsWith("%") ? 100 : 100000);
  return Number.isFinite(n) ? Math.min(1, Math.max(-1, n)) : 0;
}
function channels(css: string | null): Color | undefined {
  if (!css || !/^#[0-9a-f]{6}$/i.test(css)) return;
  return [
    Number.parseInt(css.slice(1, 3), 16),
    Number.parseInt(css.slice(3, 5), 16),
    Number.parseInt(css.slice(5), 16),
  ];
}
export function pictureEffects(xml: string | undefined, theme: PptxThemeColors) {
  if (!xml) return {};
  const corrections: PictureEffect[] = [];
  for (const node of matchBalancedTags(xml, ["a:grayscl", "a:duotone", "a:lum"])) {
    if (node.tag === "a:grayscl") corrections.push({ kind: "gray" });
    else if (node.tag === "a:lum")
      corrections.push({
        kind: "lum",
        bright: percent(node.attrs, "bright"),
        contrast: percent(node.attrs, "contrast"),
      });
    else {
      const [low, high] = matchBalancedTags(node.body, [
        "a:srgbClr",
        "a:schemeClr",
        "a:prstClr",
        "a:sysClr",
        "a:hslClr",
        "a:scrgbClr",
      ]).map((c) => channels(resolveDrawingColor(c.full, theme)));
      if (low && high) corrections.push({ kind: "duo", low, high });
    }
  }
  return corrections.length ? { corrections } : {};
}

export function adjustPixels(data: Uint8ClampedArray, effect: PictureEffect) {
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
