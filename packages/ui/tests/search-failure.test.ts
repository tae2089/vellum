import { getMessages, type SearchResult, type VellumEngine, VellumError } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { renderSearchBar, searchBarState } from "../src/components/search-bar.js";
import { SearchController } from "../src/controllers/search-controller.js";

function setupSearch() {
  const controller = new SearchController();
  controller.toggleRegex();
  controller.setQuery("page");
  const search = vi.fn<VellumEngine["search"]>();
  const engine: Pick<VellumEngine, "search"> = { search };
  const onUpdate = vi.fn();
  const onMatch = vi.fn();
  const onError = vi.fn();
  const execute = (startAt: "first" | "last" = "first") =>
    controller.execute(engine as VellumEngine, onUpdate, onMatch, startAt, onError);
  return { controller, search, execute, onUpdate, onMatch, onError };
}

function pendingSearch() {
  let reject!: (error: Error) => void;
  const promise = new Promise<SearchResult>((_, fail) => {
    reject = fail;
  });
  return { promise, reject };
}

describe("Search failures (#1263)", () => {
  it.each([
    { cause: new VellumError("INVALID_REGEX", "Invalid pattern"), code: "INVALID_REGEX" },
    { cause: new VellumError("REGEX_LIMIT_EXCEEDED", "Limit"), code: "REGEX_LIMIT_EXCEEDED" },
    { cause: new VellumError("UNKNOWN", "Invalid pattern"), code: "SEARCH_FAILED" },
    { cause: new SyntaxError("Invalid regular expression"), code: "SEARCH_FAILED" },
    { cause: { code: "INVALID_REGEX" }, code: "SEARCH_FAILED" },
    { cause: { code: "REGEX_LIMIT_EXCEEDED" }, code: "SEARCH_FAILED" },
  ])("reports $code for $cause and removes previous highlights", async ({ cause, code }) => {
    const { controller, search, execute, onMatch, onError } = setupSearch();
    controller.setResult({
      query: controller.query,
      matches: [
        { pageIndex: 0, rects: [] },
        { pageIndex: 2, rects: [] },
      ],
    });
    expect(controller.getMatchesForPage(2)).toHaveLength(1);
    search.mockRejectedValueOnce(cause);
    await execute();

    expect(controller.errorCode).toBe(code);
    expect(controller.query).toBe("page");
    expect(controller.hasSearched).toBe(false);
    expect(controller.searching).toBe(false);
    expect(controller.matches).toEqual([]);
    expect(controller.getMatchesForPage(0)).toEqual([]);
    expect(controller.getMatchesForPage(2)).toEqual([]);
    expect(controller.activeIndex).toBe(-1);
    expect(controller.activeMatch).toBeNull();
    expect(onMatch).not.toHaveBeenCalled();
    expect(onError.mock.calls).toEqual([[code]]);
  });

  it.each(["ko", "en"] as const)(
    "shows the %s limit notice, blocks redaction and retries on Enter (#1484)",
    async (locale) => {
      const { controller, search, execute, onError, onMatch } = setupSearch();
      const messages = getMessages(locale).ui;
      const error = new VellumError("REGEX_LIMIT_EXCEEDED", "internal diagnostic");
      search.mockRejectedValueOnce(error);
      await execute();
      const onSubmitSearch = vi.fn(() => execute());
      const onNext = vi.fn();
      const render = () =>
        renderSearchBar({
          ...searchBarState(controller, locale),
          messages,
          onSubmitSearch,
          onNext,
          onPrev: vi.fn(),
          onToggleRegex: vi.fn(),
          onToggleWholeWord: vi.fn(),
          onQueryChange: vi.fn(),
          onRedactMatches: vi.fn(),
          onClose: vi.fn(),
        });
      const disabled = (bar: ReturnType<typeof render>) =>
        bar.values.filter((_, i) => bar.strings[i].endsWith("?disabled="));
      const bar = render();
      expect(bar.values).toContain(messages.regexLimitExceeded);
      expect(bar.values).not.toContain(messages.noResults);
      expect(bar.values).not.toContain(error.message);
      expect(disabled(bar)).toEqual([true, true, true]);
      expect(onError.mock.calls).toEqual([["REGEX_LIMIT_EXCEEDED"]]);

      const match = { pageIndex: 1, rects: [] };
      search.mockResolvedValueOnce({ query: controller.query, matches: [match] });
      const keydown = bar.values[bar.strings.findIndex((text) => text.endsWith("@keydown="))] as (
        event: KeyboardEvent,
      ) => void;
      keydown({ key: "Enter", preventDefault: vi.fn() } as unknown as KeyboardEvent);
      expect(onNext).not.toHaveBeenCalled();
      expect(onSubmitSearch).toHaveBeenCalledTimes(1);
      expect(controller.errorCode).toBeNull();
      await onSubmitSearch.mock.results[0].value;
      expect(search).toHaveBeenCalledTimes(2);
      expect(onMatch).toHaveBeenCalledWith(match);
      const retried = render();
      expect(retried.values).toContain("1 / 1");
      expect(retried.values).not.toContain(messages.regexLimitExceeded);
      expect(disabled(retried)).toEqual([false, false, false]);
    },
  );

  it("clears the error at retry start and distinguishes a completed zero-match search", async () => {
    const { controller, search, execute, onError } = setupSearch();
    search.mockRejectedValueOnce(new Error("Unavailable"));
    await execute();
    expect(controller.errorCode).toBe("SEARCH_FAILED");
    search.mockResolvedValueOnce({ query: controller.query, matches: [] });
    const retry = execute();
    expect(controller.searching).toBe(true);
    expect(controller.errorCode).toBeNull();
    await retry;

    expect(controller.searching).toBe(false);
    expect(controller.hasSearched).toBe(true);
    expect(controller.total).toBe(0);
    expect(controller.errorCode).toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("ignores a late failure after a newer search for the same query succeeds", async () => {
    const { controller, search, execute, onUpdate, onMatch, onError } = setupSearch();
    const earlier = pendingSearch();
    const matches = [
      { pageIndex: 0, rects: [] },
      { pageIndex: 3, rects: [] },
    ];
    search.mockReturnValueOnce(earlier.promise).mockResolvedValueOnce({ query: "page", matches });
    const first = execute();
    await execute("last");
    onUpdate.mockClear();
    earlier.reject(new VellumError("INVALID_REGEX", "Late failure"));
    await first;

    expect(controller.errorCode).toBeNull();
    expect(controller.hasSearched).toBe(true);
    expect(controller.matches).toEqual(matches);
    expect(controller.activeIndex).toBe(1);
    expect(controller.getMatchesForPage(3)).toEqual([{ ...matches[1], globalIndex: 1 }]);
    expect(onMatch.mock.calls).toEqual([[matches[1]]]);
    expect(onError).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it.each(["toggleWholeWord", "toggleRegex", "setQuery", "clear"] as const)(
    "%s clears a visible error and invalidates pending failures",
    async (change) => {
      const { controller, search, execute, onUpdate, onError } = setupSearch();
      const invalidate = () => {
        if (change === "setQuery") controller.setQuery(`${controller.query}2`);
        else controller[change]();
      };
      search.mockRejectedValueOnce(new Error("Unavailable"));
      await execute();
      expect(controller.errorCode).toBe("SEARCH_FAILED");
      invalidate();
      expect(controller.errorCode).toBeNull();

      controller.setQuery("page");
      const pending = pendingSearch();
      search.mockReturnValueOnce(pending.promise);
      const run = execute();
      invalidate();
      onUpdate.mockClear();
      pending.reject(new Error("Late failure"));
      await run;

      expect(controller.errorCode).toBeNull();
      expect(controller.hasSearched).toBe(false);
      expect(controller.searching).toBe(false);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onUpdate).not.toHaveBeenCalled();
    },
  );
});
