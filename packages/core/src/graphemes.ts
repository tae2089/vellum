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
