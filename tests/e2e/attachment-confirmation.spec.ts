import { expect, type Page, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { VellumAttachmentPanelElement } from "../../packages/ui/src/components/attachment-panel.js";
import { openTool } from "../more-menu";
import { loadDemoComponents } from "./load-demo-components";
import { replaceDocument } from "./replace-document";

function withAttachments(text: string, unicodeFileName?: string) {
  const unicodeName = unicodeFileName
    ? ` /UF <feff${Buffer.from(unicodeFileName, "utf16le").swap16().toString("hex")}>`
    : "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(notes.txt) 4 0 R (summary.txt) 6 0 R] >> >> >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 640] /Resources << >> >>",
    "<< /Type /Filespec /F (notes.txt) /EF << /F 5 0 R >> >>",
    "<< /Type /EmbeddedFile /Subtype /text#2Fplain /Length 5 >>\nstream\nFirst\nendstream",
    `<< /Type /Filespec /F (summary.txt)${unicodeName} /EF << /F 7 0 R >> >>`,
    `<< /Type /EmbeddedFile /Subtype /text#2Fplain /Length ${text.length} >>\nstream\n${text}\nendstream`,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return {
    name: "attachments.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(pdf, "ascii"),
  };
}

// Let the SDK create and click a real blob link, but keep the download inside the test page.
async function observeDownloads(page: Page) {
  const state = await page.evaluateHandle(() => {
    const events: string[] = [];
    const files: Promise<string>[] = [];
    document.addEventListener("attachment-download", (event) => {
      const { attachment } = (event as CustomEvent).detail;
      events.push(`request:${attachment.fileName}`);
    });
    document.addEventListener(
      "click",
      (event) => {
        const link = event.target;
        if (
          !(link instanceof HTMLAnchorElement) ||
          !link.download ||
          !link.href.startsWith("blob:")
        )
          return;
        event.preventDefault();
        events.push(`save:${link.download}`);
        files.push(fetch(link.href).then((response) => response.text()));
      },
      true,
    );
    return { events, files };
  });
  return {
    events: () => state.evaluate(({ events }) => events),
    files: () => state.evaluate(({ files }) => Promise.all(files)),
  };
}

async function openAttachments(page: Page, locale: "ko" | "en") {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate((el, language) => el.setAttribute("locale", language), locale);
  await replaceDocument(viewer, withAttachments("Selected text"));
  const tools = viewer.locator("vellum-tools-hub");
  await openTool(viewer, "attachments");
  const panel = tools.locator("vellum-attachment-panel");
  await expect(panel.locator(".att-item")).toHaveCount(2);
  const button = panel.locator('[data-attachment-id="att-7"] button[data-action="download"]');
  const dialog = panel.locator('dialog[data-action="confirm-dialog"]');
  const approve = dialog.locator('[data-action="confirm"]');
  const downloads = await observeDownloads(page);
  return { viewer, tools, panel, button, dialog, approve, downloads };
}

const request = "request:summary.txt";

test("#4191 attachment labels and downloads preserve Unicode grapheme boundaries", async ({
  page,
}) => {
  const prefix = `Review ${"i".repeat(107)}`;
  const rawName = `${prefix}e\u0301xa.PDF`;
  const savedName = `${prefix}….PDF`;
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, withAttachments("Selected text", rawName));
  await openTool(viewer, "attachments");
  const row = viewer.locator('[data-attachment-id="att-7"]');
  await expect(row.locator(".att-name")).toHaveAttribute("title", savedName);
  await expect(row.locator(".att-base")).toHaveText(`${prefix}…`);
  await expect(row.locator(".att-ext")).toHaveText(".pdf");

  const downloads = await observeDownloads(page);
  await row.locator('button[data-action="download"]').click();
  await viewer.locator('dialog[data-action="confirm-dialog"] [data-action="confirm"]').click();
  await expect.poll(downloads.events).toEqual([`request:${rawName}`, `save:${savedName}`]);
});

for (const locale of ["ko", "en"] as const) {
  test(`Tools Hub only saves the selected attachment after approval in ${locale} (#921)`, async ({
    page,
  }) => {
    const ui = getMessages(locale).ui;
    const { viewer, panel, button, dialog, approve, downloads } = await openAttachments(
      page,
      locale,
    );
    await viewer.evaluate((el) => {
      el.addEventListener("attachment-download", (event) => event.preventDefault(), { once: true });
    });
    await button.click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(downloads.events).toEqual([request]);

    await button.click();
    await expect(dialog).toHaveAccessibleName(ui.attachmentsTitle);
    await expect(dialog.locator("#confirm-message")).toHaveText(ui.confirmAttachmentDownload);
    await expect(dialog).not.toContainText(/notes\.txt|summary\.txt|Selected text|First/);
    const cancel = dialog.locator('[data-action="cancel"]');
    await expect(cancel).toBeFocused();
    await cancel.click();
    await expect(button).toBeFocused();
    await button.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await downloads.events()).toEqual([request, request, request]);

    await button.click();
    await panel
      .locator(".dl-btn")
      .first()
      .evaluate((el: HTMLButtonElement) => el.click());
    await expect(dialog).toHaveCount(1);
    await expect(approve).toHaveAccessibleName(ui.download);
    expect(await downloads.events()).toEqual([request, request, request, request]);
    const oldButton = await approve.elementHandle();
    await approve.click();
    await expect(dialog).toHaveCount(0);
    await oldButton?.evaluate((el) => el.click());
    expect(await downloads.events()).toEqual([
      request,
      request,
      request,
      request,
      "save:summary.txt",
    ]);
    expect(await downloads.files()).toEqual(["Selected text"]);
  });
}

test("attachment approval expires on document replacement, detachment and list changes (#921)", async ({
  page,
}) => {
  const { viewer, tools, panel, button, dialog, approve, downloads } = await openAttachments(
    page,
    "en",
  );
  await button.click();
  const oldButton = await approve.elementHandle();
  await replaceDocument(viewer, withAttachments("Revised text"));
  await expect(dialog).toHaveCount(0);
  await oldButton?.evaluate((el) => el.click());
  expect(await downloads.events()).toEqual([request]);

  await button.click();
  const detachedButton = await approve.elementHandle();
  await tools
    .locator('[data-action="close-tools-hub"]')
    .evaluate((el: HTMLButtonElement) => el.click());
  await expect(panel).toHaveCount(0);
  await detachedButton?.evaluate((el) => el.click());
  expect(await downloads.events()).toEqual([request, request]);

  await openTool(viewer, "attachments");
  await button.click();
  await approve.evaluate((el: HTMLButtonElement) => {
    const host = (el.getRootNode() as ShadowRoot).host as VellumAttachmentPanelElement;
    el.click();
    host.attachments = [...host.attachments];
  });
  await expect(dialog).toHaveCount(0);
  expect(await downloads.events()).toEqual([request, request, request]);
});

test("standalone attachment panel preserves its cancelable immediate download (#921)", async ({
  page,
}) => {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-attachment-panel");
  const downloads = await observeDownloads(page);
  await page.evaluate(() => {
    const panel = document.createElement("vellum-attachment-panel") as VellumAttachmentPanelElement;
    panel.attachments = [
      {
        id: "test",
        fileName: "summary.txt",
        compressed: false,
        mimeType: "text/plain",
        description: "",
        size: 5,
        data: new TextEncoder().encode("First"),
      },
    ];
    panel.addEventListener("attachment-download", (event) => event.preventDefault(), {
      once: true,
    });
    document.body.replaceChildren(panel);
  });
  const panel = page.locator("vellum-attachment-panel");
  await panel.locator(".dl-btn").click();
  expect(await downloads.events()).toEqual([request]);
  await panel.locator(".dl-btn").click();
  await expect(panel.locator("dialog")).toHaveCount(0);
  expect(await downloads.events()).toEqual([request, request, "save:summary.txt"]);
  expect(await downloads.files()).toEqual(["First"]);
});
