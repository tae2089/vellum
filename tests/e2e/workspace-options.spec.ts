import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumWorkspaceElement } from "../../packages/ui/src/components/vellum-workspace.js";
import type { AnnotationController } from "../../packages/ui/src/controllers/annotation-controller.js";
import type { PageCacheController } from "../../packages/ui/src/controllers/page-cache-controller.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { replaceDocument } from "./replace-document";

const restricted = {
  readOnly: true,
  currentUser: "Reviewer A",
  restrictToOwnAuthor: true,
  maxDocumentBytes: 256,
  memoryBudgetBytes: 16 * 1024 * 1024,
  disabledElements: ["save", "search"],
  allowedLinkDomains: ["docs.example.test", "archive.example.test"],
  allowedAdapters: ["email", "pdf-wasm"],
  allowedAssetOrigins: ["https://assets.example.test"],
  trustedRootFingerprints: ["ab".repeat(32)],
  hideAddressHeaders: true,
  genericDownloadNames: true,
  genericPrintTitle: true,
  disableContextMenu: true,
  disableForms: true,
  disableTextSelection: true,
  keepSelectedTool: true,
};
const updated = {
  ...restricted,
  readOnly: false,
  currentUser: "Reviewer B",
  restrictToOwnAuthor: false,
  maxDocumentBytes: 1024 * 1024,
  memoryBudgetBytes: 8 * 1024 * 1024,
  disabledElements: ["viewMode"],
  allowedLinkDomains: ["new.example.test"],
  allowedAssetOrigins: ["https://new.example.test"],
  trustedRootFingerprints: ["cd".repeat(32)],
  hideAddressHeaders: false,
  genericDownloadNames: false,
  genericPrintTitle: false,
  disableContextMenu: false,
  disableForms: false,
  disableTextSelection: false,
  keepSelectedTool: false,
};

type Options = Partial<typeof restricted> & { splitMode: boolean };
interface Fixture {
  update(next: Options): Promise<void>;
  unmount(): void;
}

const pdf = { name: "sample.pdf", mimeType: "application/pdf", buffer: buildTextPdf(2) };

function email(subject: string) {
  return [
    `Subject: ${subject}`,
    "From: sender@example.test",
    "To: reader@example.test",
    "Content-Type: text/plain; charset=utf-8",
    "",
    `Body of ${subject}`,
  ].join("\r\n");
}

async function mount(page: Page, url: string, options: Options) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.name));
  await page.goto(url);
  const fixture = await page.evaluateHandle(async (initial) => {
    const modulePath = "/tests/mount-workspace.ts";
    const { mountWorkspace } = await import(modulePath);
    return (await mountWorkspace(initial)) as Fixture;
  }, options);
  const ws = page.locator("vellum-workspace");
  const primary = ws.locator('vellum-viewer[data-pane="primary"]');
  const secondary = ws.locator('vellum-viewer[data-pane="secondary"]');
  const update = async (next: Options) => {
    await fixture.evaluate((app, props) => app.update(props), next);
    await expect(ws).toHaveJSProperty("splitMode", next.splitMode);
    await expect(secondary).toHaveCount(next.splitMode ? 1 : 0);
  };
  const close = async () => {
    await fixture.evaluate((app) => app.unmount());
    await fixture.dispose();
    await expect(ws).toHaveCount(0);
    expect(errors).toEqual([]);
  };
  await expect(ws).toHaveCount(1);
  await expect(primary).toBeVisible();
  await expect(secondary).toHaveCount(options.splitMode ? 1 : 0);
  return { ws, primary, secondary, update, close };
}

async function expectOptions(pane: Locator, policy: Partial<typeof restricted>, isPdf = true) {
  const actual = await pane.evaluate(async (el) => {
    const viewer = el as VellumViewerElement;
    await viewer.updateComplete;
    const { annotations, renderer } = el as unknown as {
      annotations: AnnotationController;
      renderer: { pageCache: PageCacheController };
    };
    const toolbar = viewer.shadowRoot?.querySelector(".toolbar");
    if (!toolbar) throw new Error("Missing viewer toolbar");
    const menu = new MouseEvent("contextmenu", { bubbles: true, composed: true, cancelable: true });
    toolbar.dispatchEvent(menu);
    return {
      readOnly: viewer.readOnly,
      currentUser: viewer.currentUser || null,
      restrictToOwnAuthor: viewer.restrictToOwnAuthor,
      maxDocumentBytes: viewer.maxDocumentBytes ?? null,
      memoryBudgetBytes: renderer.pageCache.memoryBudgetBytes ?? null,
      disabledElements: viewer.disabledElements ?? [],
      allowedLinkDomains: viewer.allowedLinkDomains ?? null,
      allowedAdapters: viewer.allowedAdapters ?? null,
      allowedAssetOrigins: viewer.allowedAssetOrigins ?? null,
      trustedRootFingerprints: viewer.trustedRootFingerprints ?? null,
      hideAddressHeaders: viewer.hideAddressHeaders,
      genericDownloadNames: viewer.genericDownloadNames,
      genericPrintTitle: viewer.genericPrintTitle,
      disableContextMenu: viewer.disableContextMenu,
      disableForms: viewer.disableForms,
      disableTextSelection: viewer.disableTextSelection,
      keepSelectedTool: viewer.keepSelectedTool,
      permissions: annotations.permissions,
      menuPrevented: menu.defaultPrevented,
    };
  });
  const permissions = {
    currentUser: policy.currentUser ?? null,
    readOnly: policy.readOnly ?? false,
    restrictToOwnAuthor: policy.restrictToOwnAuthor ?? false,
  };
  expect(actual).toEqual({
    ...permissions,
    maxDocumentBytes: null,
    memoryBudgetBytes: null,
    disabledElements: [],
    allowedLinkDomains: null,
    allowedAdapters: null,
    allowedAssetOrigins: null,
    trustedRootFingerprints: null,
    hideAddressHeaders: false,
    genericDownloadNames: false,
    genericPrintTitle: false,
    disableContextMenu: false,
    disableForms: false,
    disableTextSelection: false,
    keepSelectedTool: false,
    ...policy,
    permissions,
    menuPrevented: policy.disableContextMenu ?? false,
  });
  const hidden = policy.disabledElements ?? [];
  for (const [action, absent] of [
    ["merge-pdf", !isPdf || policy.readOnly],
    ["save-pdf", !isPdf || hidden.includes("save")],
    ["toggle-search", hidden.includes("search")],
  ] as const) {
    await expect(pane.locator(`[data-action="${action}"]`)).toHaveCount(absent ? 0 : 1);
  }
  // The page bar is there only while a document is open.
  if (await pane.locator(".viewer-dock").count()) {
    const modes = pane.locator('[data-action="view-mode"]');
    await expect(modes).toHaveCount(hidden.includes("viewMode") ? 0 : 1);
  }
}

async function expectPdf(pane: Locator) {
  const first = pane.locator('.page-slot[data-page="0"]');
  await expect(first.locator(".text-layer")).toContainText("Vellum Perf Page 1 token-1", {
    timeout: 15_000,
  });
  await expect(first.locator("canvas")).toBeInViewport();
  await expect(pane.locator(".page-input + span")).toHaveText("/ 2");
}

async function expectMail(pane: Locator, subject: string, hidden: boolean) {
  const text = pane.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText(`Body of ${subject}`);
  if (hidden) await expect(text).not.toContainText("@example.test");
  else await expect(text).toContainText("sender@example.test");
  const count = await pane.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    return (await engine.search("@example.test")).matches.length;
  });
  expect(count).toBe(hidden ? 0 : 2);
}

async function expectBlockedInBoth(ws: Locator, code: string) {
  const outcomes = await ws.evaluate(async (el, body) => {
    const workspace = el as VellumWorkspaceElement;
    return Promise.all(
      (["primary", "secondary"] as const).map(async (name) => {
        const viewer = workspace.getViewerElement(name);
        if (!viewer) throw new Error("Missing workspace viewer");
        const errors: string[] = [];
        viewer.addEventListener(
          "viewer-error",
          (event) => errors.push((event as CustomEvent).detail.code),
          { once: true },
        );
        await viewer.loadDocument(new File([body], "sample.pdf", { type: "application/pdf" }));
        const { errorCode, loaded } = viewer.getEngine().getState();
        return { errorCode, loaded, errors };
      }),
    );
  }, pdf.buffer.toString("ascii"));
  const blocked = { errorCode: code, loaded: false, errors: [code] };
  expect(outcomes).toEqual([blocked, blocked]);
  await expect(ws.locator('.error-banner[role="alert"]')).toHaveCount(2);
  await expect(ws.locator(".page-slot")).toHaveCount(0);
}

for (const [framework, url] of [
  ["React", "/"],
  ["Vue", "http://localhost:5174/"],
] as const) {
  test(`${framework} updates download names and print titles before either pane renders (#1170 #1228)`, async ({
    page,
  }) => {
    const { ws, close } = await mount(page, url, { splitMode: true });
    try {
      const immediate = await ws.evaluate((el) => {
        const host = el as VellumWorkspaceElement;
        const panes = [host.getViewerElement("primary"), host.getViewerElement("secondary")];
        for (const key of ["genericDownloadNames", "genericPrintTitle"] as const) {
          for (const enabled of [true, false]) {
            host[key] = enabled;
            if (panes.some((viewer) => viewer?.[key] !== enabled)) return false;
          }
        }
        return true;
      });
      expect(immediate).toBe(true);
    } finally {
      await close();
    }
  });

  test(`${framework} enforces limits before either pane opens a file and clears omitted options (#1535)`, async ({
    page,
  }) => {
    const { ws, primary, secondary, update, close } = await mount(page, url, {
      ...restricted,
      splitMode: true,
    });
    const panes = [primary, secondary];
    try {
      for (const pane of panes) {
        await expect(pane.locator(".empty-state")).toBeVisible();
        await expectOptions(pane, restricted);
      }
      await expectBlockedInBoth(ws, "FETCH_FAILED");

      const denyAll = { ...updated, allowedAdapters: [] };
      await update({ ...denyAll, splitMode: true });
      for (const pane of panes) await expectOptions(pane, denyAll);
      await expectBlockedInBoth(ws, "UNSUPPORTED_FORMAT");

      await update({ splitMode: true });
      for (const pane of panes) await expectOptions(pane, {});
      await replaceDocument(primary, pdf);
      for (const pane of panes) {
        await expectPdf(pane);
        await expect(pane.locator('[data-action="merge-pdf"]')).toBeEnabled();
      }
    } finally {
      await close();
    }
  });

  test(`${framework} keeps each pane's settings across tab changes and split remounts (#1535)`, async ({
    page,
  }) => {
    const src = "/options/second.eml";
    await page.route(`**${src}`, (route) =>
      route.fulfill({ contentType: "message/rfc822", body: email("Second") }),
    );
    const { ws, primary, secondary, update, close } = await mount(page, url, {
      ...restricted,
      splitMode: true,
    });
    const panes = [primary, secondary];
    try {
      await replaceDocument(primary, {
        name: "first.eml",
        mimeType: "message/rfc822",
        buffer: Buffer.from(email("First")),
      });
      for (const pane of panes) await expectMail(pane, "First", true);
      const second = await ws.evaluate(
        (el, src) => (el as VellumWorkspaceElement).addTab("Second", src),
        src,
      );
      await expectMail(primary, "Second", true);
      await expectMail(secondary, "First", true);
      const select = ws.locator('[data-pane-wrap="secondary"] .pane-header select');
      await select.selectOption(second.id);
      await expectMail(secondary, "Second", true);
      const tabs = ws.locator('.tab-bar [role="tab"]');
      await tabs.first().click();
      await expectMail(primary, "First", true);
      for (const pane of panes) await expectOptions(pane, restricted, false);

      await update({ ...updated, splitMode: true });
      for (const pane of panes) await expectOptions(pane, updated, false);
      // Header visibility is decided on open. Live UI permissions update immediately.
      await expectMail(primary, "First", true);
      await expectMail(secondary, "Second", true);
      await update({ ...updated, splitMode: false });
      await expectOptions(primary, updated, false);
      await update({ ...updated, splitMode: true });
      await expectMail(secondary, "Second", false);
      await expectMail(primary, "First", true);
      await tabs.last().click();
      for (const pane of panes) {
        await expectMail(pane, "Second", false);
        await expectOptions(pane, updated, false);
      }
    } finally {
      await close();
    }
  });

  test(`${framework} applies a simultaneous policy change before the secondary's first automatic copy (#1535)`, async ({
    page,
  }) => {
    const { primary, secondary, update, close } = await mount(page, url, {
      ...updated,
      splitMode: false,
    });
    try {
      await replaceDocument(primary, pdf);
      await expectPdf(primary);
      await update({ ...restricted, splitMode: true });
      await expect(secondary.locator('.error-banner[role="alert"]')).toBeVisible();
      const result = await secondary.evaluate((el) => {
        const state = (el as VellumViewerElement).getEngine().getState();
        return { loaded: state.loaded, code: state.errorCode };
      });
      expect(result).toEqual({ loaded: false, code: "FETCH_FAILED" });
      await expectPdf(primary);
      for (const pane of [primary, secondary]) await expectOptions(pane, restricted);
      await update({ ...restricted, splitMode: false });
      await update({ ...updated, splitMode: true });
      for (const pane of [primary, secondary]) {
        await expectPdf(pane);
        await expectOptions(pane, updated);
      }
    } finally {
      await close();
    }
  });

  test(`${framework} applies detached workspace changes before reconnecting both documents (#1535)`, async ({
    page,
  }) => {
    const { ws, primary, secondary, close } = await mount(page, url, {
      ...updated,
      splitMode: true,
    });
    try {
      await replaceDocument(primary, {
        name: "report.eml",
        mimeType: "message/rfc822",
        buffer: Buffer.from(email("Report")),
      });
      for (const pane of [primary, secondary]) await expectMail(pane, "Report", false);
      const outcomes = await ws.evaluate(async (el) => {
        const host = el as VellumWorkspaceElement;
        const parent = host.parentElement;
        const left = host.getViewerElement();
        const right = host.getViewerElement("secondary");
        if (!parent || !left || !right) throw new Error("Split workspace missing");
        const panes = [left, right];
        const closed = panes.map(
          (v) =>
            new Promise((resolve) => v.addEventListener("document-close", resolve, { once: true })),
        );
        host.remove();
        await Promise.all(closed);
        const opened = panes.map(
          (v) =>
            new Promise<string>((resolve) => {
              v.addEventListener("document-load", () => resolve("loaded"), { once: true });
              v.addEventListener("viewer-error", () => resolve("error"), { once: true });
            }),
        );
        // No await between setting options and reconnecting the existing shadow tree.
        host.hideAddressHeaders = true;
        parent.append(host);
        return await Promise.all(opened);
      });
      expect(outcomes).toEqual(["loaded", "loaded"]);
      for (const pane of [primary, secondary]) await expectMail(pane, "Report", true);
    } finally {
      await close();
    }
  });
}
