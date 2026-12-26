import { deflateSync } from "node:zlib";
import { expect, type Page, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { PdfAttachment, PdfAttachmentMeta } from "../../packages/core/src/pdf-attachments.js";
import type { MetadataReply } from "../../packages/core/src/worker/pdf-metadata-worker.js";
import { attachmentSamples, lazyAttachmentPdf } from "./pdf-attachment-lazy-fixture";
import { objectStreamPdf } from "./pdf-metadata-fixture";
import { replaceDocument } from "./replace-document";

type Read = { id: string; requestId: number };
type Thread = {
  listed: (PdfAttachmentMeta & { hasData: boolean })[];
  requests: Read[];
  replies: Read[];
  kinds: string[];
  limitExceeded?: boolean;
  stopped: boolean;
};
type Download = { fileName: string; id: string; bytes: number[]; cancelable: boolean };

async function observeAttachments(page: Page, delayFirst: boolean) {
  const handle = await page.evaluateHandle((delayFirst) => {
    const threads: Thread[] = [];
    const downloads: Download[] = [];
    const saves: string[] = [];
    let release: (() => void) | undefined;

    function monitor(worker: Worker) {
      const thread: Thread = { listed: [], requests: [], replies: [], kinds: [], stopped: false };
      threads.push(thread);
      worker.postMessage = new Proxy(worker.postMessage, {
        apply(send, receiver, args) {
          const request = args[0];
          if (request?.type === "read-attachment") {
            thread.requests.push({ id: request.id, requestId: request.requestId });
          }
          return Reflect.apply(send, receiver, args);
        },
      });
      const terminate = worker.terminate.bind(worker);
      worker.terminate = () => {
        terminate();
        thread.stopped = true;
      };
      let delayed: MessageEvent<MetadataReply> | undefined;
      worker.addEventListener("message", (event: MessageEvent<MetadataReply>) => {
        if (event === delayed) return;
        const { data } = event;
        thread.kinds.push(data.kind);
        if (data.kind === "listed") {
          thread.limitExceeded = data.value.limitExceeded === true;
          thread.listed = data.value.pdfAttachments.map((file) => ({
            ...file,
            hasData: "data" in file,
          }));
        } else if (data.kind === "attachment") {
          thread.replies.push({ id: data.value.id, requestId: data.requestId });
          // Hold a real decoded reply just before delivery to the SDK. A late message
          // after replacement must be harmless even if already queued on the UI thread.
          if (delayFirst && thread === threads[0] && !delayed) {
            event.stopImmediatePropagation();
            const reply = new MessageEvent("message", { data });
            delayed = reply;
            release = () => worker.dispatchEvent(reply);
          }
        }
      });
    }

    window.Worker = new Proxy(Worker, {
      construct(target, args) {
        const worker = Reflect.construct(target, args) as Worker;
        const path = new URL(String(args[0]), location.href).pathname;
        if (path.endsWith("/pdf-metadata-worker.js")) monitor(worker);
        return worker;
      },
    });
    document.addEventListener("attachment-download", (event) => {
      event.preventDefault();
      const { attachment } = (event as CustomEvent<{ attachment: PdfAttachment }>).detail;
      const { fileName, id, data } = attachment;
      downloads.push({ fileName, id, bytes: Array.from(data), cancelable: event.cancelable });
    });
    document.addEventListener(
      "click",
      (event) => {
        const link = event.target;
        if (link instanceof HTMLAnchorElement && link.download) {
          event.preventDefault();
          saves.push(link.download);
        }
      },
      true,
    );
    return {
      state: { threads, downloads, saves },
      release() {
        if (!release) throw new Error("Expected a pending attachment reply");
        release();
      },
    };
  }, delayFirst);
  return {
    state: () => handle.evaluate(({ state }) => state),
    release: () => handle.evaluate((session) => session.release()),
  };
}

function pdf(buffer: Buffer) {
  return { name: "review-package.pdf", mimeType: "application/pdf", buffer };
}

async function open(page: Page, locale: "ko" | "en", count = 3, delayFirst = false) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate((el, locale) => el.setAttribute("locale", locale), locale);
  const probe = await observeAttachments(page, delayFirst);
  await replaceDocument(viewer, pdf(lazyAttachmentPdf(count)));
  const tools = viewer.locator("vellum-tools-hub");
  await tools.locator('[data-action="toggle-tools-hub"]').click();
  await tools.locator('[data-tool-tab="attachments"]').click();
  const panel = tools.locator("vellum-attachment-panel");
  await expect(panel.locator(".att-item")).toHaveCount(count);
  return { viewer, panel, ...probe };
}

for (const locale of ["ko", "en"] as const) {
  test(`a ${locale} PDF lists only metadata and reads the selected Flate file by ID (#1486)`, async ({
    page,
  }) => {
    const ui = getMessages(locale).ui;
    const { panel, state } = await open(page, locale);
    const initial = await state();
    expect(initial.threads).toHaveLength(1);
    const [thread] = initial.threads;
    expect(thread.kinds).toEqual(["listed"]);
    expect(thread.requests).toEqual([]);
    expect(thread.stopped).toBe(false);
    expect(thread.listed).toHaveLength(attachmentSamples.length);
    expect(new Set(thread.listed.map(({ id }) => id)).size).toBe(attachmentSamples.length);
    expect(initial.downloads).toEqual([]);

    const selected: string[] = [];
    const expected: Download[] = [];
    for (const { fileName, content } of attachmentSamples) {
      const file = thread.listed.find((item) => item.fileName === fileName);
      if (!file) throw new Error(`Missing ${fileName} in PDF metadata`);
      const stored = deflateSync(content).length;
      expect(file).toMatchObject({ compressed: true, compressedSize: stored, hasData: false });
      const row = panel.locator(`[data-attachment-id="${file.id}"]`);
      await expect(row.locator(".att-name")).toHaveAttribute("title", fileName);
      await expect(row.locator(".att-sub")).toContainText(ui.attachmentStoredSize);
      await expect(row.locator(".att-sub")).toContainText(`${stored} B`);
      await row.getByRole("button", { name: `${ui.download} ${fileName}`, exact: true }).click();
      selected.push(file.id);
      expected.push({
        id: file.id,
        fileName,
        bytes: Array.from(Buffer.from(content)),
        cancelable: true,
      });
      await expect.poll(async () => (await state()).downloads).toEqual(expected);
      const { threads, saves } = await state();
      expect(threads).toHaveLength(1);
      const [{ requests, replies }] = threads;
      expect(requests.map(({ id }) => id)).toEqual(selected);
      expect(new Set(requests.map(({ requestId }) => requestId)).size).toBe(selected.length);
      expect(replies).toEqual(requests);
      expect(saves).toEqual([]);
      await expect(panel.getByRole("dialog")).toHaveCount(0);
    }
  });

  test(`the ${locale} attachment list accepts 256 files and reports the limit at 257 (#1486)`, async ({
    page,
  }) => {
    const { viewer, panel, state } = await open(page, locale, 256);
    const status = panel.getByRole("status");
    await expect(status).toHaveCount(0);
    const [first] = (await state()).threads;
    expect(first.listed).toHaveLength(256);
    expect(first.limitExceeded).toBe(false);
    expect(first.listed.every((entry) => !entry.hasData)).toBe(true);
    await replaceDocument(viewer, pdf(lazyAttachmentPdf(257)));
    await expect(status).toBeVisible();
    await expect(status).toHaveText(getMessages(locale).ui.attachmentCountLimit);
    await expect(panel.locator(".att-item")).toHaveCount(0);
    await expect(panel.locator('[data-action="download"]')).toHaveCount(0);
    const { threads } = await state();
    expect(threads).toHaveLength(2);
    expect(threads[1].limitExceeded).toBe(true);
    expect(threads[1].listed).toEqual([]);
    expect(threads.flatMap(({ requests }) => requests)).toEqual([]);
    await replaceDocument(viewer, pdf(lazyAttachmentPdf()));
    await expect(panel.locator(".att-item")).toHaveCount(3);
    await expect(status).toHaveCount(0);
  });
}

test("replacing a PDF terminates a pending attachment read and discards its reply (#1486)", async ({
  page,
}) => {
  const { viewer, panel, state, release } = await open(page, "en", 3, true);
  const ui = getMessages("en").ui;
  const button = panel.getByRole("button", { name: `${ui.download} schedule.txt`, exact: true });
  await button.click();
  await expect.poll(async () => (await state()).threads[0].replies).toHaveLength(1);
  await expect(button).toHaveAttribute("aria-busy", "true");
  const pending = await state();
  expect(pending.threads[0].stopped).toBe(false);
  expect(pending.downloads).toEqual([]);
  await replaceDocument(viewer, pdf(objectStreamPdf("B")));
  await expect(panel.locator(".att-name")).toHaveAttribute("title", "approval.txt");
  await expect.poll(async () => (await state()).threads[0].stopped).toBe(true);
  await release();
  await expect(panel.getByRole("dialog")).toHaveCount(0);
  const replacement = await state();
  expect(replacement.downloads).toEqual([]);
  const [{ id: replacementId }] = replacement.threads[1].listed;
  await panel.getByRole("button", { name: `${ui.download} approval.txt`, exact: true }).click();
  await expect
    .poll(async () => (await state()).downloads)
    .toEqual([
      {
        fileName: "approval.txt",
        id: replacementId,
        bytes: Array.from(Buffer.from("XYZ")),
        cancelable: true,
      },
    ]);
  const { threads, saves } = await state();
  expect(threads).toHaveLength(2);
  expect(threads[1].requests.map(({ id }) => id)).toEqual([replacementId]);
  expect(saves).toEqual([]);
});
