import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "./replace-document";

const pdf = path.resolve("tests/fixtures/korean-sample.pdf");
const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");
type Failure = "PDF_WORKER_ABORTED" | "PDF_WORKER_ABORTED_UNSAVED";
type Session = {
  version: string;
  pages: number;
  checks: number;
  additions: number;
  saves: number;
  terminations: number;
};

async function observePdf(viewer: Locator, code: Failure) {
  return viewer.evaluateHandle(
    async (element, { code, fallbackUrl }) => {
      const host = element as VellumViewerElement;
      const engine = host.getEngine();
      const entry = performance
        .getEntriesByType("resource")
        .find((item) => new URL(item.name).pathname.endsWith("/packages/core/dist/index.js"));
      const api: typeof import("../../packages/core/src/index.js") = await import(
        entry?.name ?? fallbackUrl
      );
      if (!(engine instanceof api.VellumEngine)) throw new Error("Unexpected SDK instance");
      const sessions: Session[] = [];
      const byWorker = new WeakMap<Worker, Session>();
      const errors: string[] = [];
      host.addEventListener("viewer-error", (event) =>
        errors.push((event as CustomEvent).detail.code),
      );
      let armed: "render" | "rotatePage" | null = null;
      let interruptions = 0;
      function observe(worker: Worker) {
        const session: Session = {
          version: "",
          pages: 0,
          checks: 0,
          additions: 0,
          saves: 0,
          terminations: 0,
        };
        sessions.push(session);
        byWorker.set(worker, session);
        worker.addEventListener(
          "message",
          ({ data }) => {
            if (!data.ok) return;
            switch (data.type) {
              case "init":
                session.version = data.engineVersion;
                break;
              case "open":
                session.pages = data.document.pageCount;
                break;
              case "verifySignatures":
                session.checks++;
                break;
              case "addAnnotation":
                session.additions++;
                break;
              case "saveDocument":
                session.saves++;
                break;
            }
          },
          { capture: true },
        );
      }
      Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
        apply(send, worker: Worker, args) {
          const request = args[0];
          if (request?.type === "init" && !byWorker.has(worker)) observe(worker);
          if (
            armed &&
            byWorker.get(worker) === sessions[0] &&
            request?.type === armed &&
            request.pageIndex === 0 &&
            (armed === "rotatePage" || request.pixelWidth > 500)
          ) {
            // Substitute just one response. The WASM modules and all other calls are real.
            armed = null;
            interruptions++;
            const data = {
              id: request.id,
              ok: false,
              code: "PDF_WORKER_ABORTED",
              message: "Simulated PDF worker interruption",
            };
            queueMicrotask(() => worker.dispatchEvent(new MessageEvent("message", { data })));
            return;
          }
          return Reflect.apply(send, worker, args);
        },
      });
      Worker.prototype.terminate = new Proxy(Worker.prototype.terminate, {
        apply(terminate, worker: Worker, args) {
          const session = byWorker.get(worker);
          if (session) session.terminations++;
          return Reflect.apply(terminate, worker, args);
        },
      });

      return {
        messages: {
          en: api.formatErrorMessage(code, "en"),
          ko: api.formatErrorMessage(code, "ko"),
        },
        snapshot: () => ({ errors, sessions, interruptions }),
        arm(type: "render" | "rotatePage" = "render") {
          armed = type;
        },
        async verify() {
          const { hasSignatures, signatures } = await engine.verifySignatures();
          return { hasSignatures, signatures };
        },
        async add(id: string) {
          const color = { r: 0, g: 200, b: 70, a: 255 };
          await engine.addAnnotation({
            id,
            pageIndex: 0,
            rect: { x: 0.65, y: 0.7, width: 0.2, height: 0.1 },
            color,
            author: null,
            createdAt: null,
            kind: { type: "rectangle", strokeWidth: 0.004, fill: color },
          });
          await host.syncAnnotations();
          return (await engine.listAnnotations()).map((item) => item.id);
        },
        async saveAndReopen() {
          const bytes = await engine.saveDocument({ includeAnnotations: true, flatten: true });
          const file = new File([new Uint8Array(bytes)], "saved.pdf", { type: "application/pdf" });
          await host.loadDocument(file);
          return engine.getState().document?.pageCount;
        },
      };
    },
    { code, fallbackUrl: `/@fs/${core}` },
  );
}

async function hasSavedRectangle(viewer: Locator) {
  return viewer.locator('.page-slot[data-page="0"] canvas').evaluate((element) => {
    const canvas = element as HTMLCanvasElement;
    const ctx = canvas.getContext("2d");
    if (!ctx || !canvas.width || !canvas.height) return false;
    const [r, g, b] = ctx.getImageData(canvas.width * 0.75, canvas.height * 0.75, 1, 1).data;
    return r < 40 && g > 160 && b < 110;
  });
}

for (const unsaved of [false, true]) {
  const code = unsaved ? "PDF_WORKER_ABORTED_UNSAVED" : "PDF_WORKER_ABORTED";
  test(`${code} starts a new PDF Worker for verification, annotation and saving (#1710)`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.name));
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await expect(viewer).toBeVisible();
    const probe = await observePdf(viewer, code);
    const snapshot = () => probe.evaluate((probe) => probe.snapshot());
    const text = viewer.locator('.page-slot[data-page="0"] .text-layer');
    const alert = viewer.locator('[data-testid="worker-interruption"][role="alert"]');
    try {
      const messages = await probe.evaluate((probe) => probe.messages);
      await replaceDocument(viewer, pdf);
      await expect(text).toContainText("Vellum 한글 PDF", { timeout: 20_000 });
      expect(await hasSavedRectangle(viewer)).toBe(false);
      if (unsaved) {
        expect(await probe.evaluate((probe) => probe.add("before-interruption"))).toEqual([
          "before-interruption",
        ]);
        await expect(viewer.locator('[data-annot-id="before-interruption"]').first()).toBeVisible();
      }
      await probe.evaluate((probe) => probe.arm());
      await viewer.getByRole("button", { name: "Zoom in", exact: true }).click();
      await expect(alert).toBeVisible();
      await expect(alert).toHaveText(messages.en);
      await viewer.evaluate((host) => host.setAttribute("locale", "ko"));
      await expect(alert).toHaveText(messages.ko);
      expect(await snapshot()).toMatchObject({
        interruptions: 1,
        errors: [code],
        sessions: [
          {
            version: expect.stringContaining("pdfium-wasm"),
            pages: 2,
            additions: unsaved ? 1 : 0,
            saves: 0,
            terminations: 1,
          },
        ],
      });
      await replaceDocument(viewer, {
        name: "reopened.pdf",
        mimeType: "application/pdf",
        buffer: await readFile(pdf),
      });
      await expect(alert).toHaveCount(0);
      await expect(text).toContainText("Vellum 한글 PDF", { timeout: 20_000 });
      await expect.poll(async () => (await snapshot()).sessions[1]?.checks).toBe(1);
      expect(await probe.evaluate((probe) => probe.verify())).toEqual({
        hasSignatures: false,
        signatures: [],
      });
      await expect.poll(async () => (await snapshot()).sessions[1]?.checks).toBe(2);
      expect(await probe.evaluate((probe) => probe.add("after-recovery"))).toEqual([
        "after-recovery",
      ]);
      expect(await probe.evaluate((probe) => probe.saveAndReopen())).toBe(2);
      await expect.poll(() => hasSavedRectangle(viewer), { timeout: 20_000 }).toBe(true);
      const final = await snapshot();
      expect(final.errors).toEqual([code]);
      expect(final.interruptions).toBe(1);
      expect(final.sessions).toHaveLength(3);
      expect(final.sessions[1]).toMatchObject({
        version: expect.stringContaining("pdfium-wasm"),
        pages: 2,
        additions: 1,
        saves: 1,
        terminations: 1,
      });
      expect(final.sessions[2]).toMatchObject({
        version: expect.stringContaining("pdfium-wasm"),
        pages: 2,
        terminations: 0,
      });
      expect(pageErrors).toEqual([]);
    } finally {
      await probe.dispose();
    }
  });
}

test("a PDF Worker abort during a page edit emits a single unsaved warning (#1710)", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  const probe = await observePdf(viewer, "PDF_WORKER_ABORTED_UNSAVED");
  try {
    await replaceDocument(viewer, pdf);
    await probe.evaluate(async (p) => {
      await p.add("edit");
      p.arm("rotatePage");
    });
    await viewer.locator('[data-thumb-page="0"] [data-page-action="rotate"]').click();
    await expect(viewer.locator('[data-testid="worker-interruption"]')).toBeVisible();
    await viewer.evaluate((el) => (el as VellumViewerElement).getEngine().getPendingEdits());
    expect(await probe.evaluate((p) => p.snapshot())).toMatchObject({
      interruptions: 1,
      errors: ["PDF_WORKER_ABORTED_UNSAVED"],
    });
  } finally {
    await probe.dispose();
  }
});
