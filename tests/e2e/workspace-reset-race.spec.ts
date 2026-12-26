import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumWorkspaceElement } from "../../packages/ui/src/components/vellum-workspace.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { confirmViewerAction } from "./confirm-viewer-action";
import { mountWorkspace } from "./mount-workspace";
import { replaceDocument } from "./replace-document";

type Stage = "file" | "tab save" | "tab restore" | "split conflict" | "host save";

function pdf(marker: "prior" | "fresh") {
  // Equal-length replacements preserve the xref and stream lengths.
  return buildTextPdf(marker === "prior" ? 3 : 1)
    .toString("ascii")
    .replaceAll("token", marker);
}

async function expectPdf(viewer: Locator, marker: "prior" | "fresh", firstPage = 1) {
  const count = marker === "prior" ? 4 - firstPage : 1;
  await expect(viewer.locator(".page-input + span")).toHaveText(`/ ${count}`);
  const first = viewer.locator('.page-slot[data-page="0"]');
  await expect(first.locator("canvas")).toBeInViewport();
  await expect(first.locator(".text-layer")).toContainText(`${marker}-${firstPage}`);
}

async function openPdf(viewer: Locator, marker: "prior" | "fresh") {
  await replaceDocument(viewer, {
    name: `${marker}.pdf`,
    mimeType: "application/pdf",
    buffer: Buffer.from(pdf(marker), "ascii"),
  });
  await expectPdf(viewer, marker);
}

async function addRectangle(pane: Locator, id: string, x = 0.15) {
  await pane.evaluate(
    async (el, { id, x }) => {
      const viewer = el as VellumViewerElement;
      await viewer.getEngine().addAnnotation({
        id,
        pageIndex: 0,
        rect: { x, y: 0.2, width: 0.2, height: 0.1 },
        color: { r: 37, g: 99, b: 235, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
      });
      await viewer.syncAnnotations();
    },
    { id, x },
  );
  await expect(pane.locator(`.annot-item[data-annot-id="${id}"]`)).toBeVisible();
}

async function expectAnnotations(viewer: Locator, ...ids: string[]) {
  await expect(viewer.locator(".annot-item[data-annot-id]")).toHaveCount(ids.length);
  const actual = await viewer.evaluate(async (el) => {
    const annotations = await (el as VellumViewerElement).getEngine().listAnnotations();
    return annotations.map(({ id }) => id).sort();
  });
  expect(actual).toEqual(ids.sort());
}

function workspaceState(ws: Locator) {
  return ws.evaluate((el) => {
    const workspace = el as VellumWorkspaceElement;
    return {
      tabs: workspace.getTabs(),
      active: workspace.getActiveTabId(),
      secondary: workspace.getSecondaryTabId(),
      split: workspace.splitMode,
      dirty: workspace.hasUnsavedChanges(),
    };
  });
}

async function prepare(page: Page, stage: Stage) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.name));
  const ws = await mountWorkspace(page);
  const primary = ws.locator('vellum-viewer[data-pane="primary"]');
  const secondary = ws.locator('vellum-viewer[data-pane="secondary"]');
  const tabs = ws.locator('.tab-bar [role="tab"]');
  const add = ws.locator('[data-action="add-tab"]');
  if (stage !== "file") await openPdf(primary, "prior");
  if (stage === "split conflict") {
    await ws.locator('[data-action="toggle-split"]').click();
    await expectPdf(secondary, "prior");
    await addRectangle(primary, "primary-only");
  }
  if (stage === "tab save" || stage === "split conflict") {
    const pane = stage === "tab save" ? primary : secondary;
    await pane.locator('[data-thumb-page="0"] [data-page-action="delete"]').click();
    await confirmViewerAction(pane);
    await expectPdf(pane, "prior", 2);
  }
  if (stage === "tab restore" || stage === "host save") {
    await addRectangle(primary, "existing");
    expect((await workspaceState(ws)).dirty).toBe(true);
  }
  if (stage === "tab restore") {
    await add.click();
    await expect(primary.locator(".empty-state")).toBeVisible();
  }
  return { ws, primary, secondary, tabs, add, errors };
}

/** Pause only the selected operation. Subsequent reads and saves use the real viewer. */
async function interrupt(ws: Locator, stage: Stage) {
  const gate = await ws.evaluateHandle(
    (el, { stage, pdf }) => {
      const workspace = el as VellumWorkspaceElement;
      const viewer = workspace.getViewerElement(
        stage === "split conflict" ? "secondary" : "primary",
      );
      if (!viewer) throw new Error("Missing workspace pane");
      let release!: () => void;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      let paused = false;
      async function hold<T>(value: T) {
        paused = true;
        await wait;
        return value;
      }
      let pending: Promise<boolean> | Promise<void> | undefined;
      const changes: {
        tabId: string;
        title: string;
        pane: string;
        file: string;
        ids: string[];
        password: boolean;
      }[] = [];

      if (stage === "file") {
        const source = new File([pdf], "prior.pdf", { type: "application/pdf" });
        const read = source.arrayBuffer.bind(source);
        source.arrayBuffer = async () => {
          source.arrayBuffer = read;
          return hold(await read());
        };
        pending = viewer.loadDocument(source);
      } else if (stage === "tab restore") {
        const load = viewer.loadDocument;
        viewer.loadDocument = async (...args) => {
          viewer.loadDocument = load;
          // The old PDF is loaded, but its saved annotations have not yet been applied.
          await load.apply(viewer, args);
          await hold(undefined);
        };
        workspace.selectTab(workspace.getTabs()[0].id);
      } else if (stage === "host save") {
        pending = workspace.resetWorkspace({
          save: async (entries) => {
            for (const entry of entries) {
              changes.push({
                tabId: entry.tabId,
                title: entry.title,
                pane: entry.pane,
                file: entry.source instanceof File ? entry.source.name : "",
                ids: entry.annotations.map(({ id }) => id),
                password: "password" in entry,
              });
            }
            return hold(true);
          },
        });
      } else {
        const save = viewer.saveDocument;
        viewer.saveDocument = async (...args) => {
          viewer.saveDocument = save;
          return hold(await save.apply(viewer, args));
        };
        if (stage === "split conflict") workspace.toggleSplitView();
        else workspace.addTab();
      }
      return {
        reached: () => paused,
        changes,
        release: async () => {
          release();
          const result = await pending;
          // Flush snapshot continuations and the resulting Lit update.
          await new Promise(requestAnimationFrame);
          await workspace.updateComplete;
          return result;
        },
      };
    },
    { stage, pdf: pdf("prior") },
  );
  await expect.poll(() => gate.evaluate((g) => g.reached())).toBe(true);
  if (stage === "host save") {
    const [tab] = (await workspaceState(ws)).tabs;
    expect(await gate.evaluate((g) => g.changes)).toEqual([
      {
        tabId: tab.id,
        title: tab.title,
        pane: "primary",
        file: "prior.pdf",
        ids: ["existing"],
        password: false,
      },
    ]);
  }
  return gate;
}

async function expectBlank(ws: Locator, oldIds: string[]) {
  const state = await workspaceState(ws);
  expect(state.tabs).toHaveLength(1);
  expect(oldIds).not.toContain(state.active);
  expect(state.tabs[0]).toMatchObject({ id: state.active, src: "" });
  expect(state.secondary).toBe(state.active);
  expect(state.split).toBe(false);
  expect(state.dirty).toBe(false);
  await expect(ws.locator('.tab-bar [role="tab"]')).toHaveCount(1);
  await expect(ws.locator('vellum-viewer[data-pane="secondary"]')).toHaveCount(0);
  const primary = ws.locator('vellum-viewer[data-pane="primary"]');
  await expect(primary.locator(".empty-state")).toBeVisible();
  await expect(primary.locator(".page-slot")).toHaveCount(0);
  expect(
    await primary.evaluate((el) => (el as VellumViewerElement).getLastLoadedSource()),
  ).toBeNull();
  return state;
}

for (const stage of ["file", "tab save", "tab restore", "split conflict", "host save"] as const) {
  test(`discard during ${stage} keeps the next workspace independent of late results (#1189)`, async ({
    page,
  }) => {
    const { ws, primary, tabs, add, errors } = await prepare(page, stage);
    const gate = await interrupt(ws, stage);
    const old = await workspaceState(ws);
    if (stage !== "file") expect(old.dirty).toBe(true);
    const oldIds = old.tabs.map(({ id }) => id);
    const events = await ws.evaluateHandle((el) => {
      const log: string[] = [];
      el.addEventListener("document-load", (event) =>
        log.push(`load-${(event as CustomEvent).detail.pageCount}`),
      );
      el.addEventListener("viewer-error", () => log.push("error"));
      return log;
    });
    try {
      // Explicit discard must complete while the old operation is still held.
      expect(
        await ws.evaluate((el) =>
          (el as VellumWorkspaceElement).resetWorkspace({ discardChanges: true }),
        ),
      ).toBe(true);
      const clean = await expectBlank(ws, oldIds);
      await openPdf(primary, "fresh");
      const result = await gate.evaluate((g) => g.release());
      if (stage === "host save") expect(result).toBe(false);
      expect(await workspaceState(ws)).toEqual(clean);
      expect(await events.jsonValue()).toEqual(["load-1"]);
      await expectPdf(primary, "fresh");
      await expectAnnotations(primary);
      await expect(ws.locator(".workspace-notice")).toHaveCount(0);
      await expect(tabs).toHaveCount(1);

      // A round trip forces the new session to use its own stored source.
      await add.click();
      await expect(primary.locator(".empty-state")).toBeVisible();
      await tabs.first().click();
      await expectPdf(primary, "fresh");
      await expectAnnotations(primary);
      await expect(tabs).toHaveCount(2);
      expect((await workspaceState(ws)).active).toBe(clean.active);
      expect(await events.jsonValue()).toEqual(["load-1", "load-1"]);
      expect(errors).toEqual([]);
    } finally {
      await gate.dispose();
      await events.dispose();
    }
  });
}

test("an edit made while the host saves requires fresh approval before reset (#1189)", async ({
  page,
}) => {
  const { ws, primary, errors } = await prepare(page, "host save");
  const before = await workspaceState(ws);
  expect(await ws.evaluate((el) => (el as VellumWorkspaceElement).resetWorkspace())).toBe(false);
  const gate = await interrupt(ws, "host save");
  try {
    await addRectangle(primary, "during-save", 0.55);
    expect(await gate.evaluate((g) => g.release())).toBe(false);
    expect(await workspaceState(ws)).toEqual(before);
    await expectPdf(primary, "prior");
    await expectAnnotations(primary, "existing", "during-save");
    const retry = await ws.evaluate(async (el) => {
      const ids: string[] = [];
      const cleared = await (el as VellumWorkspaceElement).resetWorkspace({
        save: async (changes) => {
          ids.push(...changes.flatMap(({ annotations }) => annotations.map(({ id }) => id)));
          return true;
        },
      });
      return { ids: ids.sort(), cleared };
    });
    expect(retry).toEqual({ ids: ["during-save", "existing"], cleared: true });
    await expectBlank(ws, [before.active]);
    expect(errors).toEqual([]);
  } finally {
    await gate.dispose();
  }
});
