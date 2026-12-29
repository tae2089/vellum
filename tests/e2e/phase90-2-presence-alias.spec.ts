import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Annotation } from "../../packages/core/src/types.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { openComments } from "../more-menu";
import { replaceDocument } from "./replace-document";

function makeDoc1Annotations(): Annotation[] {
  return [
    {
      id: "alias-a1",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.08, height: 0.06 },
      color: { r: 245, g: 158, b: 11, a: 255 },
      author: "SYNTH_ALPHA",
      createdAt: "2026-12-27T00:00:00.000Z",
      status: "accepted",
      kind: { type: "note", contents: "First synthetic review note" },
    },
    {
      id: "alias-r1",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.08, height: 0.06 },
      color: { r: 245, g: 158, b: 11, a: 255 },
      author: "SYNTH_BETA",
      createdAt: "2026-12-27T00:01:00.000Z",
      inReplyTo: "alias-a1",
      status: null,
      kind: { type: "note", contents: "Synthetic reply from second author" },
    },
    {
      id: "alias-a2",
      pageIndex: 0,
      rect: { x: 0.3, y: 0.25, width: 0.16, height: 0.08 },
      color: { r: 37, g: 99, b: 235, a: 255 },
      author: "SYNTH_BETA",
      createdAt: "2026-12-27T00:02:00.000Z",
      status: "completed",
      kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
    },
    {
      id: "alias-a3",
      pageIndex: 0,
      rect: { x: 0.52, y: 0.4, width: 0.08, height: 0.06 },
      color: { r: 100, g: 116, b: 139, a: 255 },
      author: null,
      createdAt: "2026-12-27T00:03:00.000Z",
      status: "none",
      kind: { type: "note", contents: "Note without author metadata" },
    },
  ];
}

async function seedAnnotations(viewer: ReturnType<Page["locator"]>, annots: Annotation[]) {
  await viewer.evaluate(async (el, items) => {
    const host = el as VellumViewerElement;
    const engine = host.getEngine();
    for (const item of items) await engine.addAnnotation(item);
    await host.syncAnnotations();
    await host.updateComplete;
  }, annots);
}

test("#1358 renders full first grapheme clusters in vellum-presence-bar avatars", async ({
  page,
}) => {
  const uiModule = `/@fs/${path.resolve("packages/ui/dist/index.js").replaceAll(path.sep, "/")}`;
  await page.goto("/");
  await page.evaluate(async (url) => {
    await import(url);
    const bar = document.createElement("vellum-presence-bar");
    bar.id = "presence-test";
    document.body.appendChild(bar);
    await customElements.whenDefined("vellum-presence-bar");
    const target = bar as HTMLElement & {
      users: Array<{
        userId: string;
        name: string;
        pageIndex: number;
        color: string;
        lastSeenMs: number;
      }>;
      updateComplete: Promise<boolean>;
    };
    target.users = [
      { userId: "u1", name: "😀 Kim", pageIndex: 0, color: "#2563eb", lastSeenMs: 1 },
      { userId: "u2", name: "🇰🇷 Lee", pageIndex: 1, color: "#059669", lastSeenMs: 2 },
      { userId: "u3", name: "e\u0301 Alice", pageIndex: 2, color: "#d97706", lastSeenMs: 3 },
      { userId: "u4", name: "김철수", pageIndex: 0, color: "#7c3aed", lastSeenMs: 4 },
      { userId: "u5", name: "alice", pageIndex: 0, color: "#dc2626", lastSeenMs: 5 },
      { userId: "u6", name: "   ", pageIndex: 0, color: "#64748b", lastSeenMs: 6 },
    ];
    await target.updateComplete;
  }, uiModule);

  const avatars = await page.locator("#presence-test .avatar").allTextContents();
  expect(avatars).toEqual(["😀", "🇰🇷", "E\u0301", "김", "A", "?"]);
});

test("#1627 toggles author alias mode in vellum-viewer, preserves aliases across filters, clears query, keeps source immutable, and resets on doc swap", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "synth-alias-1.pdf",
    buffer: buildTextPdf(1),
    mimeType: "application/pdf",
  });
  await expect(viewer.locator(".text-layer").first()).toContainText("token-1");

  await seedAnnotations(viewer, makeDoc1Annotations());
  await openComments(viewer);

  const panel = viewer.locator('[data-panel="comments"]');
  const toggle = panel.locator('[data-action="toggle-mask-authors"]');
  const authorFilter = panel.locator('[data-filter="author"]');
  const typeFilter = panel.locator('[data-filter="type"]');

  await expect(panel.locator(".review-item")).toHaveCount(3);
  await expect(panel).toContainText("SYNTH_ALPHA");

  // Type an author search query, then toggle alias mode ON.
  await authorFilter.fill("SYNTH_ALPHA");
  await expect(panel.locator(".review-item")).toHaveCount(1);

  await toggle.check();
  await expect(authorFilter).toHaveValue("");
  await expect(panel.locator(".review-item")).toHaveCount(3);
  await expect(panel).not.toContainText("SYNTH_ALPHA");
  await expect(panel).not.toContainText("SYNTH_BETA");
  await expect(panel.locator('[data-review-id="alias-a1"] .review-author')).toHaveText(
    "Reviewer 1",
  );
  await expect(panel.locator('[data-reply-id="alias-r1"] .review-reply-meta')).toContainText(
    "Reviewer 2",
  );
  await expect(panel.locator('[data-review-id="alias-a2"] .review-author')).toHaveText(
    "Reviewer 2",
  );
  await expect(panel.locator('[data-review-id="alias-a3"] .review-author')).toHaveText("Anonymous");
  await expect(panel.locator("[data-alias-hint]")).toBeVisible();

  // Filter by type="rectangle" — SYNTH_BETA must remain Reviewer 2, not renumber to Reviewer 1.
  await typeFilter.selectOption("rectangle");
  await expect(panel.locator(".review-item")).toHaveCount(1);
  await expect(panel.locator('[data-review-id="alias-a2"] .review-author')).toHaveText(
    "Reviewer 2",
  );

  // Reset type filter; verify masked author search matches alias and rejects raw author name.
  await typeFilter.selectOption("all");
  await authorFilter.fill("SYNTH_ALPHA");
  await expect(panel.locator(".review-item")).toHaveCount(0);
  await authorFilter.fill("Reviewer 2");
  await expect(panel.locator(".review-item")).toHaveCount(1);
  await expect(panel.locator('[data-review-id="alias-a2"] .review-author')).toHaveText(
    "Reviewer 2",
  );

  // Toggle OFF — alias query clears immediately and real names return.
  await toggle.uncheck();
  await expect(authorFilter).toHaveValue("");
  await expect(panel.locator(".review-item")).toHaveCount(3);
  await expect(panel).toContainText("SYNTH_ALPHA");

  // Re-enable via viewer property, check source annotations & XFDF remain unmasked.
  await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    host.maskAuthors = true;
    await host.updateComplete;
  });
  await expect(toggle).toBeChecked();
  const exportCheck = await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    const raw = await host.getEngine().listAnnotations();
    const xfdf = await host.exportXfdf();
    return { authors: raw.map((a) => a.author), xfdf };
  });
  expect(exportCheck.authors).toContain("SYNTH_ALPHA");
  expect(exportCheck.authors).toContain("SYNTH_BETA");
  expect(exportCheck.xfdf).toContain("SYNTH_ALPHA");
  expect(exportCheck.xfdf).toContain("SYNTH_BETA");

  // Document swap keeps maskAuthors active and resets alias numbering from Reviewer 1.
  await replaceDocument(viewer, {
    name: "synth-alias-2.pdf",
    buffer: buildTextPdf(1),
    mimeType: "application/pdf",
  });
  await expect(viewer.locator(".text-layer").first()).toContainText("token-1");
  await seedAnnotations(viewer, [
    {
      id: "doc2-a1",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.08, height: 0.06 },
      color: { r: 37, g: 99, b: 235, a: 255 },
      author: "SYNTH_NEW_OWNER",
      createdAt: "2026-12-27T01:00:00.000Z",
      status: "none",
      kind: { type: "note", contents: "Doc 2 note" },
    },
  ]);
  await openComments(viewer);
  await expect(panel.locator('[data-review-id="doc2-a1"] .review-author')).toHaveText("Reviewer 1");
  await expect(panel).not.toContainText("SYNTH_NEW_OWNER");
});
