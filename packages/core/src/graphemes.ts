let segmenter: Intl.Segmenter | undefined;

export function* graphemes(token: string): Iterable<string> {
  // Avoid segmenter overhead for ASCII words. Older runtimes still keep code points intact.
  if (/^[ -~]+$/.test(token) || typeof Intl === "undefined" || !Intl.Segmenter) {
    yield* token;
    return;
  }
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const { segment } of segmenter.segment(token)) yield segment;
}

/** Fits a string to a UTF-16 code unit budget using the available grapheme segmentation. */
export function truncateToGraphemeBoundary(text: string, maxCodeUnits: number): string {
  if (text.length <= maxCodeUnits) return text;
  if (!(maxCodeUnits > 0)) return "";
  let end = 0;
  for (const segment of graphemes(text)) {
    if (end + segment.length > maxCodeUnits) break;
    end += segment.length;
  }
  return text.slice(0, end);
}
