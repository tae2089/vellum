import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { ContentEditCommand, ReplaceTextObjectResult } from "../../packages/core/src/index.js";
import type { VellumContentEditOverlayElement } from "../../packages/ui/src/components/content-edit-overlay.js";
import { loadDemoComponents } from "./load-demo-components";

const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");
const original = "QA Test Document";
const paragraph =
  "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen";
const examples = [
  { lines: 3, text: paragraph },
  { lines: 7, text: `${paragraph} ${paragraph} END482` },
];

async function mount(page: Page, locale: "ko" | "en") {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-content-edit-overlay");
  return page.evaluateHandle(
    async ({ url, locale, original }) => {
      const {
        createPdfFromMarkdown,
        PdfWorkerClient,
      }: typeof import("../../packages/core/src/index.js") = await import(url);
      const wasm = new URL("/vellum-assets/wasm", location.href).href;
      const editor = new PdfWorkerClient();
      await editor.init(wasm);
      await editor.open(createPdfFromMarkdown(original), "original.pdf");
      const overlay = document.createElement(
        "vellum-content-edit-overlay",
      ) as VellumContentEditOverlayElement;
      overlay.locale = locale;
      overlay.textObjects = await editor.getTextObjects(0);
      const commands: ContentEditCommand[] = [];
      let edit: Promise<ReplaceTextObjectResult> | undefined;
      overlay.addEventListener("vellum-content-edit-text", (event) => {
        const command = (event as CustomEvent<ContentEditCommand>).detail;
        commands.push(structuredClone(command));
        if (command.kind === "replace-text") {
          edit = editor.replaceTextObject(command.pageIndex, command.objectIndex, command.after);
        }
      });
      document.body.replaceChildren(overlay);
      await overlay.updateComplete;

      async function reopen() {
        if (!edit) throw new Error("Apply did not request a text replacement");
        const result = await edit;
        const bytes = await editor.saveDocument();
        editor.dispose();
        // Start with a fresh Worker so the observations come from the saved PDF.
        const reader = new PdfWorkerClient();
        try {
          await reader.init(wasm);
          const { pageCount } = await reader.open(bytes, "saved.pdf");
          const objects = await reader.getTextObjects(0);
          const { fullText, pageWidth, pageHeight } = await reader.getPageText(0);
          const scale = 2;
          const width = pageWidth * scale;
          const pixels = await reader.render(0, width, pageHeight * scale, 0);
          // A preview line break would put ink on another baseline.
          let top = pixels.length;
          let bottom = -1;
          for (let offset = 0; offset < pixels.length; offset += 4) {
            if (pixels[offset] >= 160) continue;
            const row = Math.floor(offset / (4 * width));
            top = Math.min(top, row);
            bottom = Math.max(bottom, row);
          }
          return {
            commands,
            result,
            pageCount,
            objects,
            fullText,
            inkHeight: (bottom - top + 1) / scale,
          };
        } finally {
          reader.dispose();
        }
      }
      return { commands, reopen };
    },
    { url: `/@fs/${core}`, original, locale },
  );
}

for (const locale of ["ko", "en"] as const) {
  for (const example of examples) {
    test(`${locale}: explain the ${example.lines}-line preview before applying one PDF text object (#1614)`, async ({
      page,
    }) => {
      const session = await mount(page, locale);
      const ui = getMessages(locale).ui;
      const host = page.locator("vellum-content-edit-overlay");
      await host.locator('[data-text-obj="0"]').click();
      const editor = host.getByRole("textbox", { name: ui.contentEditTextLabel });
      const apply = host.getByRole("button", { name: ui.contentEditApplyText });
      const notice = host.locator("[data-reflow-notice]");
      const preview = host.locator("[data-reflow-preview]");
      await expect(editor).toHaveValue(original);
      await editor.fill(example.text);
      await expect(preview).toBeVisible();
      await expect(preview.locator(":scope > div:first-child")).toHaveText(
        `${ui.reflowPreviewLines}: ${example.lines}`,
      );
      const lines = preview.locator(":scope > div:not(:first-child)");
      await expect(lines).toHaveCount(example.lines);
      expect((await lines.allTextContents()).join(" ")).toBe(example.text);

      await expect(notice).toBeVisible();
      await expect(notice).toHaveAttribute("id", "reflow-notice");
      await expect(notice).toHaveRole("status");
      await expect(notice).toHaveText(ui.contentEditSingleLineNotice);
      for (const control of [editor, apply]) {
        await expect(control).toHaveAttribute("aria-describedby", /\breflow-notice\b/);
        await expect(control).toHaveAccessibleDescription(ui.contentEditSingleLineNotice);
      }
      expect(await session.evaluate(({ commands }) => commands)).toEqual([]);
      await apply.click();
      const saved = await session.evaluate(({ reopen }) => reopen());
      expect(saved.commands).toEqual([
        {
          kind: "replace-text",
          pageIndex: 0,
          objectIndex: 0,
          before: original,
          after: example.text,
        },
      ]);
      expect(saved.result.replaced).toBe(true);
      expect(saved.pageCount).toBe(1);
      expect(saved.objects).toHaveLength(1);
      expect(saved.fullText).toBe(example.text);
      const [object] = saved.objects;
      expect(object.text).toBe(example.text);
      expect(saved.inkHeight).toBeGreaterThan(4);
      expect(saved.inkHeight).toBeLessThan(16);
      const right = object.rect.left + object.rect.width;
      if (example.lines === 7) {
        expect(saved.fullText).toMatch(/END482$/);
        expect(right).toBeGreaterThan(1);
      } else {
        expect(right).toBeLessThanOrEqual(1);
      }
    });
  }
}
