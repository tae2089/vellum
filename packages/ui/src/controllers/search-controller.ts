import {
  type SearchMatch,
  type SearchResult,
  type VellumEngine,
  VellumError,
} from "@vellum-sdk/core";

export type SearchErrorCode =
  | "INVALID_REGEX"
  | "REGEX_LIMIT_EXCEEDED"
  | "SEARCH_FAILED"
  | "PDF_WORKER_ABORTED"
  | "HWP_REOPEN_REQUIRED"
  | "HWP_REQUEST_TIMEOUT";

export interface IndexedSearchMatch extends SearchMatch {
  globalIndex: number;
}

export class SearchController {
  query = "";
  matches: SearchMatch[] = [];
  activeIndex = -1;
  searching = false;
  hasSearched = false;
  errorCode: SearchErrorCode | null = null;
  wholeWord = false;
  regex = false;
  private searchEpoch = 0;
  private matchesByPage = new Map<number, IndexedSearchMatch[]>();

  get total(): number {
    return this.matches.length;
  }

  get activeMatch(): SearchMatch | null {
    return this.activeIndex >= 0 ? (this.matches[this.activeIndex] ?? null) : null;
  }

  private resetResults(): void {
    this.searchEpoch += 1;
    this.matches = [];
    this.matchesByPage.clear();
    this.activeIndex = -1;
    this.searching = false;
    this.hasSearched = false;
    this.errorCode = null;
  }

  setQuery(query: string): void {
    if (query !== this.query) this.resetResults();
    this.query = query;
  }

  setSearching(query: string): void {
    this.resetResults();
    this.query = query;
    this.searching = true;
  }

  setResult(result: SearchResult, startAt: "first" | "last" = "first"): SearchMatch | null {
    this.errorCode = null;
    this.query = result.query;
    this.matches = result.matches;
    this.rebuildPageIndex();
    this.activeIndex = this.total === 0 ? -1 : startAt === "last" ? this.total - 1 : 0;
    this.searching = false;
    this.hasSearched = result.query.trim().length > 0;
    return this.activeMatch;
  }

  private rebuildPageIndex(): void {
    const byPage = new Map<number, IndexedSearchMatch[]>();
    for (let i = 0; i < this.matches.length; i++) {
      const match = this.matches[i];
      let list = byPage.get(match.pageIndex);
      if (!list) {
        list = [];
        byPage.set(match.pageIndex, list);
      }
      list.push({ ...match, globalIndex: i });
    }
    this.matchesByPage = byPage;
  }

  nextMatch(): SearchMatch | null {
    if (this.matches.length === 0) {
      return null;
    }
    this.activeIndex = (this.activeIndex + 1) % this.matches.length;
    return this.activeMatch;
  }

  prevMatch(): SearchMatch | null {
    if (this.matches.length === 0) {
      return null;
    }
    this.activeIndex = (this.activeIndex - 1 + this.matches.length) % this.matches.length;
    return this.activeMatch;
  }

  getMatchesForPage(pageIndex: number): IndexedSearchMatch[] {
    return this.matchesByPage.get(pageIndex) ?? [];
  }

  toggleWholeWord(): boolean {
    this.wholeWord = !this.wholeWord;
    this.resetResults();
    return this.wholeWord;
  }

  toggleRegex(): boolean {
    this.regex = !this.regex;
    this.resetResults();
    return this.regex;
  }

  async execute(
    engine: VellumEngine,
    onUpdate: () => void,
    onMatch: (match: SearchMatch | null) => void,
    startAt: "first" | "last" = "first",
    onError?: (code: SearchErrorCode, error?: unknown) => void,
  ): Promise<void> {
    const query = this.query.trim();
    if (!query) {
      this.clear();
      return onUpdate();
    }
    this.setSearching(query);
    const epoch = this.searchEpoch;
    const doc = engine.getState?.().document;
    onUpdate();
    let result: SearchResult;
    try {
      const options =
        this.wholeWord || this.regex ? { wholeWord: this.wholeWord, regex: this.regex } : undefined;
      result = await engine.search(query, options);
    } catch (err) {
      if (epoch !== this.searchEpoch) return;
      this.resetResults();
      if (engine.getState?.().loading || engine.getState?.().document !== doc) return onUpdate();
      const code =
        err instanceof VellumError &&
        (err.code === "INVALID_REGEX" ||
          err.code === "REGEX_LIMIT_EXCEEDED" ||
          err.code === "PDF_WORKER_ABORTED" ||
          err.code === "HWP_REOPEN_REQUIRED" ||
          err.code === "HWP_REQUEST_TIMEOUT")
          ? err.code
          : "SEARCH_FAILED";
      this.errorCode = code;
      onUpdate();
      if (
        code === "PDF_WORKER_ABORTED" ||
        code === "HWP_REQUEST_TIMEOUT" ||
        code === "HWP_REOPEN_REQUIRED"
      )
        onError?.(code, err);
      else onError?.(code);
      return;
    }
    if (epoch !== this.searchEpoch) return;
    const active = this.setResult(result, startAt);
    onUpdate();
    onMatch(active);
  }

  clear(): void {
    this.resetResults();
    this.query = "";
  }
}
