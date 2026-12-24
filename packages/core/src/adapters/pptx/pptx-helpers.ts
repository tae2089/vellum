import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import type { ZipEntryMeta } from "../office-zip.js";

const EMU_PER_PT = 12700;
const DEFAULT_SLIDE_W_PT = 720;
const DEFAULT_SLIDE_H_PT = 405;

export function emuToPt(raw: string | null, fallback = 0): number {
  if (!raw) return fallback;
  const val = Number.parseFloat(raw);
  return Number.isFinite(val) ? val / EMU_PER_PT : fallback;
}

export function normalizeZipPath(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const out: string[] = [];
  for (const part of `${base}/${target}`.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
}

export function findEntry(entries: ZipEntryMeta[], target: string): ZipEntryMeta | undefined {
  const lower = target.toLowerCase();
  return entries.find((e) => e.name.toLowerCase() === lower);
}

export function parseSlideSize(presXml: string): { width: number; height: number } {
  const sldSz = matchTagBlocks(presXml, "p:sldSz")[0];
  if (!sldSz) return { width: DEFAULT_SLIDE_W_PT, height: DEFAULT_SLIDE_H_PT };
  return {
    width: Math.max(200, emuToPt(getXmlAttr(sldSz.header, "cx"), DEFAULT_SLIDE_W_PT)),
    height: Math.max(150, emuToPt(getXmlAttr(sldSz.header, "cy"), DEFAULT_SLIDE_H_PT)),
  };
}

export function collectSlidePaths(
  presXml: string,
  presRels: Map<string, string>,
  entries: ZipEntryMeta[],
): string[] {
  const paths: string[] = [];
  for (const sldId of matchTagBlocks(presXml, "p:sldId")) {
    const rId = getXmlAttr(sldId.header, "r:id");
    const target = rId ? presRels.get(rId) : undefined;
    if (target) paths.push(target);
  }
  if (paths.length > 0) return paths;
  return entries
    .filter((entry) => /^ppt\/slides\/slide\d+\.xml$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}
