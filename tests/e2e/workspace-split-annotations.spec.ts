import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { mountWorkspace } from "./mount-workspace";
import { replaceDocument } from "./replace-document";

async function addRectangle(pane: Locator, id: string, x: number) {
  await pane.evaluate(
    async (el, { id, x }) => {
      const viewer = el as VellumViewerElement;
      await viewer.getEngine().addAnnotation({
        id,
        pageIndex: 0,
        rect: { x, y: 0.25, width: 0.14, height: 0.12 },
        color: { r: 37, g: 99, b: 235, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
      });
      await viewer.syncAnnotations();
    },
    { id, x },
  );
}

async function expectAnnotations(pane: Locator, ...ids: string[]) {
  const first = pane.locator('.page-slot[data-page="0"]');
  await expect(first.locator(".text-layer")).toContainText("Vellum Perf Page 1 token-1");
  await expect(first.locator("canvas")).toBeInViewport();
  await expect(first.locator(".annot-item")).toHaveCount(ids.length);
  for (const id of ids) {
    await expect(first.locator(`.annot-item[data-annot-id="${id}"]`)).toBeVisible();
  }
  const actual = await pane.evaluate(async (el) => {
    const annotations = await (el as VellumViewerElement).getEngine().listAnnotations();
    return annotations.map(({ id }) => id).sort();
  });
  expect(actual).toEqual(ids.sort());
}

async function openSplit(page: Page) {
  const ws = await mountWorkspace(page);
  const primary = ws.locator('vellum-viewer[data-pane="primary"]');
  const secondary = ws.locator('vellum-viewer[data-pane="secondary"]');
  const tabs = ws.locator('.tab-bar [role="tab"]');
  const split = ws.locator('button[data-action="toggle-split"]');
  await replaceDocument(primary, {
    name: "split-annotations.pdf",
    mimeType: "application/pdf",
    buffer: buildTextPdf(2),
  });
  await addRectangle(primary, "existing", 0.06);
  await expectAnnotations(primary, "existing");
  await split.click();
  await expectAnnotations(secondary, "existing");

  async function closeSplit() {
    await split.click();
    await expect(split).toHaveAttribute("aria-pressed", "false");
    await expect(secondary).toHaveCount(0);
  }
  return { ws, primary, secondary, tabs, split, closeSplit };
}

test("restoring a rectangle in the secondary pane does not conflict with a new primary annotation (#1359)", async ({
  page,
}) => {
  const { primary, secondary, tabs, closeSplit } = await openSplit(page);
  await addRectangle(primary, "primary-edit", 0.26);
  await expectAnnotations(primary, "existing", "primary-edit");
  await expectAnnotations(secondary, "existing");
  await closeSplit();
  await expectAnnotations(primary, "existing", "primary-edit");
  await expect(tabs).toHaveCount(1);
});

test("both annotated versions survive switching the primary pane to a blank tab before closing the split (#1359)", async ({
  page,
}) => {
  const { ws, primary, secondary, tabs, closeSplit } = await openSplit(page);
  const originalId = await tabs.getAttribute("data-tab-id");
  await addRectangle(primary, "primary-edit", 0.26);
  await addRectangle(secondary, "secondary-edit", 0.46);
  await expectAnnotations(primary, "existing", "primary-edit");
  await expectAnnotations(secondary, "existing", "secondary-edit");
  await ws.locator('button[data-action="add-tab"]').click();
  await expect(primary.locator(".empty-state strong")).toBeVisible();
  const blankId = await ws.locator('.tab-bar [aria-selected="true"]').getAttribute("data-tab-id");
  if (!originalId || !blankId || blankId === originalId)
    throw new Error("Missing blank or original tab");
  await closeSplit();
  await expect(tabs).toHaveCount(3);

  // Identify the new copy independently of where it appears and how its title is localized.
  const original = ws.locator(`.tab-bar [data-tab-id="${originalId}"]`);
  const copy = ws.locator(
    `.tab-bar [data-tab-id]:not([data-tab-id="${originalId}"]):not([data-tab-id="${blankId}"])`,
  );
  await original.locator("span").click();
  await expectAnnotations(primary, "existing", "primary-edit");
  await copy.locator("span").click();
  await expectAnnotations(primary, "existing", "secondary-edit");
  await original.locator("span").click();
  await expectAnnotations(primary, "existing", "primary-edit");
  await expect(tabs).toHaveCount(3);
});

test("a secondary-only annotation carries over without a conflict on the next split (#1359)", async ({
  page,
}) => {
  const { primary, secondary, tabs, split, closeSplit } = await openSplit(page);
  await addRectangle(secondary, "secondary-edit", 0.46);
  await expectAnnotations(secondary, "existing", "secondary-edit");
  await closeSplit();
  await expectAnnotations(primary, "existing", "secondary-edit");
  await expect(tabs).toHaveCount(1);
  await split.click();
  await expectAnnotations(secondary, "existing", "secondary-edit");
  await closeSplit();
  await expectAnnotations(primary, "existing", "secondary-edit");
  await expect(tabs).toHaveCount(1);
});

test("closing a split keeps an annotation completed after the initial snapshot read (#1359)", async ({
  page,
}) => {
  const { primary, secondary, tabs, split } = await openSplit(page);
  await addRectangle(secondary, "first", 0.26);
  await expectAnnotations(secondary, "existing", "first");

  const gate = await secondary.evaluateHandle((el) => {
    const engine = (el as VellumViewerElement).getEngine();
    const list = engine.listAnnotations;
    const held: string[] = [];
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Delay just the first completed read. Later edits and reads use the real Worker.
    engine.listAnnotations = async () => {
      engine.listAnnotations = list;
      const annotations = await list.call(engine);
      held.push(...annotations.map(({ id }) => id).sort());
      await wait;
      return annotations;
    };
    return { held, release };
  });
  try {
    await split.click();
    await expect.poll(() => gate.evaluate(({ held }) => held)).toEqual(["existing", "first"]);
    await expect(secondary).toBeVisible();
    await addRectangle(secondary, "second", 0.46);
    await expectAnnotations(secondary, "existing", "first", "second");
  } finally {
    await gate.evaluate(({ release }) => release());
    await gate.dispose();
  }
  await expect(secondary).toHaveCount(0);
  await expectAnnotations(primary, "existing", "first", "second");
  await expect(tabs).toHaveCount(1);
});
