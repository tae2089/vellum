import { VellumError } from "../errors.js";
import { graphemeBoundaryTest, graphemes } from "../graphemes.js";
import { validateRegexPattern } from "../regex-limits.js";
import type { RegexSession } from "../regex-session.js";
import { importBundled, type TrustedTypesPolicyLike } from "../trusted-scripts.js";
import type {
  NormalizedRect,
  SearchMatch,
  SearchOptions,
  SearchResult,
  TextSpan,
} from "../types.js";
import { searchOffsets, searchRects } from "./office-search-widths.js";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildOfficeSearchRegex(query: string, options?: SearchOptions): RegExp | null {
  if (!query) return null;
  if (options?.regex) validateRegexPattern(query);
  const source = options?.regex ? query : escapeRegExp(query);
  const pattern = options?.wholeWord
    ? `(?<![\\p{L}\\p{M}\\p{N}_])(?:${source})(?![\\p{L}\\p{M}\\p{N}_])`
    : source;
  const flags = `${options?.caseSensitive ? "" : "i"}gum`;
  try {
    return new RegExp(pattern, flags);
  } catch (err) {
    if (options?.regex) {
      throw new VellumError("INVALID_REGEX", `Invalid regex "${query}": ${String(err)}`, {
        cause: err,
      });
    }
    if (!options?.wholeWord) {
      try {
        return new RegExp(pattern, options?.caseSensitive ? "gm" : "gim");
      } catch {
        return null;
      }
    }
    return null;
  }
}

function sameSearchCoordinate(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-8;
}

function touchingSearchRects(a: NormalizedRect, b: NormalizedRect): boolean {
  const same = sameSearchCoordinate;
  const across = same(a.top, b.top) && same(a.height, b.height);
  const down = same(a.left, b.left) && same(a.width, b.width);
  return (
    (across && (same(a.left + a.width, b.left) || same(b.left + b.width, a.left))) ||
    (down && (same(a.top + a.height, b.top) || same(b.top + b.height, a.top)))
  );
}

/** Quarter-turned full lines are contiguous; diagonal glyph regions must remain separate. */
function mergeTouchingSearchRects(areas: NormalizedRect[]): NormalizedRect[] {
  if (areas.length < 2) return areas;
  const merged: NormalizedRect[] = [];
  for (const next of areas) {
    const prev = merged.at(-1);
    if (!prev || !touchingSearchRects(prev, next)) {
      merged.push(next);
      continue;
    }
    const left = Math.min(prev.left, next.left);
    const top = Math.min(prev.top, next.top);
    merged[merged.length - 1] = {
      left,
      top,
      width: Math.max(prev.left + prev.width, next.left + next.width) - left,
      height: Math.max(prev.top + prev.height, next.top + next.height) - top,
    };
  }
  return merged;
}

function computeMatchSpanRects(
  span: TextSpan,
  matchStart: number,
  matchEnd: number,
): NormalizedRect[] {
  const localStart = Math.max(0, matchStart - span.charStart);
  const localEnd = Math.min(span.text.length, matchEnd - span.charStart);
  const wholeSpan = localStart === 0 && localEnd === span.text.length;
  const areas = searchRects(span, localStart, localEnd);
  if (areas.length > 0) return wholeSpan ? mergeTouchingSearchRects(areas) : areas;
  if (wholeSpan) return [span.rect];
  const [start, end] = searchOffsets(span, localStart, localEnd);
  return [
    {
      left: span.rect.left + span.rect.width * start,
      top: span.rect.top,
      width: Math.max(0.002, span.rect.width * (end - start)),
      height: span.rect.height,
    },
  ];
}

function advanceRegexPastMatchStart(fullText: string, regex: RegExp, matchStart: number): boolean {
  if (matchStart >= fullText.length) return false;
  const cp = fullText.codePointAt(matchStart);
  regex.lastIndex = matchStart + (cp !== undefined && cp > 0xffff ? 2 : 1);
  return true;
}

export function findPageTextMatches(
  pageIndex: number,
  fullText: string,
  spans: TextSpan[],
  regex: RegExp,
): SearchMatch[] {
  return matchMappedText(pageIndex, fullText, spans, regex);
}

type OriginalOffset = (offset: number, end: boolean) => number;

function matchMappedText(
  pageIndex: number,
  fullText: string,
  spans: TextSpan[],
  regex: RegExp,
  originalOffset?: OriginalOffset,
  wholeWord?: boolean,
): SearchMatch[] {
  const matches: SearchMatch[] = [];
  const isBoundary = wholeWord ? graphemeBoundaryTest(fullText) : undefined;
  regex.lastIndex = 0;
  let m = regex.exec(fullText);
  while (m !== null) {
    const end = m.index + m[0].length;
    if (end === m.index || (isBoundary && (!isBoundary(m.index) || !isBoundary(end)))) {
      if (!advanceRegexPastMatchStart(fullText, regex, m.index)) break;
    } else {
      const matchStart = originalOffset?.(m.index, false) ?? m.index;
      const matchEnd = originalOffset?.(end, true) ?? end;
      const rects = spans
        .filter((span) => span.charStart < matchEnd && span.charEnd > matchStart)
        .flatMap((span) => computeMatchSpanRects(span, matchStart, matchEnd));
      if (rects.length > 0) matches.push({ pageIndex, rects });
    }
    m = regex.exec(fullText);
  }
  return matches;
}

interface OfficeSearchPage {
  pageIndex?: number;
  fullText: string;
  spans: TextSpan[];
}

// Both Office layout spans and regex matches are in UTF-16 text order. Keep
// the first possible span across matches instead of rescanning the whole page.
async function collectRegexMatches(
  session: RegexSession,
  pageIndex: number,
  page: OfficeSearchPage,
  matches: SearchMatch[],
  checkCurrent: () => void,
  wholeWord?: boolean,
): Promise<void> {
  const ranges = await session.match(page.fullText, wholeWord);
  checkCurrent();
  const { spans } = page;
  let first = 0;
  let steps = 0;
  const checkBudget = () => {
    if (++steps % 256 === 0) session.check();
  };
  for (const { start, length } of ranges) {
    checkBudget();
    if (length === 0) continue;
    const end = start + length;
    while (first < spans.length && spans[first].charEnd <= start) {
      checkBudget();
      first++;
    }
    const rects: NormalizedRect[] = [];
    for (let i = first; i < spans.length && spans[i].charStart < end; i++) {
      checkBudget();
      const span = spans[i];
      if (span.charEnd > start) rects.push(...computeMatchSpanRects(span, start, end));
    }
    if (rects.length) matches.push({ pageIndex, rects });
  }
}

const foldOfficeSpaces = (text: string) => text.replaceAll("\u00a0", " ");

interface NormalizedCluster {
  start: number;
  end: number;
  originalStart: number;
  originalEnd: number;
}

function mapOriginalOffset(clusters: NormalizedCluster[], offset: number, end: boolean) {
  let lo = 0;
  let hi = clusters.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (clusters[mid].start <= offset) lo = mid + 1;
    else hi = mid;
  }
  const cluster = clusters[lo - 1];
  if (!cluster) return offset;
  if (offset >= cluster.end) return offset + cluster.originalEnd - cluster.end;
  // A match ending at this cluster's start doesn't cover it.
  return end && offset > cluster.start ? cluster.originalEnd : cluster.originalStart;
}

function normalizeSearchText(fullText: string, canonical: boolean) {
  const folded = foldOfficeSpaces(fullText);
  const text = canonical ? folded.normalize("NFC") : folded;
  if (text === folded) return { text };
  // Only changed graphemes need entries; offsets between them have a constant delta.
  const clusters: NormalizedCluster[] = [];
  let originalStart = 0;
  let start = 0;
  for (const grapheme of graphemes(folded)) {
    const normalized = grapheme.normalize("NFC");
    const end = start + normalized.length;
    const originalEnd = originalStart + grapheme.length;
    if (normalized !== grapheme) clusters.push({ start, end, originalStart, originalEnd });
    originalStart = originalEnd;
    start = end;
  }
  return {
    text,
    originalOffset: (offset: number, end: boolean) => mapOriginalOffset(clusters, offset, end),
  };
}

/** Compiles a synchronous page matcher. Regex offsets refer to raw text. */
export function compileOfficePageSearch(query: string, options?: SearchOptions) {
  const regexMode = Boolean(options?.regex);
  const canonical = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function";
  const folded = regexMode ? query : foldOfficeSpaces(query);
  const pattern = !regexMode && canonical ? folded.normalize("NFC") : folded;
  const regex = buildOfficeSearchRegex(pattern, options);
  if (!regex) return null;
  return {
    regex,
    matchPage(pageIndex: number, { fullText, spans }: OfficeSearchPage): SearchMatch[] {
      if (regexMode) return findPageTextMatches(pageIndex, fullText, spans, regex);
      const normalized = normalizeSearchText(fullText, canonical);
      return matchMappedText(
        pageIndex,
        normalized.text,
        spans,
        regex,
        normalized.originalOffset,
        options?.wholeWord,
      );
    },
  };
}

export async function searchOfficePages<T>(
  query: string,
  options: SearchOptions | undefined,
  getPages: () => readonly T[],
  getText: (page: T, index: number) => OfficeSearchPage,
  policy?: TrustedTypesPolicyLike,
): Promise<SearchResult> {
  const pageSearch = compileOfficePageSearch(query, options);
  const matches: SearchMatch[] = [];
  if (!pageSearch) return { query, matches };

  const pages = getPages();
  const checkCurrent = () => {
    if (getPages() !== pages) {
      throw new VellumError("SEARCH_FAILED", "Office document changed during search.");
    }
  };
  const search = async (session?: RegexSession) => {
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      if (!page) continue;
      checkCurrent();
      session?.check();
      const text = getText(page, i);
      const pageIndex = text.pageIndex ?? i;
      if (session) {
        await collectRegexMatches(
          session,
          pageIndex,
          text,
          matches,
          checkCurrent,
          options?.wholeWord,
        );
      } else {
        for (const match of pageSearch.matchPage(pageIndex, text)) {
          matches.push(match);
        }
      }
    }
    session?.check();
    return { query, matches };
  };
  if (!options?.regex) return search();
  const { withRegexSession } = await importBundled(
    policy,
    import.meta.url,
    "../regex-session.js",
    () => import("../regex-session.js"),
  );
  checkCurrent();
  const result = await withRegexSession(pageSearch.regex, search, policy);
  checkCurrent();
  return result;
}
