import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Annotation } from "../../packages/core/src/types.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { replaceDocument } from "./replace-document";

const FIXTURES_DIR = path.resolve(process.cwd(), "tests/fixtures");

function makeSyntheticAnnotations(): Annotation[] {
  return [
    {
      id: "synth-annot-a",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.08, height: 0.06 },
      color: { r: 245, g: 158, b: 11, a: 255 },
      author: "SYNTH_AUTHOR_ALPHA",
      createdAt: "2026-12-27T00:00:00.000Z",
      status: "accepted",
      kind: { type: "note", contents: "SYNTH_PRIVATE_NOTE_ALPHA" },
    },
    {
      id: "synth-reply-a1",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.08, height: 0.06 },
      color: { r: 245, g: 158, b: 11, a: 255 },
      author: "SYNTH_AUTHOR_BETA",
      createdAt: "2026-12-27T00:01:00.000Z",
      inReplyTo: "synth-annot-a",
      status: null,
      kind: { type: "note", contents: "SYNTH_REPLY_TEXT_ONE" },
    },
    {
      id: "synth-annot-b",
      pageIndex: 0,
      rect: { x: 0.3, y: 0.2, width: 0.15, height: 0.08 },
      color: { r: 37, g: 99, b: 235, a: 255 },
      author: "SYNTH_AUTHOR_BETA",
      createdAt: "2026-12-27T00:02:00.000Z",
      status: "completed",
      kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
    },
    {
      id: "synth-annot-c",
      pageIndex: 0,
      rect: { x: 0.5, y: 0.3, width: 0.18, height: 0.08 },
      color: { r: 220, g: 38, b: 38, a: 255 },
      author: "SYNTH_AUTHOR_GAMMA",
      createdAt: "2026-12-27T00:03:00.000Z",
      status: "none",
      kind: {
        type: "ink",
        strokes: [
          [
            { x: 0.5, y: 0.3 },
            { x: 0.6, y: 0.35 },
          ],
        ],
        strokeWidth: 0.004,
      },
    },
    {
      id: "synth-reply-c1",
      pageIndex: 0,
      rect: { x: 0.5, y: 0.3, width: 0.18, height: 0.08 },
      color: { r: 245, g: 158, b: 11, a: 255 },
      author: "SYNTH_AUTHOR_ALPHA",
      createdAt: "2026-12-27T00:04:00.000Z",
      inReplyTo: "synth-annot-c",
      status: null,
      kind: { type: "note", contents: "SYNTH_REPLY_TEXT_TWO" },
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

test("#1172 isolates unsent reply drafts across filter/reorder and doc switches with same IDs", async ({
  page,
}) => {
  const consoleLogs: string[] = [];
  page.on("console", (msg) => consoleLogs.push(msg.text()));

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "synth-doc-1.pdf",
    buffer: buildTextPdf(1),
    mimeType: "application/pdf",
  });
  await expect(viewer.locator(".text-layer").first()).toContainText("token-1");

  const sharedIdAnnots: Annotation[] = [
    {
      id: "shared-id-1",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.08, height: 0.06 },
      color: { r: 245, g: 158, b: 11, a: 255 },
      author: "SYNTH_A",
      createdAt: "2026-12-27T00:00:00.000Z",
      status: "accepted",
      kind: { type: "note", contents: "SYNTH_DOC1_A" },
    },
    {
      id: "shared-id-2",
      pageIndex: 0,
      rect: { x: 0.3, y: 0.2, width: 0.15, height: 0.08 },
      color: { r: 37, g: 99, b: 235, a: 255 },
      author: "SYNTH_B",
      createdAt: "2026-12-27T00:01:00.000Z",
      status: "completed",
      kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
    },
  ];
  await seedAnnotations(viewer, sharedIdAnnots);

  await viewer.getByRole("tab", { name: "Comments" }).click();
  const firstItem = viewer.locator(".review-item").first();
  await expect(firstItem).toHaveAttribute("data-review-id", "shared-id-1");

  // Type an unsent draft into A (shared-id-1)
  const draftA = "SYNTH_UNSENT_DRAFT_ALPHA";
  await firstItem.locator(".reply-input").fill(draftA);

  // Filter so B (shared-id-2) moves into the exact same first list slot
  await viewer.locator('select[data-filter="type"]').selectOption("rectangle");
  await expect(viewer.locator(".review-item")).toHaveCount(1);
  await expect(viewer.locator(".review-item").first()).toHaveAttribute(
    "data-review-id",
    "shared-id-2",
  );
  await expect(viewer.locator(".review-item").first().locator(".reply-input")).toHaveValue("");

  // Submit a reply on B and verify only B's text/target was sent once
  const replyB = "SYNTH_SUBMIT_REPLY_BETA";
  await viewer.locator(".review-item").first().locator(".reply-input").fill(replyB);
  await viewer
    .locator(".review-item")
    .first()
    .locator('button[data-action="submit-reply"]')
    .click();
  await expect(viewer.locator(".review-item").first().locator(".review-reply")).toHaveCount(1);
  await expect(viewer.locator(".review-item").first().locator(".review-reply")).toContainText(
    replyB,
  );
  const replyCheck = await viewer.evaluate(async (el) => {
    const annots = await (el as VellumViewerElement).getEngine().listAnnotations();
    return annots
      .filter((a) => Boolean(a.inReplyTo))
      .map((a) => ({
        parent: a.inReplyTo,
        contents: a.kind.type === "note" ? a.kind.contents : "",
      }));
  });
  expect(replyCheck).toEqual([{ parent: "shared-id-2", contents: replyB }]);

  // Switch to a different synthetic document using the exact same annotation ID
  await replaceDocument(viewer, {
    name: "synth-doc-2.pdf",
    buffer: buildTextPdf(1),
    mimeType: "application/pdf",
  });
  await expect(viewer.locator(".text-layer").first()).toContainText("token-1");
  await seedAnnotations(viewer, [
    {
      ...sharedIdAnnots[0],
      kind: { type: "note", contents: "SYNTH_DOC2_A" },
    },
  ]);
  await expect(viewer.locator('[data-review-id="shared-id-1"] .reply-input')).toHaveValue("");

  // Confirm raw drafts/replies were neither logged nor persisted to Web Storage
  for (const line of consoleLogs) {
    expect(line).not.toContain(draftA);
    expect(line).not.toContain(replyB);
  }
  const storageKeys = await page.evaluate(() => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
  }));
  expect(storageKeys.local.join(",")).not.toMatch(/draft|reply/i);
  expect(storageKeys.session.join(",")).not.toMatch(/draft|reply/i);
});

test("#1173 confirms filtered XFDF export scope, respects cancel/stale target, and hides author/body", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "synth-xfdf-scope.pdf",
    buffer: buildTextPdf(1),
    mimeType: "application/pdf",
  });
  await expect(viewer.locator(".text-layer").first()).toContainText("token-1");
  await seedAnnotations(viewer, makeSyntheticAnnotations());

  await viewer.evaluate(() => {
    const win = window as unknown as { __xfdfExports: string[] };
    win.__xfdfExports = [];
    document.addEventListener("vellum-xfdf-export", (e) => {
      win.__xfdfExports.push((e as CustomEvent<{ xfdf: string }>).detail.xfdf);
    });
  });

  await viewer.getByRole("tab", { name: "Comments" }).click();

  // Case 1: Partial filter (note -> 1 annotation + 1 reply visible, actual export all 3 + 2 replies)
  await viewer.locator('select[data-filter="type"]').selectOption("note");
  const exportBtn = viewer.locator('button[data-action="export-xfdf"]');
  await exportBtn.click();
  const dialog = viewer.locator('dialog[data-action="confirm-dialog"]');
  await expect(dialog).toBeVisible();
  const partialMsg = (await dialog.textContent()) ?? "";
  expect(partialMsg).toContain("1 annotations (1 replies)");
  expect(partialMsg).toContain("all annotations");
  expect(partialMsg).toContain("3 annotations (2 replies)");
  expect(partialMsg).not.toContain("SYNTH_AUTHOR_ALPHA");
  expect(partialMsg).not.toContain("SYNTH_PRIVATE_NOTE_ALPHA");
  expect(partialMsg).not.toContain("SYNTH_REPLY_TEXT_ONE");

  // Cancel must not export
  await dialog.locator('button[data-action="cancel"]').click();
  await expect(dialog).toBeHidden();
  expect(
    await page.evaluate(
      () => (window as unknown as { __xfdfExports: string[] }).__xfdfExports.length,
    ),
  ).toBe(0);

  // Case 2: Empty-result filter (0 visible, actual export all 3 + 2 replies)
  await viewer.locator('select[data-filter="type"]').selectOption("all");
  await viewer.locator('input[data-filter="author"]').fill("NO_SUCH_SYNTH_AUTHOR");
  await expect(viewer.locator(".review-empty")).toBeVisible();
  await exportBtn.click();
  await expect(dialog).toBeVisible();
  const emptyMsg = (await dialog.textContent()) ?? "";
  expect(emptyMsg).toContain("0 annotations (0 replies)");
  expect(emptyMsg).toContain("3 annotations (2 replies)");
  expect(emptyMsg).not.toContain("NO_SUCH_SYNTH_AUTHOR");

  // Changing target while dialog is open must abort stale confirmation
  await viewer.evaluate(async (el) => {
    await (el as VellumViewerElement).getEngine().removeAnnotation("synth-reply-c1");
  });
  await dialog.locator('button[data-action="confirm"]').click();
  await expect(dialog).toBeHidden();
  expect(
    await page.evaluate(
      () => (window as unknown as { __xfdfExports: string[] }).__xfdfExports.length,
    ),
  ).toBe(0);
});

test("#1575 disables Export XFDF on PPTX/XLSX/DOCX Office documents", async ({ page }) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  for (const name of ["korean-sample.pptx", "korean-sample.xlsx", "rich-korean-sample.docx"]) {
    await viewer.locator("#file-picker").setInputFiles(path.join(FIXTURES_DIR, name));
    const exportBtn = viewer.locator('button[data-action="export-xfdf"]');
    await expect(exportBtn).toBeDisabled({ timeout: 15_000 });
  }
});

test("#1632 preserves synced type filter select value after tab switch and panel hide/show", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "synth-filter-sync.pdf",
    buffer: buildTextPdf(1),
    mimeType: "application/pdf",
  });
  await expect(viewer.locator(".text-layer").first()).toContainText("token-1");
  await seedAnnotations(viewer, makeSyntheticAnnotations());

  await viewer.getByRole("tab", { name: "Comments" }).click();
  await expect(viewer.locator(".review-item")).toHaveCount(3);

  await viewer.locator('select[data-filter="type"]').selectOption("ink");
  await expect(viewer.locator(".review-item")).toHaveCount(1);
  await expect(viewer.locator(".review-item").first()).toHaveAttribute(
    "data-review-id",
    "synth-annot-c",
  );

  // Switch to Pages tab and back to Comments
  await viewer.getByRole("tab", { name: "Pages" }).click();
  await viewer.getByRole("tab", { name: "Comments" }).click();
  await expect(viewer.locator('select[data-filter="type"]')).toHaveValue("ink");
  await expect(viewer.locator(".review-item")).toHaveCount(1);

  // Hide sidebar panel and reopen it
  await viewer.getByRole("button", { name: "Hide Panel" }).click();
  await viewer.getByRole("button", { name: "Show Panel" }).click();
  await expect(viewer.locator('select[data-filter="type"]')).toHaveValue("ink");
  await expect(viewer.locator(".review-item")).toHaveCount(1);
});
