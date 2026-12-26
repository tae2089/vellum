import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumWorkspaceElement } from "../../packages/ui/src/components/vellum-workspace.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { loadDemoComponents } from "./load-demo-components";
import { mountWorkspace } from "./mount-workspace";
import { replaceDocument } from "./replace-document";

const a = { tab: 1, label: "A", pages: 2, annotation: "rect-a" };
const b = { tab: 2, label: "B", pages: 3, annotation: "rect-b" };
const c = { tab: 3, label: "C", pages: 1, annotation: null };
type Sample = typeof a | typeof c;

async function expectDocument(pane: Locator, sample: Sample) {
  await expect(pane.locator(".page-input + span")).toHaveText(`/ ${sample.pages}`);
  const first = pane.locator('.page-slot[data-page="0"]');
  await expect(first.locator(".text-layer")).toContainText(
    `Vellum Perf Page 1 tab-${sample.label}-1`,
  );
  await expect(first.locator("canvas")).toBeInViewport();
  const items = pane.locator(".annot-item[data-annot-id]");
  await expect(items).toHaveCount(sample.annotation ? 1 : 0);
  if (sample.annotation) {
    await expect(items).toHaveAttribute("data-annot-id", sample.annotation);
    await expect(items).toBeVisible();
  }
  const ids = await pane.evaluate(async (el) => {
    const annotations = await (el as VellumViewerElement).getEngine().listAnnotations();
    return annotations.map(({ id }) => id);
  });
  expect(ids).toEqual(sample.annotation ? [sample.annotation] : []);
}

function samplePdf(sample: Sample): string {
  // Keep the PDF stream lengths and xref offsets intact while distinguishing the bodies.
  return buildTextPdf(sample.pages).toString("ascii").replaceAll("token-", `tab-${sample.label}-`);
}

async function openSample(pane: Locator, sample: Sample) {
  await replaceDocument(pane, {
    name: `${sample.label}.pdf`,
    mimeType: "application/pdf",
    buffer: Buffer.from(samplePdf(sample), "ascii"),
  });
  if (sample.annotation) {
    await pane.evaluate(async (el, id) => {
      const viewer = el as VellumViewerElement;
      await viewer.getEngine().addAnnotation({
        id,
        pageIndex: 0,
        rect: { x: 0.15, y: 0.24, width: 0.24, height: 0.1 },
        color: { r: 37, g: 99, b: 235, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
      });
      await viewer.syncAnnotations();
    }, sample.annotation);
  }
  await expectDocument(pane, sample);
}

async function openWorkspace(page: Page) {
  const ws = await mountWorkspace(page);
  const primary = ws.locator('vellum-viewer[data-pane="primary"]');
  const secondary = ws.locator('vellum-viewer[data-pane="secondary"]');
  const selection = ws.getByRole("combobox", { name: "Secondary pane tab" });
  await openSample(primary, a);
  for (const sample of [b, c]) {
    await ws.locator('button[data-action="add-tab"]').click();
    await expect(primary.locator(".empty-state")).toBeVisible();
    await openSample(primary, sample);
  }
  await ws.locator('button[data-action="toggle-split"]').click();

  async function expectSecondary(sample: Sample) {
    await expect(selection.locator("option:checked")).toHaveText(`Document ${sample.tab}`);
    await expectDocument(secondary, sample);
    await expectDocument(primary, c);
  }

  async function select(sample: Sample) {
    await selection.selectOption({ label: `Document ${sample.tab}` });
    await expectSecondary(sample);
  }

  async function interrupt(first: Sample, ...targets: Sample[]) {
    const switches = await ws.evaluateHandle(
      (el, targets) => {
        const workspace = el as VellumWorkspaceElement;
        const secondary = workspace.getViewerElement("secondary");
        if (!secondary) throw new Error("Missing secondary viewer");
        const tabs = workspace.getTabs();
        const log: { tab: number; pages: number; annotations: number }[] = [];
        // At the workspace the viewer has announced the PDF, but its async tab
        // restoration has not yet had a chance to write any saved annotations.
        function onLoad(event: Event) {
          if (event.composedPath()[0] !== secondary) return;
          const next = targets[log.length];
          log.push({
            tab: tabs.findIndex((tab) => tab.id === workspace.getSecondaryTabId()) + 1,
            pages: (event as CustomEvent).detail.pageCount,
            annotations: secondary?.shadowRoot?.querySelectorAll(".annot-item").length ?? -1,
          });
          if (log.length === targets.length) workspace.removeEventListener("document-load", onLoad);
          workspace.selectSecondaryTab(tabs[next - 1].id);
        }
        workspace.addEventListener("document-load", onLoad);
        return log;
      },
      targets.map(({ tab }) => tab),
    );
    try {
      await selection.selectOption({ label: `Document ${first.tab}` });
      const interrupted = [first, ...targets.slice(0, -1)];
      await expect
        .poll(() => switches.jsonValue(), { timeout: 15_000 })
        .toEqual(interrupted.map(({ tab, pages }) => ({ tab, pages, annotations: 0 })));
      await expectSecondary(targets[targets.length - 1]);
    } finally {
      await switches.dispose();
    }
  }

  await expectSecondary(b);
  return { ws, primary, secondary, selection, select, interrupt, expectSecondary };
}

test("leaving B on document-load does not capture an empty annotation list for B (#1341)", async ({
  page,
}) => {
  const { select, interrupt } = await openWorkspace(page);
  await select(a);
  await interrupt(b, a);
  await select(b);
  await select(a);
});

test("interrupting A and B in succession keeps both annotations out of C and on their own tabs (#1341)", async ({
  page,
}) => {
  const { select, interrupt } = await openWorkspace(page);
  await interrupt(a, b, c);
  await select(a);
  await select(b);
  await select(c);
});

test("selecting A in both panes in one task restores A without overwriting C (#1341)", async ({
  page,
}) => {
  const { ws, primary, secondary, selection, select } = await openWorkspace(page);
  await ws.evaluate((el) => {
    const workspace = el as VellumWorkspaceElement;
    const [first] = workspace.getTabs();
    workspace.selectSecondaryTab(first.id);
    workspace.selectTab(first.id);
  });
  const active = ws.locator('.tab-bar [aria-selected="true"] span');
  await expect(active).toHaveText("Document 1");
  await expect(selection.locator("option:checked")).toHaveText("Document 1");
  await expectDocument(primary, a);
  await expectDocument(secondary, a);

  await ws.locator(".tab-bar").getByText("Document 3", { exact: true }).click();
  await expect(active).toHaveText("Document 3");
  await expectDocument(primary, c);
  await expectDocument(secondary, a);
  await select(c);
  await select(b);
});

test("a file opened directly in A survives the pending capture of B and a round trip (#1341)", async ({
  page,
}) => {
  const { ws, secondary, select, expectSecondary } = await openWorkspace(page);
  const replacement = { tab: a.tab, label: "D", pages: 4, annotation: null };
  const gate = await ws.evaluateHandle(async (el) => {
    const workspace = el as VellumWorkspaceElement;
    const viewer = workspace.getViewerElement("secondary");
    if (!viewer) throw new Error("Missing secondary viewer");
    const engine = viewer.getEngine();
    const list = engine.listAnnotations;
    const held: string[] = [];
    const loads: number[] = [];
    viewer.addEventListener("document-load", (event) => {
      loads.push((event as CustomEvent).detail.pageCount);
    });
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Hold only B's actual Worker result. The directly opened file must still
    // be able to use listAnnotations while the workspace is capturing B.
    engine.listAnnotations = async () => {
      engine.listAnnotations = list;
      const annotations = await list.call(engine);
      held.push(...annotations.map(({ id }) => id));
      await wait;
      return annotations;
    };
    workspace.selectSecondaryTab(workspace.getTabs()[0].id);
    await workspace.updateComplete;
    return { release, held, loads };
  });
  try {
    await expect.poll(() => gate.evaluate(({ held }) => held)).toEqual([b.annotation]);
    await secondary.evaluate(async (el, pdf) => {
      const viewer = el as VellumViewerElement;
      await viewer.loadDocument(new File([pdf], "D.pdf", { type: "application/pdf" }));
    }, samplePdf(replacement));
    await expectSecondary(replacement);
    await gate.evaluate(async ({ release }) => {
      release();
      await new Promise(requestAnimationFrame);
    });
    await expectSecondary(replacement);
    await select(b);
    await select(replacement);
    expect(await gate.evaluate(({ loads }) => loads)).toEqual([
      replacement.pages,
      b.pages,
      replacement.pages,
    ]);
  } finally {
    await gate.evaluate(({ release }) => release());
    await gate.dispose();
  }
});

test("a tab selected before the first render loads in both newly mounted panes (#1341)", async ({
  page,
}) => {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-workspace");
  await page.route("**/initial-tab.pdf", (route) =>
    route.fulfill({ contentType: "application/pdf", body: buildTextPdf(2) }),
  );
  await page.evaluate(() => {
    const ws = document.createElement("vellum-workspace") as VellumWorkspaceElement;
    ws.style.cssText = "width: 100vw; height: 100vh";
    document.getElementById("root")?.replaceChildren(ws);
    const tab = ws.addTab("Initial", "/initial-tab.pdf");
    ws.splitMode = true;
    ws.selectSecondaryTab(tab.id);
  });
  for (const side of ["primary", "secondary"]) {
    const pane = page.locator(`vellum-workspace vellum-viewer[data-pane="${side}"]`);
    await expect(pane.locator(".page-input + span")).toHaveText("/ 2");
    await expect(pane.locator(".text-layer").first()).toContainText("Vellum Perf Page 1");
  }
});

test("closing during a different secondary tab's capture never reloads the primary (#1383)", async ({
  page,
}) => {
  await openWorkspace(page);
  const ws = page.locator("vellum-workspace");
  const left = ws.locator('vellum-viewer[data-pane="primary"]');
  await ws.evaluate((el) => {
    const workspace = el as VellumWorkspaceElement;
    workspace.selectSecondaryTab(workspace.getActiveTabId());
    workspace.splitMode = false;
  });
  await expect(ws.locator('vellum-viewer[data-pane="secondary"]')).toHaveCount(0);
  await expectDocument(left, c);
});
