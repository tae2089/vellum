import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { decodeOfficeImagesBatch } from "../../office-image-bitmap.js";
import { nextPptxAutoNum, resetDeeperPptxCounters } from "../../pptx/pptx-autonum.js";
import type { XlsxSheetShape } from "../xlsx-types.js";

export interface ShapePictureBullet {
  path?: string;
  scale: number;
}

export function shapeBulletReader(resolvePicture?: (id: string) => string | undefined) {
  const counters = new Map<string, number>();
  const types = new Map<string, string>();
  return (props?: { header: string; body: string }) => {
    const body = props?.body ?? "";
    const level = Math.max(0, Math.min(8, Number(getXmlAttr(props?.header ?? "", "lvl")) || 0));
    const auto = matchTagBlocks(body, "a:buAutoNum")[0];
    if (auto) {
      const type = getXmlAttr(auto.header, "type") ?? "arabicPeriod";
      const start = Number.parseInt(getXmlAttr(auto.header, "startAt") ?? "", 10);
      return { number: nextPptxAutoNum(level, type, start, counters, types) };
    }
    resetDeeperPptxCounters(counters, types, level - 1);
    const picture = matchTagBlocks(body, "a:buBlip")[0];
    if (!picture) return {};
    const blip = matchTagBlocks(picture.body, "a:blip")[0];
    const embed = blip && getXmlAttr(blip.header, "r:embed");
    const size = matchTagBlocks(body, "a:buSzPct")[0];
    const pct = Number(size && getXmlAttr(size.header, "val")) / 100_000;
    return {
      picture: {
        path: embed ? resolvePicture?.(embed) : undefined,
        scale: pct > 0 ? Math.min(4, pct) : 1,
      },
    };
  };
}

export async function prepareShapeBulletBitmaps(
  shapes: readonly XlsxSheetShape[] | undefined,
  visible: (shape: XlsxSheetShape) => boolean,
  media: ReadonlyMap<string, Uint8Array> | undefined,
  cache: Map<string, ImageBitmap | null>,
  onWarning?: (warning: string) => void,
): Promise<ReadonlyMap<string, ImageBitmap | null> | undefined> {
  if (!media?.size) return undefined;
  const paths = new Set<string>();
  for (const shape of shapes ?? []) {
    for (const para of shape.textBox?.paragraphs ?? []) {
      const path = para.pictureBullet?.path;
      if (path && visible(shape)) paths.add(path);
    }
  }
  if (!paths.size) return undefined;
  const names = new Map([...media.keys()].map((name) => [name.toLowerCase(), name]));
  const result = await decodeOfficeImagesBatch(
    [...paths],
    (path) => media.get(names.get(path.toLowerCase()) ?? path),
    cache,
  );
  for (const warning of result.warnings) onWarning?.(warning);
  return result.bitmaps;
}
