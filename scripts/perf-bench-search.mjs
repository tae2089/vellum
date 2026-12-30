export function checkBenchmarkSearch(expectedPageIndex, matchedPageIndices) {
  return {
    valid:
      expectedPageIndex !== null &&
      matchedPageIndices.length === 1 &&
      matchedPageIndices[0] === expectedPageIndex,
    expectedPageIndex,
    matchedPageIndices,
  };
}

/** Use untimed layout text to locate a unique fixture marker after pagination. */
export async function locateBenchmarkSearchPage(adapter, pageCount, marker) {
  let found = null;
  for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
    const { fullText } = await adapter.getPageText(pageIndex);
    const start = fullText.indexOf(marker);
    if (start < 0) continue;
    if (found !== null || fullText.includes(marker, start + marker.length)) return null;
    found = pageIndex;
  }
  return found;
}
