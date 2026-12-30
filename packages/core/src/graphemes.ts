let segmenter: Intl.Segmenter | undefined;

const PRINTABLE_ASCII_RE = /^[ -~]*$/;
const COMBINING_MARK_RE = /^\p{M}$/u;

function isRegionalIndicator(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return cp >= 0x1f1e6 && cp <= 0x1f1ff;
}

function isClusterExtender(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (
    COMBINING_MARK_RE.test(ch) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef) ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff)
  );
}

/** Legacy grapheme fallback shared with the presence avatar initials (#1358). */
export function* fallbackGraphemes(text: string): Generator<string, void> {
  const codePoints = text[Symbol.iterator]();
  const take = () => codePoints.next().value ?? "";
  let next = take();
  while (next) {
    let cluster = next;
    next = take();
    if (isRegionalIndicator(cluster) && isRegionalIndicator(next)) {
      cluster += next;
      next = take();
    }
    while (next) {
      if (isClusterExtender(next)) {
        cluster += next;
      } else if (next === "\u200d") {
        const joined = take();
        if (!joined) break;
        cluster += next + joined;
      } else {
        break;
      }
      next = take();
    }
    yield cluster;
  }
}

function segmentGraphemes(text: string) {
  if (typeof Intl === "undefined" || typeof Intl.Segmenter !== "function") return undefined;
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return segmenter.segment(text);
}

export function* graphemes(text: string): Generator<string, void> {
  if (PRINTABLE_ASCII_RE.test(text)) {
    yield* text;
    return;
  }
  const segments = segmentGraphemes(text);
  if (segments) {
    for (const { segment } of segments) yield segment;
  } else {
    yield* fallbackGraphemes(text);
  }
}

/** Tests UTF-16 offsets without first collecting every grapheme on a page. */
export function graphemeBoundaryTest(text: string): ((offset: number) => boolean) | undefined {
  const segments = PRINTABLE_ASCII_RE.test(text) ? undefined : segmentGraphemes(text);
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
