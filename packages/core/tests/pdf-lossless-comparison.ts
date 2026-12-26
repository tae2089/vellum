import { diffRgbaBuffers, summarizeVisualDiff } from "../src/document-diff.js";

interface Raster {
  width: number;
  height: number;
  rotation: number;
  rgba: Uint8Array;
}

interface Source {
  pageCount: number;
  render(index: number): Promise<Raster>;
}

interface PageResult {
  page: number;
  status: "missing" | "unrenderable" | "geometry" | "match" | "different";
  changedPixels: number | null;
  totalPixels: number | null;
}

function complete({ width, height, rotation, rgba }: Raster) {
  return (
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    [0, 90, 180, 270].includes(rotation) &&
    rgba.byteLength === width * height * 4
  );
}

async function compareAt(left: Source, right: Source, index: number): Promise<PageResult> {
  const page = index + 1;
  const skipped = { page, changedPixels: null, totalPixels: null };
  if (page > left.pageCount || page > right.pageCount) return { ...skipped, status: "missing" };
  let a: Raster;
  let b: Raster;
  try {
    a = await left.render(index);
    b = await right.render(index);
    if (!complete(a) || !complete(b)) return { ...skipped, status: "unrenderable" };
  } catch {
    // Do not export error details, which may contain document content.
    return { ...skipped, status: "unrenderable" };
  }
  if (a.width !== b.width || a.height !== b.height || a.rotation !== b.rotation) {
    return { ...skipped, status: "geometry" };
  }
  // The same PDFium build renders fixed vector geometry at 72 dpi twice.
  // A lossless rewrite should change no channel, even by one intensity level.
  const { changedPixels, totalPixels } = summarizeVisualDiff(
    diffRgbaBuffers(a.rgba, b.rgba, a.width, a.height, { threshold: 0 }),
  );
  return { page, status: changedPixels === 0 ? "match" : "different", changedPixels, totalPixels };
}

/** Keep the two page buffers and heatmap local to a single comparison. */
export async function compareLosslessPages(left: Source, right: Source): Promise<PageResult[]> {
  const results: PageResult[] = [];
  for (let index = 0; index < Math.max(left.pageCount, right.pageCount); index++) {
    results.push(await compareAt(left, right, index));
  }
  return results;
}
