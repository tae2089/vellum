import { expect, type Locator, type Page, test } from "@playwright/test";
import type { PdfEncryptionPermissions } from "../../packages/core/src/types.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { annotate as showTools } from "../more-menu";
import { replaceDocument } from "./replace-document";

const unrestricted = { print: true, copy: true, modify: true, annotate: true };
const restricted = { print: false, copy: false, modify: false, annotate: false };

async function openViewer(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "synthetic.pdf",
    buffer: buildTextPdf(2),
    mimeType: "application/pdf",
  });
  await expect(viewer.locator(".text-layer").first()).toContainText("token-1");
  await expect(viewer).toHaveJSProperty("respectPermissions", false);
  return viewer;
}

async function respectPermissions(viewer: Locator, enabled: boolean) {
  await viewer.evaluate(async (el, value) => {
    const host = el as VellumViewerElement;
    host.respectPermissions = value;
    await host.updateComplete;
  }, enabled);
}

async function expectControls(
  viewer: Locator,
  { print, copy, modify, annotate }: Required<PdfEncryptionPermissions>,
  withMarksAndMatches = false,
) {
  await showTools(viewer);
  const actual = await viewer.evaluate((el, withMarksAndMatches) => {
    const root = el.shadowRoot;
    const first = root?.querySelector('[data-thumb-page="0"]');
    const layer = root?.querySelector('.page-slot[data-page="0"] .text-layer');
    if (!root || !first || !layer) throw new Error("Missing PDF controls");
    const active = (selector: string, scope: ParentNode = root) => {
      const button = scope.querySelector<HTMLButtonElement>(`button${selector}`);
      if (!button) throw new Error(`Missing permission control ${selector}`);
      return !button.disabled;
    };
    const action = (name: string) => active(`[data-action="${name}"]`);
    const pageAction = (name: string) => active(`[data-page-action="${name}"]`, first);
    const tool = (name: string) => active(`[data-tool="${name}"]`);
    const style = getComputedStyle(layer);
    return {
      print: action("print"),
      selection: style.userSelect || style.getPropertyValue("-webkit-user-select"),
      extract: pageAction("extract"),
      exportXfdf: action("export-xfdf"),
      merge: action("merge-pdf"),
      flatten: action("flatten-pdf"),
      move: pageAction("move-down"),
      rotate: pageAction("rotate"),
      delete: pageAction("delete"),
      select: tool("select"),
      highlight: tool("highlight"),
      rectangle: tool("rectangle"),
      note: tool("note"),
      ink: tool("ink"),
      importXfdf: action("import-xfdf"),
      redact: tool("redact"),
      ...(withMarksAndMatches
        ? { apply: action("apply-redactions"), bulk: action("redact-matches") }
        : {}),
    };
  }, withMarksAndMatches);
  expect(actual).toEqual({
    print,
    selection: copy ? "text" : "none",
    extract: copy,
    exportXfdf: copy,
    merge: modify,
    flatten: modify,
    move: modify,
    rotate: modify,
    delete: modify,
    select: true,
    highlight: annotate,
    rectangle: annotate,
    note: annotate,
    ink: annotate,
    importXfdf: annotate,
    redact: modify && annotate,
    ...(withMarksAndMatches ? { apply: modify && annotate, bulk: modify && annotate } : {}),
  });
}

test("a restricted PDF honors live opt-in and distinguishes user and owner access (#1153)", async ({
  page,
}) => {
  const viewer = await openViewer(page);
  // Keep both disposable values and the encrypted document inside this browser closure.
  const documentHandle = await viewer.evaluateHandle(async (el, permissions) => {
    const host = el as VellumViewerElement;
    const userPassword = crypto.randomUUID();
    const ownerPassword = crypto.randomUUID();
    const bytes = await host.saveDocument({
      encryption: { algorithm: "aes-256", userPassword, ownerPassword, permissions },
    });
    const file = new File([new Uint8Array(bytes)], "restricted.pdf", { type: "application/pdf" });
    return async (owner: boolean) => {
      await host.loadDocument(file, { password: owner ? ownerPassword : userPassword });
      await host.updateComplete;
      const doc = host.getEngine().getState().document;
      return { permissions: doc?.permissions, owner: doc?.openedWithOwnerPassword };
    };
  }, restricted);
  try {
    const openAs = async (owner: boolean) => {
      const metadata = await documentHandle.evaluate((open, value) => open(value), owner);
      expect(metadata).toEqual({ permissions: restricted, owner });
      await expect(viewer.locator(".text-layer").first()).toContainText("token-1");
      await expect(viewer.locator('[data-thumb-page="0"]')).toBeVisible();
    };
    await openAs(false);
    await expectControls(viewer, unrestricted);
    const epoch = await viewer.evaluate((el) => (el as VellumViewerElement).getLoadEpoch());
    await respectPermissions(viewer, true);
    await expectControls(viewer, restricted);
    await respectPermissions(viewer, false);
    await expectControls(viewer, unrestricted);
    expect(await viewer.evaluate((el) => (el as VellumViewerElement).getLoadEpoch())).toBe(epoch);

    await respectPermissions(viewer, true);
    await openAs(true);
    await expectControls(viewer, unrestricted);
    await openAs(false);
    await expectControls(viewer, restricted);
  } finally {
    await documentHandle.dispose();
  }
});

async function setDocumentPermissions(
  viewer: Locator,
  permissions: PdfEncryptionPermissions,
  openedWithOwnerPassword = false,
) {
  await viewer.evaluate(
    async (el, metadata) => {
      const host = el as VellumViewerElement;
      const doc = host.getEngine().getState().document;
      if (!doc) throw new Error("Missing synthetic PDF");
      Object.assign(doc, metadata);
      host.requestUpdate();
      await host.updateComplete;
    },
    { permissions, openedWithOwnerPassword },
  );
}

test("print, copy, modification and annotation permissions independently gate PDF controls (#1153)", async ({
  page,
}) => {
  const viewer = await openViewer(page);
  await respectPermissions(viewer, true);
  // Seed both prerequisites so the Apply and Redact Matches buttons test permissions alone.
  await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    await host.getEngine().addAnnotation({
      id: "pending",
      pageIndex: 0,
      rect: { x: 0.05, y: 0.03, width: 0.85, height: 0.12 },
      color: { r: 0, g: 0, b: 0, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "redact", overlayText: null, applied: false },
    });
    await host.syncAnnotations();
  });
  await viewer.locator('[data-action="toggle-search"]').click();
  const bar = viewer.getByRole("search");
  await bar.getByRole("textbox").fill("token-");
  await bar.getByRole("textbox").press("Enter");
  await expect(bar.getByRole("status")).toHaveText("1 / 2");
  await expectControls(viewer, unrestricted, true);

  for (let mask = 0; mask < 16; mask++) {
    const permissions = {
      print: Boolean(mask & 1),
      copy: Boolean(mask & 2),
      modify: Boolean(mask & 4),
      annotate: Boolean(mask & 8),
    };
    await setDocumentPermissions(viewer, permissions);
    await expectControls(viewer, permissions, true);
  }
  await setDocumentPermissions(viewer, { annotate: false });
  await expectControls(viewer, { ...unrestricted, annotate: false }, true);
  await setDocumentPermissions(viewer, restricted, true);
  await expectControls(viewer, unrestricted, true);
  await setDocumentPermissions(viewer, restricted);
  await expectControls(viewer, restricted, true);
  await respectPermissions(viewer, false);
  await expectControls(viewer, unrestricted, true);
  await expect(viewer.locator(".annot-redact")).toHaveCount(1);
  await expect(bar.getByRole("status")).toHaveText("1 / 2");
});
