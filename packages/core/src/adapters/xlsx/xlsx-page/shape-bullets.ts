import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { decodeOfficeImagesBatch } from "../../office-image-bitmap.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import { nextPptxAutoNum, resetDeeperPptxCounters } from "../../pptx/pptx-autonum.js";
import type { XlsxSheetShape } from "../xlsx-types.js";

export interface ShapePictureBullet {
  path?: string;
  scale: number;
}

const BULLET_MARKERS = ["a:buNone", "a:buChar", "a:buAutoNum", "a:buBlip"] as const;
const BULLET_SIZES = ["a:buSzTx", "a:buSzPct", "a:buSzPts"] as const;

function findListProperty(scopes: readonly string[], tags: readonly string[]) {
  for (const [index, scope] of scopes.entries()) {
    if (!scope) continue;
    const node = matchBalancedTags(scope, tags)[0];
    if (node)
      return { ...node, header: scope.slice(node.start, node.openEnd), direct: index === 0 };
  }
  return undefined;
}

function pictureBulletScale(scopes: readonly string[]) {
  const size = findListProperty(scopes, BULLET_SIZES);
  if (size?.tag !== "a:buSzPct") return 1;
  const pct = Number(getXmlAttr(size.header, "val")) / 100_000;
  return pct > 0 ? Math.min(4, pct) : 1;
}

function paragraphLevel(header = ""): number {
  return Math.max(0, Math.min(8, Number.parseInt(getXmlAttr(header, "lvl") ?? "", 10) || 0));
}

function shapePictureBullet(
  body: string,
  scopes: readonly string[],
  resolvePicture?: (id: string) => string | undefined,
): ShapePictureBullet {
  const blip = matchTagBlocks(body, "a:blip")[0];
  const embed = blip && getXmlAttr(blip.header, "r:embed");
  return { path: embed ? resolvePicture?.(embed) : undefined, scale: pictureBulletScale(scopes) };
}

export function shapeBulletReader(
  textBody: string,
  resolvePicture?: (id: string) => string | undefined,
) {
  const counters = new Map<string, number>();
  const types = new Map<string, string>();
  const list = textBody.includes("a:lstStyle")
    ? matchTagBlocks(textBody, "a:lstStyle")[0]?.body
    : undefined;
  const defaultStyle = list ? (matchTagBlocks(list, "a:defPPr")[0]?.body ?? "") : "";
  const levels = list
    ? Array.from({ length: 9 }, (_, i) => matchTagBlocks(list, `a:lvl${i + 1}pPr`)[0]?.body)
    : [];
  return (props?: { header: string; body: string }) => {
    const level = paragraphLevel(props?.header);
    const scopes = [props?.body ?? "", levels[level] ?? "", defaultStyle];
    const marker = findListProperty(scopes, BULLET_MARKERS);
    if (marker?.tag === "a:buAutoNum") {
      const type = getXmlAttr(marker.header, "type") ?? "arabicPeriod";
      const written = Number.parseInt(getXmlAttr(marker.header, "startAt") ?? "", 10);
      // An inherited start establishes a level's default; it doesn't undo an explicit restart above.
      const start = marker.direct || types.get(`lvl:${level}`) !== type ? written : NaN;
      return { text: nextPptxAutoNum(level, type, start, counters, types) };
    }
    resetDeeperPptxCounters(counters, types, level - 1);
    if (marker?.tag === "a:buChar")
      return { text: decodeXmlEntities(getXmlAttr(marker.header, "char") ?? "") };
    if (marker?.tag !== "a:buBlip") return {};
    return { picture: shapePictureBullet(marker.body, scopes, resolvePicture) };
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
