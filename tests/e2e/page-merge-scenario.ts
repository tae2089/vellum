import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { markerPdf, sourceA, sourceB } from "./page-marker-fixture.js";
import { checkPageOrder, type PageObservation } from "./page-order-check.js";

export type MergeScenario = "aThenB" | "bThenA" | "swapped" | "replaced";

function mountViewer() {
  const viewer = document.createElement("vellum-viewer") as VellumViewerElement;
  viewer.setAttribute("assets-path", "/vellum-assets");
  viewer.style.cssText = "display:block;height:750px;width:960px";
  document.body.appendChild(viewer);
  return viewer;
}

async function saveMerged(scenario: MergeScenario) {
  const viewer = mountViewer();
  try {
    await viewer.updateComplete;
    const first = scenario === "bThenA" ? sourceB : sourceA;
    // Controls change the second input while retaining the original expectation.
    const second = {
      aThenB: sourceB,
      bThenA: sourceA,
      swapped: [sourceB[1], sourceB[0]],
      replaced: [sourceB[0], sourceB[0]],
    }[scenario];
    await viewer.loadDocument(markerPdf(first));
    if (viewer.getEngine().getState().document?.pageCount !== first.length) {
      throw new Error("Initial document unavailable");
    }
    await viewer.mergeDocument(markerPdf(second));
    return await viewer.saveDocument();
  } finally {
    viewer.remove();
  }
}

async function readSavedPages(bytes: Uint8Array): Promise<PageObservation[]> {
  const reader = mountViewer();
  try {
    await reader.updateComplete;
    await reader.loadDocument(bytes);
    const engine = reader.getEngine();
    const info = engine.getState().document;
    if (!info || info.pageCount !== info.pages.length) throw new Error("Cannot reopen merge");
    const pages: PageObservation[] = [];
    for (let index = 0; index < info.pageCount; index++) {
      const { width, height, rotation } = info.pages[index];
      const sideways = rotation === 90 || rotation === 270;
      const { fullText } = await engine.getPageText(index);
      pages.push({
        marker: fullText.trim(),
        width: sideways ? height : width,
        height: sideways ? width : height,
        rotation,
      });
    }
    return pages;
  } finally {
    reader.remove();
  }
}

/** Keep input markers, dimensions, bytes and parser diagnostics in the browser. */
export async function checkMergedPages(scenario: MergeScenario) {
  await customElements.whenDefined("vellum-viewer");
  const expected = scenario === "bThenA" ? [...sourceB, ...sourceA] : [...sourceA, ...sourceB];
  try {
    const actual = await readSavedPages(await saveMerged(scenario));
    return checkPageOrder(expected, actual);
  } catch {
    throw new Error(`Merge scenario ${scenario} failed to save, reopen or read the pages`);
  }
}
