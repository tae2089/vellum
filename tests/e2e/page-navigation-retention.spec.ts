import path from "node:path";
import { expect, type JSHandle, type Locator, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";

const fixtures = `/@fs/${path.resolve("tests/e2e").replaceAll(path.sep, "/")}`;
const fixtureUrl = `${fixtures}/page-navigation-fixture.ts`;
const workerUrl = `${fixtures}/page-navigation-worker.ts`;
const omitted =
  "Some links were omitted from the extracted copy because their destination pages were not selected.";

type Operation = "merge" | "extract";

async function writeCopy(viewer: Locator, operation: Operation) {
  return viewer.evaluateHandle(
    async (el, { operation, fixtureUrl }) => {
      const host = el as VellumViewerElement;
      if (operation === "extract") return host.extractPages([0, 2]);
      const { navigationPdf }: typeof import("./page-navigation-fixture.js") = await import(
        fixtureUrl
      );
      await host.mergeDocument(navigationPdf("append"));
      return host.saveDocument();
    },
    { operation, fixtureUrl },
  );
}

async function checkInfo(copy: JSHandle<Uint8Array>, operation: Operation) {
  const expected =
    operation === "merge"
      ? { title: "Project brief", author: "Vellum Studio" }
      : { title: "Review packet", author: "Editorial Team" };
  const matches = await copy.evaluate(
    async (pdf, { workerUrl, expected }) => {
      const worker = new Worker(workerUrl, { type: "module" });
      try {
        return await new Promise<{ title: boolean; author: boolean } | null>((resolve) => {
          worker.onmessage = ({ data }) => resolve(data);
          worker.onerror = () => resolve(null);
          worker.postMessage({
            wasm: new URL("/vellum-assets/wasm", location.href).href,
            pdf,
            ...expected,
          });
        });
      } finally {
        worker.terminate();
      }
    },
    { workerUrl, expected },
  );
  expect(matches).toEqual({ title: true, author: true });
}

async function checkTargets(viewer: Locator, kind: "append" | Operation) {
  const headings = ["Review map", "Working notes", "Final decision"];
  if (kind === "merge") headings.unshift("Project cover");
  if (kind === "extract") headings.splice(1, 1);
  const report = await viewer.evaluate(
    async (el, { headings, omitted }) => {
      const engine = (el as VellumViewerElement).getEngine();
      const doc = engine.getState().document;
      if (!doc || doc.pageCount !== headings.length) throw new Error("Unexpected page count");
      const titles = [];
      const links = [];
      for (let index = 0; index < doc.pageCount; index++) {
        const { fullText } = await engine.getPageText(index);
        titles.push(fullText.includes(headings[index]));
        // PDFium returns the target and the clickable rectangle. Checking both catches
        // an excluded link silently redirected to a different page at the same index.
        const items = await engine.getPageLinks(index);
        items.sort((a, b) => a.rect.left - b.rect.left);
        for (const link of items) {
          links.push({
            page: link.pageIndex,
            x: Math.round(link.rect.left * doc.pages[index].width),
            to: link.destPageIndex,
            guide: link.uri === "https://example.com/guide",
          });
        }
      }
      return {
        titles,
        links,
        bookmarks: doc.outline.map((item) => ({
          web: item.uri === "https://example.com/review",
          title: item.title === "Web review",
          page: item.pageIndex,
        })),
        omitted: doc.warnings?.includes(omitted) ?? false,
      };
    },
    { headings, omitted },
  );
  const map = headings.indexOf("Review map");
  const notes = headings.indexOf("Working notes");
  const decision = headings.indexOf("Final decision");
  expect(report.titles).toEqual(headings.map(() => true));
  expect(report.bookmarks).toEqual([{ web: true, title: true, page: null }]);
  expect(report.links).toEqual([
    { page: map, x: 40, to: decision, guide: false },
    ...(notes >= 0 ? [{ page: map, x: 204, to: notes, guide: false }] : []),
    { page: map, x: 368, to: null, guide: true },
    { page: decision, x: 40, to: map, guide: false },
  ]);
  expect(report.omitted).toBe(false);
  return { map, decision };
}

async function followRoundTrip(viewer: Locator, map: number, decision: number) {
  const layer = (index: number) => viewer.locator(`.page-slot[data-page="${index}"] .link-layer`);
  await viewer.evaluate((el, n) => (el as VellumViewerElement).goToPage(n), map + 1);
  await expect(layer(map).locator('a[href="https://example.com/guide"]')).toBeVisible();
  await layer(map).locator(`button[data-dest-page="${decision}"]`).click();
  await expect(viewer.locator(".page-input")).toHaveValue(String(decision + 1));
  await layer(decision).locator(`button[data-dest-page="${map}"]`).click();
  await expect(viewer.locator(".page-input")).toHaveValue(String(map + 1));
}

async function checkWarning(viewer: Locator) {
  const present = await viewer.evaluate((el, warning) => {
    const doc = (el as VellumViewerElement).getEngine().getState().document;
    return doc?.warnings?.includes(warning);
  }, omitted);
  expect(present).toBe(true);
  await viewer.getByTestId("document-warnings-toggle").click();
  await expect(viewer.getByTestId("document-warnings-list")).toContainText(omitted);
}

async function checkBookmark(viewer: Locator) {
  await viewer.locator("#sidebar-tab-outline").click();
  const link = viewer.locator("#sidebar-panel a.outline-btn");
  await expect(link).toHaveText("Web review");
  await expect(link).toHaveAttribute("href", "https://example.com/review");
  await expect(link).toHaveAttribute("rel", /noopener/);
  const result = await viewer.evaluate((el) => {
    const host = el as VellumViewerElement;
    const bookmark = host.shadowRoot?.querySelector("#sidebar-panel a.outline-btn");
    if (!bookmark) throw new Error("Missing web bookmark");
    const events: string[] = [];
    const cancel = (event: Event) => {
      event.preventDefault();
      events.push((event as CustomEvent).detail.uri);
    };
    host.addEventListener("vellum-external-link", cancel);
    try {
      const activate = (button: number) => {
        const type = button === 1 ? "auxclick" : "click";
        const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button });
        return !bookmark.dispatchEvent(ev);
      };
      const click = activate(0);
      const middle = activate(1);
      host.allowedLinkDomains = ["other.example"];
      const blocked = activate(0);
      return { click, middle, blocked, events };
    } finally {
      host.removeEventListener("vellum-external-link", cancel);
    }
  });
  expect(result).toEqual({
    click: true,
    middle: true,
    blocked: true,
    events: ["https://example.com/review", "https://example.com/review"],
  });
  await expect(link).toHaveCount(0);
  await expect(viewer.locator("#sidebar-panel")).toContainText("Web review");
}

for (const operation of ["merge", "extract"] as const) {
  test(`${operation} preserves PDF navigation and document metadata after reopen (#1425)`, async ({
    page,
  }) => {
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await expect(viewer).toBeVisible();
    await viewer.evaluate(
      async (el, { operation, fixtureUrl }) => {
        const { navigationPdf }: typeof import("./page-navigation-fixture.js") = await import(
          fixtureUrl
        );
        const host = el as VellumViewerElement;
        host.locale = "en";
        await host.loadDocument(navigationPdf(operation === "merge" ? "base" : "append"));
      },
      { operation, fixtureUrl },
    );
    if (operation === "extract") await checkTargets(viewer, "append");

    const copy = await writeCopy(viewer, operation);
    try {
      if (operation === "extract") await checkWarning(viewer);
      else await expect(viewer.getByTestId("document-warnings-banner")).toHaveCount(0);
      await checkInfo(copy, operation);
      const opened = await viewer.evaluate(async (el, pdf) => {
        const host = el as VellumViewerElement;
        const engine = host.getEngine();
        const generation = engine.getDocumentGeneration();
        await host.loadDocument(pdf);
        return (
          !host.loadFailure &&
          engine.getState().loaded &&
          engine.getDocumentGeneration() !== generation
        );
      }, copy);
      expect(opened).toBe(true);
    } finally {
      await copy.dispose();
    }
    const { map, decision } = await checkTargets(viewer, operation);
    await expect(viewer.getByTestId("document-warnings-banner")).toHaveCount(0);
    await followRoundTrip(viewer, map, decision);
    await checkBookmark(viewer);
  });
}

test("refreshes an extraction warning after dismissal and clears it for a complete selection (#1425)", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate(async (el, url) => {
    const { navigationPdf } = await import(url);
    const host = el as VellumViewerElement;
    host.locale = "en";
    await host.loadDocument(navigationPdf("append"));
  }, fixtureUrl);
  async function extract(indices: number[]) {
    return viewer.evaluate(async (el, indices) => {
      const host = el as VellumViewerElement;
      await host.extractPages(indices);
      return host.getEngine().getState().document?.warnings ?? [];
    }, indices);
  }
  const banner = viewer.getByTestId("document-warnings-banner");
  expect(await extract([0, 2])).toEqual([omitted]);
  await viewer.getByTestId("document-warnings-dismiss").click();
  await expect(banner).toHaveCount(0);
  expect(await extract([0])).toEqual([omitted]);
  await expect(banner).toBeVisible();
  expect(await extract([0, 1, 2])).toEqual([]);
  await expect(banner).toHaveCount(0);
});
