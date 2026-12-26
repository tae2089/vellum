import { expect, type Locator, type Page, test } from "@playwright/test";
import { coopCoepHeaders } from "../../apps/demo-isolation";
import { objectStreamPdf } from "./pdf-metadata-fixture";
import { replaceDocument } from "./replace-document";

const workerModule = /\/pdf-metadata-worker\.js(?:\?|$)/;

async function delayWorker(page: Page, requestNumber = 1) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route(workerModule, async (route) => {
    requests++;
    if (requests === requestNumber) await gate;
    await route.continue();
  });
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  return { viewer, release, requests: () => requests };
}

async function openPdf(viewer: Locator, edition: "A" | "B") {
  await replaceDocument(viewer, {
    name: `project-${edition}.pdf`,
    mimeType: "application/pdf",
    buffer: objectStreamPdf(edition),
  });
  const slot = viewer.locator('.page-slot[data-page="0"]');
  await expect(slot.locator(".text-layer")).toContainText(
    edition === "A" ? "Project overview" : "Final approval",
  );
  return slot.locator("canvas");
}

// Only accept a canvas once the dark teal heading has actually been painted.
async function paintedWidth(canvas: Locator) {
  return canvas.evaluate((node) => {
    const { width, height } = node as HTMLCanvasElement;
    const ctx = (node as HTMLCanvasElement).getContext("2d");
    if (!ctx || !width || !height) return 0;
    const [r, g, b, a] = ctx.getImageData(width / 2, height / 12, 1, 1).data;
    return r < 30 && g > 40 && g < 80 && b > 40 && b < 85 && a === 255 ? width : 0;
  });
}

async function openTools(viewer: Locator) {
  const tools = viewer.locator("vellum-tools-hub");
  await tools.locator('[data-action="toggle-tools-hub"]').click();
  await tools.locator('[data-tool-tab="layers"]').click();
  return tools;
}

async function checkTools(tools: Locator, layer: string, filename: string) {
  const panel = tools.locator("vellum-layer-panel");
  await expect(panel.locator(".layer-name")).toHaveText([layer]);
  await expect(panel.getByRole("checkbox", { name: layer, exact: true })).toBeChecked();
  await tools.locator('[data-tool-tab="attachments"]').click();
  const attachments = tools.locator("vellum-attachment-panel");
  await expect(attachments.locator(".att-item")).toHaveCount(1);
  await expect(attachments.locator(".att-name")).toHaveAttribute("title", filename);
  await expect(attachments.locator('[data-action="download"]')).toBeEnabled();
}

async function checkPending(tools: Locator) {
  await expect(tools.locator("vellum-layer-panel")).toBeVisible();
  await expect(tools.locator(".layer-item")).toHaveCount(0);
  await tools.locator('[data-tool-tab="attachments"]').click();
  await expect(tools.locator("vellum-attachment-panel")).toBeVisible();
  await expect(tools.locator(".att-item")).toHaveCount(0);
  await tools.locator('[data-tool-tab="layers"]').click();
}

test("the first page and zoom are usable before the PDF metadata Worker loads (#1533)", async ({
  page,
}) => {
  const { viewer, release, requests } = await delayWorker(page);
  try {
    const canvas = await openPdf(viewer, "A");
    await expect.poll(requests).toBe(1);
    await expect.poll(() => paintedWidth(canvas)).toBeGreaterThan(0);
    const before = await paintedWidth(canvas);
    await viewer.getByRole("button", { name: "Zoom in", exact: true }).click();
    await expect.poll(() => paintedWidth(canvas)).toBeGreaterThan(before);
    const tools = await openTools(viewer);
    await checkPending(tools);
    release();
    await checkTools(tools, "Annotations", "notes.txt");
  } finally {
    release();
  }
});

test("loaded layers and files are cleared while the next PDF waits for metadata (#1533)", async ({
  page,
}) => {
  const { viewer, release, requests } = await delayWorker(page, 2);
  try {
    await openPdf(viewer, "A");
    const first = await openTools(viewer);
    await checkTools(first, "Annotations", "notes.txt");
    await first.locator('[data-action="close-tools-hub"]').click();
    await openPdf(viewer, "B");
    await expect.poll(requests).toBe(2);
    const second = await openTools(viewer);
    await checkPending(second);
    release();
    await checkTools(second, "Approvals", "approval.txt");
  } finally {
    release();
  }
});

test("replacing a PDF stops its pending metadata Worker and shows only the new tools data (#1533)", async ({
  page,
}) => {
  const { viewer, release, requests } = await delayWorker(page);
  // Observe termination before releasing the delayed module. Do not depend on
  // the browser reporting the cancelled fetch or on an arbitrary grace period.
  const state = await page.evaluateHandle(() => {
    const observed = { firstStopped: false, created: 0 };
    window.Worker = new Proxy(Worker, {
      construct(target, args) {
        const worker = Reflect.construct(target, args) as Worker;
        const path = new URL(String(args[0]), location.href).pathname;
        if (path.endsWith("/pdf-metadata-worker.js")) {
          observed.created++;
          if (observed.created === 1) {
            const terminate = worker.terminate.bind(worker);
            worker.terminate = () => {
              terminate();
              observed.firstStopped = true;
            };
          }
        }
        return worker;
      },
    });
    return observed;
  });
  try {
    await openPdf(viewer, "A");
    await expect.poll(requests).toBe(1);
    expect(await state.jsonValue()).toEqual({ firstStopped: false, created: 1 });
    await openPdf(viewer, "B");
    await expect.poll(() => state.jsonValue()).toEqual({ firstStopped: true, created: 2 });
    release();
    const tools = await openTools(viewer);
    await checkTools(tools, "Approvals", "approval.txt");
    await expect(viewer.locator(".text-layer")).toContainText("Final approval");
  } finally {
    release();
    await state.dispose();
  }
});

test("a failed replacement leaves the current PDF's pending metadata available (#1533)", async ({
  page,
}) => {
  const { viewer, release, requests } = await delayWorker(page);
  try {
    await openPdf(viewer, "A");
    await expect.poll(requests).toBe(1);
    await viewer.locator("#file-picker").setInputFiles({
      name: "empty.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.alloc(0),
    });
    await expect(viewer.getByTestId("load-error-banner")).toContainText("empty.pdf");
    await expect(viewer.locator(".text-layer").first()).toContainText("Project overview");
    release();
    await checkTools(await openTools(viewer), "Annotations", "notes.txt");
  } finally {
    release();
  }
});

test("a metadata Worker error is reported separately and the PDF stays usable (#1533)", async ({
  page,
}) => {
  await page.route(workerModule, (route) =>
    route.fulfill({
      headers: coopCoepHeaders,
      contentType: "text/javascript",
      body: 'self.onmessage = () => self.postMessage({ kind: "error", code: "PDF_DATA_LIMIT_EXCEEDED" });',
    }),
  );
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  const diagnostic = await viewer.evaluateHandle((host) => {
    const reported: string[] = [];
    host.addEventListener("viewer-diagnostic", (event) =>
      reported.push((event as CustomEvent).detail.code),
    );
    return reported;
  });
  const canvas = await openPdf(viewer, "A");
  await expect.poll(() => diagnostic.jsonValue()).toEqual(["PDF_DATA_LIMIT_EXCEEDED"]);
  await expect.poll(() => paintedWidth(canvas)).toBeGreaterThan(0);
  await expect(viewer.getByTestId("load-error-banner")).toHaveCount(0);
  const tools = await openTools(viewer);
  await expect(tools.locator(".layer-item")).toHaveCount(0);
  await tools.locator('[data-tool-tab="attachments"]').click();
  await expect(tools.locator(".att-item")).toHaveCount(0);
});
