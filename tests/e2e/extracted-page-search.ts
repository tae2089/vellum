import type { Locator } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import type { MarkerPage } from "./page-marker-fixture.js";

type SearchVerdict = {
  sourcePage: number;
  foundPages: number[];
  status: "match" | "mismatch";
};

export async function checkPageSearch(
  viewer: Locator,
  all: readonly MarkerPage[],
  selected: readonly number[],
): Promise<SearchVerdict[]> {
  const markers = all.map(({ marker }) => marker);
  if (
    !selected.length ||
    markers.some((marker) => !marker.trim()) ||
    new Set(markers).size !== markers.length
  ) {
    throw new Error("Invalid source page markers or empty selection");
  }
  const expected = markers.map((): number[] => []);
  for (const [index, source] of selected.entries()) {
    if (!Number.isInteger(source) || !expected[source]) {
      throw new Error("Invalid source page selection");
    }
    expected[source].push(index + 1);
  }

  const results = await viewer
    .evaluate(
      async (element, { markers, count }) => {
        // Keep search terms, result text and any adapter diagnostics in the browser.
        try {
          const host = element as VellumViewerElement;
          const engine = host.getEngine();
          const epoch = host.getLoadEpoch();
          const doc = engine.getState().document;
          function ready() {
            const state = engine.getState();
            return (
              host.isConnected &&
              host.getLoadEpoch() === epoch &&
              !host.loadFailure &&
              !host.passwordModalOpen &&
              state.loaded &&
              !state.loading &&
              !state.error &&
              !state.errorCode &&
              state.document === doc &&
              doc?.pageCount === count &&
              doc.pages.length === count
            );
          }
          if (!ready()) return null;
          const pages: number[][] = [];
          for (const marker of markers) {
            const result = await engine.search(marker);
            if (!ready() || result.query !== marker) return null;
            const hits = result.matches.map(({ pageIndex }) => pageIndex);
            if (hits.some((i) => !Number.isInteger(i) || i < 0 || i >= count)) return null;
            // Retain repeated hits so a duplicate cannot pass as a single match.
            pages.push(hits.map((i) => i + 1));
          }
          return pages;
        } catch {
          return null;
        }
      },
      { markers, count: selected.length },
    )
    .catch(() => null);

  if (!results || results.length !== markers.length) {
    throw new Error("Could not verify the loaded document and all page searches");
  }
  return results.map((foundPages, index) => {
    const wanted = expected[index];
    const matches =
      foundPages.length === wanted.length && foundPages.every((page, i) => page === wanted[i]);
    return { sourcePage: index + 1, foundPages, status: matches ? "match" : "mismatch" };
  });
}
