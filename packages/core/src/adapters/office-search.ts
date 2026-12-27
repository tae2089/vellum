import { VellumError } from "../errors.js";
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
    ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`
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

function computeMatchSpanRects(
  span: TextSpan,
  matchStart: number,
  matchEnd: number,
): NormalizedRect[] {
  const localStart = Math.max(0, matchStart - span.charStart);
  const localEnd = Math.min(span.text.length, matchEnd - span.charStart);
  if (localStart === 0 && localEnd === span.text.length) {
    return [span.rect];
  }
  const areas = searchRects(span, localStart, localEnd);
  if (areas.length > 0) return areas;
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

function advanceRegexPastEmptyMatch(fullText: string, regex: RegExp, matchStart: number): boolean {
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
  const matches: SearchMatch[] = [];
  regex.lastIndex = 0;
  let m = regex.exec(fullText);
  while (m !== null) {
    const matchStart = m.index;
    const matchEnd = matchStart + m[0].length;
    if (m[0].length === 0) {
      if (!advanceRegexPastEmptyMatch(fullText, regex, matchStart)) break;
    } else {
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
): Promise<void> {
  const ranges = await session.match(page.fullText);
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

export async function searchOfficePages<T>(
  query: string,
  options: SearchOptions | undefined,
  getPages: () => readonly T[],
  getText: (page: T, index: number) => OfficeSearchPage,
  policy?: TrustedTypesPolicyLike,
): Promise<SearchResult> {
  // NBSP and ordinary space look alike. Fold only literal searches, and keep UTF-16 offsets.
  const regex = buildOfficeSearchRegex(options?.regex ? query : foldOfficeSpaces(query), options);
  const matches: SearchMatch[] = [];
  if (!regex) return { query, matches };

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
        await collectRegexMatches(session, pageIndex, text, matches, checkCurrent);
      } else {
        for (const match of findPageTextMatches(
          pageIndex,
          foldOfficeSpaces(text.fullText),
          text.spans,
          regex,
        )) {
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
  const result = await withRegexSession(regex, search, policy);
  checkCurrent();
  return result;
}
