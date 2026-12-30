let segmenter: Intl.Segmenter | undefined;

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

export function* graphemes(token: string): Generator<string, void> {
  if (/^[ -~]*$/.test(token)) {
    yield* token;
    return;
  }
  if (typeof Intl === "undefined" || typeof Intl.Segmenter !== "function") {
    yield* fallbackGraphemes(token);
    return;
  }
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const { segment } of segmenter.segment(token)) yield segment;
}
