let segmenter: Intl.Segmenter | undefined;

function segmentGraphemes(text: string) {
  // Avoid segmenter overhead for printable ASCII. Older runtimes keep code points intact.
  if (/^[ -~]+$/.test(text) || typeof Intl === "undefined" || !Intl.Segmenter) return undefined;
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return segmenter.segment(text);
}

export function* graphemes(text: string): Iterable<string> {
  const segments = segmentGraphemes(text);
  if (!segments) {
    yield* text;
    return;
  }
  for (const { segment } of segments) yield segment;
}

/** Tests UTF-16 offsets without first collecting every grapheme on a page. */
export function graphemeBoundaryTest(text: string): ((offset: number) => boolean) | undefined {
  const segments = segmentGraphemes(text);
  return segments
    ? (offset) => offset === text.length || segments.containing(offset)?.index === offset
    : undefined;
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
