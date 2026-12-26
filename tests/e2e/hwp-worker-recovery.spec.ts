import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "./replace-document";

const hwp = path.resolve("tests/fixtures/korean-sample.hwp");
const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");
const timeout = "HWP_REQUEST_TIMEOUT";
const reopen = "HWP_REOPEN_REQUIRED";
type Action = "edit" | "export" | "search";
type Background = "renderSvg" | "getPageText";
type Session = { version: string; opened: number; actions: Action[]; terminations: number };

async function observeWorker(viewer: Locator, action: Action | Background, withSearch = false) {
  return viewer.evaluateHandle(
    async (host, { fallbackUrl, action, withSearch }) => {
      const entry = performance
        .getEntriesByType("resource")
        .find((item) => new URL(item.name).pathname.endsWith("/packages/core/dist/index.js"));
      const api: typeof import("../../packages/core/src/index.js") = await import(
        entry?.name ?? fallbackUrl
      );
      const engine = (host as VellumViewerElement).getEngine();
      if (!(engine instanceof api.VellumEngine)) throw new Error("Unexpected SDK instance");
      // Only the edit case needs an explicit adapter handle. Export and search use the defaults.
      const adapter = action === "edit" ? new api.HwpWasmDocumentAdapter() : null;
      if (adapter) engine.registerAdapter(adapter);
      const sessions: Session[] = [];
      const byWorker = new WeakMap<Worker, Session>();
      const errors: string[] = [];
      host.addEventListener("viewer-error", (event) =>
        errors.push((event as CustomEvent).detail.code),
      );
      let held = 0;
      let firstHeldAt = 0;
      let result: string | null = null;
      function observe(worker: Worker) {
        const session: Session = { version: "", opened: 0, actions: [], terminations: 0 };
        byWorker.set(worker, session);
        sessions.push(session);
        worker.addEventListener("message", ({ data }) => {
          if (!data.ok) return;
          if (data.type === "init") session.version = data.engineVersion;
          if (data.type === "open") session.opened++;
        });
        return session;
      }
      const delayed = withSearch ? [action, "search"] : [action];
      function shouldHold(worker: Worker, type: string) {
        if (!delayed.includes(type)) return false;
        if (action === "renderSvg" || action === "getPageText") {
          // Hold all concurrent reads for the first document, never the replacement.
          if (!sessions.length || byWorker.get(worker) !== sessions[0]) return false;
        } else if (held) return false;
        if (!held) firstHeldAt = Date.now();
        held++;
        return true;
      }
      Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
        apply(send, worker: Worker, args) {
          const type = args[0]?.type;
          if (type === "init" || type === "edit" || type === "export" || type === "search") {
            const session = byWorker.get(worker) ?? observe(worker);
            if (type !== "init") session.actions.push(type);
          }
          if (shouldHold(worker, type)) return;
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
      function startWrite() {
        const task = adapter
          ? adapter.applyEdit({
              op: "insertParagraph",
              sectionIndex: 0,
              paraIndex: 0,
              text: "예시",
            })
          : engine.saveDocument();
        void task.then(
          () => {
            result = "completed";
          },
          (error) => {
            result = error.code;
          },
        );
      }
      function messages(code: "HWP_REQUEST_TIMEOUT" | "HWP_REOPEN_REQUIRED") {
        return { ko: api.formatErrorMessage(code, "ko"), en: api.formatErrorMessage(code, "en") };
      }
      return {
        startWrite,
        messages,
        pending: () => ({ held, elapsed: Date.now() - firstHeldAt }),
        requestText() {
          // The viewport coalesces text reads per page. Add an independent SDK reader.
          void engine.getPageText(0).then(
            () => {
              result = "completed";
            },
            (error) => {
              result = error.code;
            },
          );
        },
        snapshot: () => ({ sessions, errors, result }),
        async search() {
          const found = await engine.search("Vellum");
          return found.matches.map((match) => match.pageIndex);
        },
      };
    },
    { fallbackUrl: `/@fs/${core}`, action, withSearch },
  );
}

async function expectNotice(
  viewer: Locator,
  messages: { ko: string; en: string },
  status = viewer.locator('.search-count[role="status"]'),
) {
  await expect(status).toBeVisible();
  await expect(status).toHaveText(messages.en);
  await viewer.evaluate((host) => host.setAttribute("locale", "ko"));
  await expect(status).toHaveText(messages.ko);
  await viewer.evaluate((host) => host.setAttribute("locale", "en"));
  await expect(status).toHaveText(messages.en);
}

async function reopenSample(viewer: Locator) {
  await replaceDocument(viewer, {
    name: "reopened.hwp",
    mimeType: "application/x-hwp",
    buffer: await readFile(hwp),
  });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText("Vellum", {
    timeout: 20_000,
  });
}

for (const action of ["edit", "export", "search"] as const) {
  test(`HWP ${action} times out once and requires an explicit reopen (#1312, #1346)`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.name));
    const start = new Date("2026-01-01T00:00:00Z");
    await page.clock.install({ time: start });
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await expect(viewer).toBeVisible();
    const probe = await observeWorker(viewer, action);
    const snapshot = () => probe.evaluate((probe) => probe.snapshot());
    try {
      const timedOut = await probe.evaluate((probe) => probe.messages("HWP_REQUEST_TIMEOUT"));
      const interrupted = await probe.evaluate((probe) => probe.messages("HWP_REOPEN_REQUIRED"));
      for (const notice of [timedOut, interrupted]) {
        expect(notice.ko).toContain(
          "저장하지 않은 편집 내용이 손실될 수 있습니다. 문서를 다시 열어 주세요.",
        );
        expect(notice.en).toContain("Unsaved edits may be lost. Reopen the document.");
      }
      expect(timedOut.ko).toContain("시간이 초과");
      expect(timedOut.en).toContain("timed out");
      await replaceDocument(viewer, hwp);
      const text = viewer.locator('.page-slot[data-page="0"] .text-layer');
      await expect(text).toContainText("HWP 5.0", { timeout: 20_000 });
      await viewer.getByRole("button", { name: "Search", exact: true }).click();
      const input = viewer.locator(".search-input");
      await input.fill("Vellum");
      await page.clock.pauseAt(new Date(start.getTime() + 60_000));
      if (action === "search") await input.press("Enter");
      else await probe.evaluate((probe) => probe.startWrite());

      const first = { version: "rhwp-wasm", opened: 1, actions: [action], terminations: 0 };
      const pending = { sessions: [first], errors: [], result: null };
      expect(await snapshot()).toEqual(pending);
      await page.clock.runFor(29_999);
      expect(await snapshot()).toEqual(pending);
      await page.clock.runFor(1);
      const stopped = { ...first, terminations: 1 };
      const result = action === "search" ? null : timeout;
      const errors = action === "search" ? [timeout] : [];
      await expect.poll(snapshot).toEqual({ sessions: [stopped], errors, result });
      await page.clock.resume();

      if (action === "search") await expectNotice(viewer, timedOut);
      await input.fill("한글");
      await input.press("Enter");
      await expectNotice(viewer, interrupted);
      errors.push(reopen);
      expect(await snapshot()).toEqual({ sessions: [stopped], errors, result });

      await input.press("Escape");
      await reopenSample(viewer);
      expect(await probe.evaluate((probe) => probe.search())).toEqual([0]);
      const fresh = { version: "rhwp-wasm", opened: 1, actions: ["search"], terminations: 0 };
      expect(await snapshot()).toEqual({ sessions: [stopped, fresh], errors, result });
      expect(pageErrors).toEqual([]);
    } finally {
      await probe.dispose();
    }
  });
}

for (const action of ["renderSvg", "getPageText"] as const) {
  test(`HWP ${action} interruption alerts once without a search and clears on reopen (#1312)`, async ({
    page,
  }) => {
    const start = new Date("2026-01-01T00:00:00Z");
    await page.clock.install({ time: start });
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await expect(viewer).toBeVisible();
    const probe = await observeWorker(viewer, action);
    const pending = () => probe.evaluate((probe) => probe.pending());
    const snapshot = () => probe.evaluate((probe) => probe.snapshot());
    const alert = viewer.locator('[data-testid="worker-interruption"][role="alert"]');
    try {
      const messages = await probe.evaluate((probe) => probe.messages("HWP_REQUEST_TIMEOUT"));
      await page.clock.pauseAt(new Date(start.getTime() + 60_000));
      await replaceDocument(viewer, hwp);
      // Both the main page and its thumbnail request SVG from the same Worker.
      await expect
        .poll(
          async () => {
            await page.clock.runFor(16);
            return (await pending()).held;
          },
          { timeout: 20_000 },
        )
        .toBeGreaterThanOrEqual(action === "renderSvg" ? 2 : 1);
      if (action === "getPageText") await probe.evaluate((probe) => probe.requestText());
      const { held, elapsed } = await pending();
      expect(held).toBeGreaterThanOrEqual(2);
      await page.clock.runFor(29_999 - elapsed);
      await expect(alert).toHaveCount(0);
      expect((await snapshot()).errors).toEqual([]);
      await page.clock.runFor(1);
      await page.clock.resume();
      await expectNotice(viewer, messages, alert);
      const stopped = { version: "rhwp-wasm", opened: 1, actions: [], terminations: 1 };
      const result = action === "getPageText" ? timeout : null;
      expect(await snapshot()).toEqual({ sessions: [stopped], errors: [timeout], result });
      await reopenSample(viewer);
      await expect(alert).toHaveCount(0);
      const fresh = { ...stopped, terminations: 0 };
      expect(await snapshot()).toEqual({ sessions: [stopped, fresh], errors: [timeout], result });
    } finally {
      await probe.dispose();
    }
  });
}

test("one Worker interruption during rendering and search emits one error (#1312)", async ({
  page,
}) => {
  const start = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: start });
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  const probe = await observeWorker(viewer, "renderSvg", true);
  try {
    await page.clock.pauseAt(new Date(start.getTime() + 60_000));
    await replaceDocument(viewer, hwp);
    await expect
      .poll(async () => {
        await page.clock.runFor(32);
        return probe.evaluate((p) => p.pending().held);
      })
      .toBeGreaterThanOrEqual(1);
    await viewer
      .getByRole("button", { name: "Search", exact: true })
      .evaluate((el) => (el as HTMLButtonElement).click());
    const input = viewer.locator(".search-input");
    await input.fill("한글");
    await input.press("Enter");
    await page.clock.runFor(30_000);
    await page.clock.resume();
    const message = await probe.evaluate((p) => p.messages("HWP_REQUEST_TIMEOUT"));
    await expect(viewer.locator("#search-status")).toHaveText(message.en);
    await expect(viewer.getByTestId("worker-interruption")).toHaveText(message.en);
    expect(await probe.evaluate((p) => p.snapshot().errors)).toEqual([timeout]);
    await input.press("Escape");
    await viewer
      .locator("#file-picker")
      .setInputFiles({ name: "empty.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(0) });
    await expect(viewer.getByTestId("load-error-banner")).toContainText("empty.pdf");
    await viewer.locator('[data-action="dismiss-load-error"]').click();
    await expect(viewer.getByTestId("worker-interruption")).toHaveText(message.en);
    await reopenSample(viewer);
    await expect(viewer.getByTestId("worker-interruption")).toHaveCount(0);
  } finally {
    await probe.dispose();
  }
});
