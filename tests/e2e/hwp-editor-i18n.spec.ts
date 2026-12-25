import { expect, test } from "@playwright/test";

test("localizes HWP editor toolbar controls, accessible names, and textarea in ko/en (#1080)", async ({
  page,
}) => {
  await page.goto("/");

  await page.evaluate(() => {
    const existing = document.querySelector("vellum-hwp-editor");
    if (existing) existing.remove();
    const editor = document.createElement("vellum-hwp-editor");
    editor.setAttribute("locale", "ko");
    editor.setAttribute("id", "hwp-i18n-test");
    (editor as unknown as { paragraphText: string }).paragraphText = "한글 문단 테스트";
    document.body.prepend(editor);

    const events: unknown[] = [];
    (window as unknown as { __hwpEditEvents: unknown[] }).__hwpEditEvents = events;
    editor.addEventListener("hwp-edit", (e) => {
      events.push((e as CustomEvent).detail);
    });
  });

  const editor = page.locator("vellum-hwp-editor#hwp-i18n-test");
  await expect(editor).toBeVisible();

  // Korean locale: accessible names and labels are localized, symbols B/I/U preserved
  const toolbarKo = editor.getByRole("toolbar", { name: "HWP / HWPX 에디터" });
  await expect(toolbarKo).toBeVisible();

  const boldBtn = editor.getByRole("button", { name: "굵게" });
  const italicBtn = editor.getByRole("button", { name: "기울임" });
  const underlineBtn = editor.getByRole("button", { name: "밑줄" });
  await expect(boldBtn).toHaveText("B");
  await expect(italicBtn).toHaveText("I");
  await expect(underlineBtn).toHaveText("U");

  const centerBtnKo = editor.getByRole("button", { name: "가운데 정렬" });
  await expect(centerBtnKo).toBeVisible();
  await expect(editor.getByRole("button", { name: "표 삽입" })).toBeVisible();
  await expect(editor.getByRole("button", { name: "메모 삽입" })).toBeVisible();
  await expect(editor.getByRole("button", { name: "문단 추가" })).toBeVisible();
  await expect(editor.getByRole("textbox", { name: "HWP 문단 편집기" })).toBeVisible();

  // Verify existing edit commands still fire identically
  await centerBtnKo.click();
  await boldBtn.click();
  const emitted = await page.evaluate(
    () => (window as unknown as { __hwpEditEvents: unknown[] }).__hwpEditEvents,
  );
  expect(emitted).toEqual([
    { op: "applyParaFormat", sectionIndex: 0, paraIndex: 0, format: { align: "center" } },
    {
      op: "applyCharFormat",
      sectionIndex: 0,
      paraIndex: 0,
      start: 0,
      end: "한글 문단 테스트".length,
      format: { bold: true },
    },
  ]);

  // Switch to English locale and confirm all accessible names update
  await editor.evaluate((el) => {
    el.setAttribute("locale", "en");
  });
  await expect(editor.getByRole("toolbar", { name: "HWP / HWPX Editor" })).toBeVisible();
  await expect(editor.getByRole("button", { name: "Bold" })).toHaveText("B");
  await expect(editor.getByRole("button", { name: "Italic" })).toHaveText("I");
  await expect(editor.getByRole("button", { name: "Underline" })).toHaveText("U");
  await expect(editor.getByRole("button", { name: "Center" })).toBeVisible();
  await expect(editor.getByRole("button", { name: "+Table" })).toBeVisible();
  await expect(editor.getByRole("button", { name: "+Memo" })).toBeVisible();
  await expect(editor.getByRole("button", { name: "+Para" })).toBeVisible();
  await expect(editor.getByRole("textbox", { name: "HWP paragraph editor" })).toBeVisible();
});
