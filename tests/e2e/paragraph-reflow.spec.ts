import { expect, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { ContentEditCommand } from "../../packages/core/src/index.js";
import type { VellumContentEditOverlayElement } from "../../packages/ui/src/components/content-edit-overlay.js";
import { loadDemoComponents } from "./load-demo-components";

// At 12 pt, 60 pt fits five full-width characters or five Helvetica Ws.
// Lowercase letters have different advances, with a minimum of 0.55 em.
const samples = [
  {
    label: "Korean",
    locale: "ko",
    text: "한글문단을폭에맞춰서나눕니다",
    lines: ["한글문단을", "폭에맞춰서", "나눕니다"],
  },
  {
    label: "Chinese",
    locale: "en",
    text: "中文段落按指定宽度换行显示",
    lines: ["中文段落按", "指定宽度换", "行显示"],
  },
  {
    label: "wide uppercase",
    locale: "en",
    text: "WWWWWWWWWWWW",
    lines: ["WWWWW", "WWWWW", "WW"],
  },
  {
    label: "lowercase",
    locale: "en",
    text: "abcdefghijklmnopqrstuvwxyz",
    lines: ["abcdefghi", "jklmnopq", "rstuvwxy", "z"],
  },
  {
    label: "decomposed Hangul",
    locale: "ko",
    text: "한글자소를묶어서표시해요".normalize("NFD"),
    lines: ["한글자소를", "묶어서표시", "해요"].map((line) => line.normalize("NFD")),
  },
] as const;

for (const sample of samples) {
  test(`unspaced ${sample.label} wraps in the preview and applies as one unchanged string (#1445)`, async ({
    page,
  }) => {
    await page.goto("/");
    await loadDemoComponents(page, "vellum-content-edit-overlay");
    const session = await page.evaluateHandle(async (locale) => {
      const overlay = document.createElement(
        "vellum-content-edit-overlay",
      ) as VellumContentEditOverlayElement;
      overlay.locale = locale;
      overlay.reflowMaxWidthPts = 60;
      overlay.textObjects = [
        {
          pageIndex: 0,
          objectIndex: 1,
          text: "Original",
          fontSize: 12,
          matrix: [1, 0, 0, 1, 40, 660],
          rect: { left: 0.1, top: 0.1, width: 0.4, height: 0.2 },
        },
      ];
      const commands: ContentEditCommand[] = [];
      overlay.addEventListener("vellum-content-edit-text", (event) => {
        commands.push(structuredClone((event as CustomEvent<ContentEditCommand>).detail));
      });
      document.body.replaceChildren(overlay);
      await overlay.updateComplete;
      return { overlay, commands };
    }, sample.locale);

    const host = page.locator("vellum-content-edit-overlay");
    const box = host.locator('[data-text-obj="1"]');
    const editor = host.locator('[data-editor="text"] input');
    const preview = host.locator("[data-reflow-preview]");
    const lines = preview.locator(":scope > div:not(:first-child)");
    await box.click();
    await expect(lines).toHaveText(["Original"]);
    await editor.fill(sample.text);
    await expect(editor).toHaveValue(sample.text);
    await expect(preview.locator(":scope > div:first-child")).toHaveText(
      `${getMessages(sample.locale).ui.reflowPreviewLines}: ${sample.lines.length}`,
    );
    await expect(lines).toHaveText([...sample.lines]);
    // Compare the raw code units as well, including all decomposed jamo.
    expect((await lines.allTextContents()).join("")).toBe(sample.text);
    await expect(box).toHaveAttribute("title", "Original");
    await host.locator('[data-action="apply-text"]').click();
    await expect(box).toHaveAttribute("title", sample.text);
    expect(
      await session.evaluate(({ overlay, commands }) => ({
        text: overlay.textObjects[0]?.text,
        commands,
      })),
    ).toEqual({
      text: sample.text,
      commands: [
        {
          kind: "replace-text",
          pageIndex: 0,
          objectIndex: 1,
          before: "Original",
          after: sample.text,
        },
      ],
    });
  });
}
