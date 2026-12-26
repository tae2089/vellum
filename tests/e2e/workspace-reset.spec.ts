import { expect, type Locator, test } from "@playwright/test";
import type { DocumentSource } from "../../packages/core/src/types.js";
import type { VellumWorkspaceElement } from "../../packages/ui/src/components/vellum-workspace.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { confirmViewerAction } from "./confirm-viewer-action";
import { mountWorkspace } from "./mount-workspace";

test.use({ viewport: { width: 1680, height: 900 } });

function panes(ws: Locator) {
  const primary = ws.locator('vellum-viewer[data-pane="primary"]');
  const secondary = ws.locator('vellum-viewer[data-pane="secondary"]');
  const split = ws.locator('[data-action="toggle-split"]');
  return { primary, secondary, split };
}

function pdf(name: string) {
  // Keep each marker the same length as the original to preserve PDF xref offsets.
  return buildTextPdf(2).toString("ascii").replaceAll("token-", `tab-${name}-`);
}

async function expectPages(pane: Locator, name: string, count = 2, firstPage = 1) {
  await expect(pane.locator(".page-input + span")).toHaveText(`/ ${count}`);
  const first = pane.locator('.page-slot[data-page="0"]');
  await expect(first.locator(".text-layer")).toContainText(`tab-${name}-${firstPage}`);
  await expect(first.locator("canvas")).toBeInViewport();
}

async function openPdf(pane: Locator, name: string) {
  await pane.evaluate(
    async (el, { name, text }) => {
      const file = new File([text], `${name}.pdf`, { type: "application/pdf" });
      // Exercise the password-bearing load options without putting a real secret in the fixture.
      await (el as VellumViewerElement).loadDocument(file, { password: crypto.randomUUID() });
    },
    { name, text: pdf(name) },
  );
  await expectPages(pane, name);
}

async function annotate(pane: Locator, id: string) {
  await pane.evaluate(async (el, id) => {
    const viewer = el as VellumViewerElement;
    await viewer.getEngine().addAnnotation({
      id,
      pageIndex: 0,
      rect: { x: 0.15, y: 0.25, width: 0.2, height: 0.12 },
      color: { r: 37, g: 99, b: 235, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
    });
    await viewer.syncAnnotations();
  }, id);
  await expect(pane.locator(`.annot-item[data-annot-id="${id}"]`)).toBeVisible();
}

async function addTab(ws: Locator, title: string) {
  await ws.evaluate((el, title) => (el as VellumWorkspaceElement).addTab(title), title);
  await expect(panes(ws).primary.locator(".empty-state")).toBeVisible();
}

async function dirty(ws: Locator) {
  return ws.evaluate((el) => (el as VellumWorkspaceElement).hasUnsavedChanges());
}

async function tabs(ws: Locator) {
  return ws.evaluate((el) => (el as VellumWorkspaceElement).getTabs());
}

async function reset(ws: Locator) {
  return ws.evaluate((el) => (el as VellumWorkspaceElement).resetWorkspace());
}

async function expectBlank(ws: Locator, previousIds: string[]) {
  const { primary, secondary, split } = panes(ws);
  await expect(ws.locator('.tab-bar [role="tab"]')).toHaveCount(1);
  await expect(split).toHaveAttribute("aria-pressed", "false");
  await expect(secondary).toHaveCount(0);
  await expect(primary.locator(".empty-state")).toBeVisible();
  await expect(ws.locator(".workspace-notice, .page-slot, .annot-item")).toHaveCount(0);
  const [fresh] = await tabs(ws);
  expect(previousIds).not.toContain(fresh.id);
  expect(fresh.src).toBe("");
  const state = await ws.evaluate((el, ids) => {
    const workspace = el as VellumWorkspaceElement;
    const viewer = workspace.getViewerElement();
    if (!viewer) throw new Error("Missing blank primary viewer");
    return {
      staleSelection: ids.some((id) => workspace.selectTab(id) || workspace.selectSecondaryTab(id)),
      active: workspace.getActiveTabId(),
      hasSource: viewer.getLastLoadedSource() !== null,
      hasPassword: viewer.getLastLoadedOptions()?.password !== undefined,
      loaded: viewer.getEngine().getState().loaded,
      dirty: workspace.hasUnsavedChanges(),
    };
  }, previousIds);
  expect(state).toEqual({
    staleSelection: false,
    active: fresh.id,
    hasSource: false,
    hasPassword: false,
    loaded: false,
    dirty: false,
  });
  return fresh.id;
}

async function saveAndReset(ws: Locator, approve: boolean) {
  return ws.evaluateHandle(async (el, approve) => {
    const workspace = el as VellumWorkspaceElement;
    const sources = new Map<string, DocumentSource>();
    const received: {
      pane: string;
      tabId: string;
      title: string;
      annotations: string[];
      hasPassword: boolean;
    }[] = [];
    let calls = 0;
    const result = await workspace.resetWorkspace({
      save: async (changes) => {
        calls++;
        for (const change of changes) {
          sources.set(change.pane, change.source);
          received.push({
            pane: change.pane,
            tabId: change.tabId,
            title: change.title,
            annotations: change.annotations.map(({ id }) => id),
            hasPassword: "password" in change,
          });
        }
        return approve;
      },
    });
    return {
      result,
      calls,
      received,
      reopen: async (pane: string) => {
        const source = sources.get(pane);
        const viewer = workspace.getViewerElement();
        if (!source || !viewer) throw new Error("Missing saved source or fresh viewer");
        await viewer.loadDocument(source);
      },
    };
  }, approve);
}

test("repeated resets clear clean documents, retire every tab ID and leave a usable workspace (#1189)", async ({
  page,
}) => {
  const ws = await mountWorkspace(page, { splitMode: true });
  const { primary, secondary } = panes(ws);
  await openPdf(primary, "A");
  await expectPages(secondary, "A");
  await addTab(ws, "Next");
  await openPdf(primary, "B");
  expect(await dirty(ws)).toBe(false);
  const retired = (await tabs(ws)).map(({ id }) => id);
  for (let iteration = 0; iteration < 2; iteration++) {
    expect(await reset(ws)).toBe(true);
    retired.push(await expectBlank(ws, retired));
  }
  await openPdf(primary, "C");
  expect(await dirty(ws)).toBe(false);
});

test("default and declined resets keep edits until the host accepts both panes and the inactive tab (#1189)", async ({
  page,
}) => {
  const ws = await mountWorkspace(page);
  const { primary, secondary, split } = panes(ws);
  await openPdf(primary, "A");
  await annotate(primary, "inactive-note");
  await addTab(ws, "Second");
  await openPdf(primary, "B");
  await addTab(ws, "Third");
  await openPdf(primary, "C");
  // A is now the only edited document. Its viewer has already been reused twice.
  expect(await dirty(ws)).toBe(true);
  expect(await reset(ws)).toBe(false);
  await expectPages(primary, "C");
  await split.click();
  await expectPages(secondary, "B");
  await secondary.locator('[data-thumb-page="0"] [data-page-action="delete"]').click();
  await confirmViewerAction(secondary);
  await expectPages(secondary, "B", 1, 2);
  await primary.locator('[data-thumb-page="1"] [data-page-action="delete"]').click();
  await confirmViewerAction(primary);
  await expectPages(primary, "C", 1, 1);
  await annotate(primary, "primary-note");
  const originals = await tabs(ws);
  const expected = originals.map(({ id, title }, index) => ({
    pane: ["inactive", "secondary", "primary"][index],
    tabId: id,
    title,
    annotations: [["inactive-note"], [], ["primary-note"]][index],
    hasPassword: false,
  }));
  expect(originals).toHaveLength(3);
  expect(await reset(ws)).toBe(false);
  for (const approve of [false, true]) {
    const saved = await saveAndReset(ws, approve);
    try {
      const report = await saved.evaluate(({ result, calls, received }) => ({
        result,
        calls,
        received,
      }));
      expect(report.result).toBe(approve);
      expect(report.calls).toBe(1);
      expect(report.received).toHaveLength(3);
      expect(report.received).toEqual(expect.arrayContaining(expected));
      if (!approve) {
        expect(await tabs(ws)).toEqual(originals);
        expect(await dirty(ws)).toBe(true);
        await expectPages(primary, "C", 1, 1);
        await expectPages(secondary, "B", 1, 2);
        await expect(primary.locator('[data-annot-id="primary-note"]')).toBeVisible();
        continue;
      }
      await expectBlank(
        ws,
        originals.map(({ id }) => id),
      );
      // Reopen the exact sources handed to the host. Both edited PDFs have one page.
      await saved.evaluate(({ reopen }) => reopen("primary"));
      await expectPages(primary, "C", 1, 1);
      await saved.evaluate(({ reopen }) => reopen("secondary"));
      await expectPages(primary, "B", 1, 2);
      await saved.evaluate(({ reopen }) => reopen("inactive"));
      await expectPages(primary, "A");
    } finally {
      await saved.dispose();
    }
  }
});

test("saving after the primary leaves a shared tab retains both divergent versions (#1189)", async ({
  page,
}) => {
  const ws = await mountWorkspace(page, { splitMode: true });
  const { primary, secondary } = panes(ws);
  await openPdf(primary, "A");
  await expectPages(secondary, "A");
  const [original] = await tabs(ws);
  await annotate(primary, "primary-only");
  await annotate(secondary, "secondary-only");
  await addTab(ws, "Blank");
  await expect(secondary.locator('[data-annot-id="secondary-only"]')).toBeVisible();
  expect(await reset(ws)).toBe(false);
  const retired = (await tabs(ws)).map(({ id }) => id);
  const saved = await saveAndReset(ws, true);
  try {
    const report = await saved.evaluate(({ result, calls, received }) => ({
      result,
      calls,
      received,
    }));
    const shared = { tabId: original.id, title: original.title, hasPassword: false };
    expect(report).toEqual({
      result: true,
      calls: 1,
      received: expect.arrayContaining([
        { ...shared, pane: "inactive", annotations: ["primary-only"] },
        { ...shared, pane: "secondary", annotations: ["secondary-only"] },
      ]),
    });
    expect(report.received).toHaveLength(2);
    await expectBlank(ws, retired);
  } finally {
    await saved.dispose();
  }
});

test("a reconnect snapshot keeps the edited PDF unsaved until the host accepts it (#1189)", async ({
  page,
}) => {
  const ws = await mountWorkspace(page);
  const { primary } = panes(ws);
  await openPdf(primary, "A");
  await primary.locator('[data-thumb-page="0"] [data-page-action="delete"]').click();
  await confirmViewerAction(primary);
  await expectPages(primary, "A", 1, 2);
  const [original] = await tabs(ws);
  const detached = await ws.evaluate(async (el) => {
    const workspace = el as VellumWorkspaceElement;
    const viewer = workspace.getViewerElement();
    const parent = workspace.parentNode;
    const next = workspace.nextSibling;
    if (!viewer || !parent) throw new Error("Missing mounted workspace");
    const closed = new Promise<void>((resolve) => {
      viewer.addEventListener("document-close", () => resolve(), { once: true });
    });
    const reopened = new Promise<void>((resolve) => {
      viewer.addEventListener("document-load", () => resolve(), { once: true });
    });
    workspace.remove();
    let dirty: boolean;
    let cleared: boolean;
    try {
      await closed;
      dirty = workspace.hasUnsavedChanges();
      cleared = await workspace.resetWorkspace();
    } finally {
      parent.insertBefore(workspace, next);
    }
    if (!cleared) await reopened;
    return { dirty, cleared };
  });
  expect(detached).toEqual({ dirty: true, cleared: false });
  await expectPages(primary, "A", 1, 2);
  expect(await dirty(ws)).toBe(true);
  expect(await reset(ws)).toBe(false);
  const saved = await saveAndReset(ws, true);
  try {
    expect(await saved.evaluate(({ result, calls }) => ({ result, calls }))).toEqual({
      result: true,
      calls: 1,
    });
    await expectBlank(ws, [original.id]);
    await saved.evaluate(({ reopen }) => reopen("primary"));
    await expectPages(primary, "A", 1, 2);
  } finally {
    await saved.dispose();
  }
});

test("explicit discard is local to one workspace and leaves the host File and storage intact (#1189)", async ({
  page,
}) => {
  const ws = (await mountWorkspace(page)).first();
  await ws.evaluate((el) => {
    const other = document.createElement("vellum-workspace");
    other.setAttribute("assets-path", "/vellum-assets");
    other.style.cssText = "position:fixed; right:0; top:0; width:50vw; height:100vh";
    (el as HTMLElement).style.width = "50vw";
    el.after(other);
    localStorage.setItem("host.preference", "keep-local");
    sessionStorage.setItem("host.draft", "keep-session");
  });
  const other = page.locator("vellum-workspace").nth(1);
  const { primary } = panes(ws);
  const peer = panes(other).primary;
  await openPdf(primary, "A");
  await openPdf(peer, "B");
  await annotate(peer, "peer-note");
  const peerTabs = await tabs(other);
  const file = await primary.evaluateHandle((el) => {
    const original = (el as VellumViewerElement).getLastLoadedSource();
    if (!(original instanceof File)) throw new Error("Expected original host File");
    return original;
  });
  try {
    const retired = (await tabs(ws)).map(({ id }) => id);
    await primary.locator('[data-thumb-page="0"] [data-page-action="delete"]').click();
    await confirmViewerAction(primary);
    await expectPages(primary, "A", 1, 2);
    expect(await dirty(ws)).toBe(true);
    expect(await reset(ws)).toBe(false);
    await expectPages(primary, "A", 1, 2);
    expect(
      await ws.evaluate((el) =>
        (el as VellumWorkspaceElement).resetWorkspace({ discardChanges: true }),
      ),
    ).toBe(true);
    await expectBlank(ws, retired);
    expect(await file.evaluate((source) => source.text())).toBe(pdf("A"));
    expect(
      await page.evaluate(() => [
        localStorage.getItem("host.preference"),
        sessionStorage.getItem("host.draft"),
      ]),
    ).toEqual(["keep-local", "keep-session"]);
    expect(await tabs(other)).toEqual(peerTabs);
    expect(await dirty(other)).toBe(true);
    await expectPages(peer, "B");
    await expect(peer.locator('[data-annot-id="peer-note"]')).toBeVisible();
  } finally {
    await file.dispose();
  }
});
