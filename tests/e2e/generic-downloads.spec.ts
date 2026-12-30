import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { openMore, openTool } from "../more-menu";
import { navigationPdf } from "./page-navigation-fixture";
import { replaceDocument } from "./replace-document";

const fileName = "studio-report.pdf";
const headings = ["Review map", "Working notes", "Final decision"];
const infoWorker = `/@fs/${path.resolve("tests/e2e/page-navigation-worker.ts").replaceAll(path.sep, "/")}`;
const genericNames = {
  save: "edited.pdf",
  extract: "extracted.pdf",
  flatten: "flattened.pdf",
  encrypt: "encrypted.pdf",
};
type Action = keyof typeof genericNames;

async function expectDocument(viewer: Locator, title: string, expected = headings) {
  const state = await viewer.evaluate(async (el, titles) => {
    const engine = (el as VellumViewerElement).getEngine();
    const doc = engine.getState().document;
    if (!doc) throw new Error("No open PDF");
    const matches = [];
    for (const { pageIndex } of doc.pages) {
      const { fullText } = await engine.getPageText(pageIndex);
      matches.push(fullText.includes(titles[pageIndex]));
    }
    return { title: doc.title, pages: doc.pageCount, matches };
  }, expected);
  expect(state).toEqual({ title, pages: expected.length, matches: expected.map(() => true) });
}

async function openViewer(page: Page, generic: boolean) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await expect(viewer).toHaveJSProperty("genericDownloadNames", false);
  if (generic) {
    await viewer.evaluate((el) => el.setAttribute("generic-download-names", ""));
    await expect(viewer).toHaveJSProperty("genericDownloadNames", true);
  }
  await replaceDocument(viewer, {
    name: fileName,
    mimeType: "application/pdf",
    buffer: Buffer.from(navigationPdf("append")),
  });
  await expectDocument(viewer, fileName);
  return viewer;
}

async function encryptionButton(viewer: Locator) {
  const hub = viewer.locator("vellum-tools-hub");
  await openTool(viewer, "security");
  const form = hub.locator("vellum-encryption-dialog form");
  // Test only the download name. Keep the temporary values inside the browser.
  await form.evaluate((form) => {
    const value = crypto.randomUUID();
    for (const name of ["userPassword", "confirmUserPassword", "ownerPassword"]) {
      const input = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
      if (input?.type !== "password") throw new Error("Expected a masked input");
      input.value = name === "ownerPassword" ? crypto.randomUUID() : value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  return form.locator('button[type="submit"]');
}

async function button(viewer: Locator, action: Action) {
  if (action === "encrypt") return encryptionButton(viewer);
  if (action === "extract") {
    const second = viewer.locator('[data-thumb-page="1"]');
    await second.hover();
    return second.locator('[data-page-action="extract"]');
  }
  if (action === "flatten") await openMore(viewer);
  return viewer.locator(`button[data-action="${action}-pdf"]`);
}

async function downloadPdf(viewer: Locator, action: Action, generic: boolean) {
  const trigger = await button(viewer, action);
  const [download] = await Promise.all([viewer.page().waitForEvent("download"), trigger.click()]);
  try {
    const name = download.suggestedFilename();
    const legacy =
      action === "extract" ? "studio-report-p2-edited.pdf" : "studio-report-edited.pdf";
    expect(name).toBe(generic ? genericNames[action] : legacy);
    expect(await download.failure()).toBeNull();
    await expectDocument(viewer, fileName);
    if (action === "encrypt") return;
    const buffer = await readFile(await download.path());
    return { name, buffer, mimeType: "application/pdf" };
  } finally {
    await download.delete();
  }
}

// The viewer uses the File name as its title. The PDF /Info is independent.
async function checkInternalInfo(page: Page, buffer: Buffer) {
  const result = await page.evaluate(
    async ({ url, data }) => {
      const worker = new Worker(url, { type: "module" });
      try {
        return await new Promise<{ title: boolean; author: boolean } | null>((resolve) => {
          worker.onmessage = ({ data }) => resolve(data);
          worker.onerror = () => resolve(null);
          worker.postMessage({
            wasm: new URL("/vellum-assets/wasm", location.href).href,
            pdf: new Uint8Array(data),
            title: "Review packet",
            author: "Editorial Team",
          });
        });
      } finally {
        worker.terminate();
      }
    },
    { url: infoWorker, data: Array.from(buffer) },
  );
  expect(result).toEqual({ title: true, author: true });
}

for (const generic of [false, true]) {
  test(`PDF exports use ${generic ? "generic" : "default"} names without changing the document (#1170)`, async ({
    page,
  }) => {
    const viewer = await openViewer(page, generic);
    const copies = [];
    for (const action of ["save", "extract", "flatten"] as const) {
      const file = await test.step(action, () => downloadPdf(viewer, action, generic));
      if (!file) throw new Error("Missing exported PDF");
      copies.push({ file, action });
    }
    await test.step("encrypt", () => downloadPdf(viewer, "encrypt", generic));
    await viewer.locator('[data-action="close-tools-hub"]').click();

    for (const { file, action } of copies) {
      await test.step(`reopen ${action}`, async () => {
        await checkInternalInfo(page, file.buffer);
        await replaceDocument(viewer, file);
        await expectDocument(viewer, file.name, action === "extract" ? [headings[1]] : headings);
      });
    }
  });
}

test("the genericDownloadNames property takes effect on an already open PDF (#1170)", async ({
  page,
}) => {
  const viewer = await openViewer(page, false);
  for (const enabled of [true, false]) {
    await viewer.evaluate(async (el, value) => {
      const host = el as VellumViewerElement;
      host.genericDownloadNames = value;
      await host.updateComplete;
    }, enabled);
    await downloadPdf(viewer, "save", enabled);
    await downloadPdf(viewer, "extract", enabled);
  }
});

test("a save keeps the generic name requested before the annotation check (#1170)", async ({
  page,
}) => {
  const viewer = await openViewer(page, true);
  await viewer.evaluate((el) => {
    const host = el as VellumViewerElement;
    const engine = host.getEngine();
    const list = engine.listAnnotations;
    // Arm the one-shot delay on the actual click, after any startup reads.
    host.addEventListener(
      "click",
      () => {
        engine.listAnnotations = async () => {
          engine.listAnnotations = list;
          const annotations = await list.call(engine);
          host.genericDownloadNames = false;
          await host.updateComplete;
          return annotations;
        };
      },
      { capture: true, once: true },
    );
  });
  await downloadPdf(viewer, "save", true);
  await expect(viewer).toHaveJSProperty("genericDownloadNames", false);
  await downloadPdf(viewer, "save", false);
});

test("long PDF download names keep their extension and extracted page number (#4190)", async ({
  page,
}) => {
  const longName = `${"A".repeat(117)}.pdf`;
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: longName,
    mimeType: "application/pdf",
    buffer: Buffer.from(navigationPdf("append")),
  });

  const save = await button(viewer, "save");
  for (const [trigger, suffix] of [
    [save, "-edited.pdf"],
    [viewer.locator('[data-thumb-page="0"] [data-page-action="extract"]'), "-p1-edited.pdf"],
    [viewer.locator('[data-thumb-page="1"] [data-page-action="extract"]'), "-p2-edited.pdf"],
  ] as const) {
    const [download] = await Promise.all([page.waitForEvent("download"), trigger.click()]);
    try {
      const name = download.suggestedFilename();
      expect(name.endsWith(suffix)).toBe(true);
      expect(name.length).toBeLessThanOrEqual(120);
      expect(await download.failure()).toBeNull();
    } finally {
      await download.delete();
    }
  }
});
