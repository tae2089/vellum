import { expect, type Locator, test } from "@playwright/test";
import { mountHwpEditor } from "./hwp-editor";

type Report = { items: string[] } | null;

async function requestExport(editor: Locator, name: string) {
  await editor.evaluate((el) => {
    el.removeAttribute("data-request-id");
    el.addEventListener(
      "hwp-export",
      (event) => {
        const { requestId, includeReport } = (event as CustomEvent).detail;
        if (includeReport && Number.isInteger(requestId)) {
          el.setAttribute("data-request-id", String(requestId));
        }
      },
      { once: true },
    );
  });
  await editor.getByRole("button", { name, exact: true }).click();
  const id = await editor.getAttribute("data-request-id");
  expect(id).not.toBeNull();
  await expect(editor.locator(".banner")).toHaveCount(0);
  return Number(id);
}

async function deliver(editor: Locator, requestId: number, report: Report) {
  await editor.evaluate(
    (el, { requestId, report }) => {
      type Editor = HTMLElement & { setExportReport(id: number, result: Report): void };
      (el as Editor).setExportReport(requestId, report);
    },
    { requestId, report },
  );
}

for (const locale of ["ko", "en"] as const) {
  test(`distinguishes HWP loss warnings, empty and unavailable reports in ${locale} (#1101)`, async ({
    page,
  }) => {
    const editor = await mountHwpEditor(page, locale);
    const ko = locale === "ko";
    const alert = editor.getByRole("alert");
    const status = editor.getByRole("status");
    await expect(editor.locator(".banner")).toHaveCount(0);

    const first = await requestExport(editor, ko ? "HWP 저장" : "Export HWP");
    await deliver(editor, first, { items: ["image-omitted", "font-replaced"] });
    await expect(alert).toContainText(ko ? "일부 서식 또는 개체" : "Some formatting or objects");
    await expect(alert).toContainText("image-omitted");
    await expect(alert).toContainText("font-replaced");

    const second = await requestExport(editor, ko ? "HWPX 저장" : "Export HWPX");
    await deliver(editor, second, { items: [] });
    await expect(status).toContainText(ko ? "보고된 경고가 없습니다" : "No warnings were reported");
    await expect(alert).toHaveCount(0);

    const third = await requestExport(editor, ko ? "HML 저장" : "Export HML");
    await deliver(editor, third, null);
    await expect(alert).toContainText(
      ko ? "손실 여부를 확인할 수 없습니다" : "cannot determine whether content was lost",
    );
    await expect(alert).toContainText(
      ko ? "원본과 사본을 대조" : "Compare the original and the exported copy",
    );
    await expect(status).toHaveCount(0);
    await expect(alert).not.toContainText("image-omitted");

    await editor.getByRole("button", { name: ko ? "PDF 변환" : "Convert to PDF" }).click();
    await expect(editor.locator(".banner")).toHaveCount(0);
  });
}

test("keeps late HWP results out of newer exports, including PDF (#1101)", async ({ page }) => {
  const editor = await mountHwpEditor(page, "en");
  const first = await requestExport(editor, "Export HWP");
  const latest = await requestExport(editor, "Export HWP");
  expect(latest).not.toBe(first);
  await deliver(editor, first, { items: ["stale-warning"] });
  await expect(editor.locator(".banner")).toHaveCount(0);
  await deliver(editor, latest, { items: [] });
  await deliver(editor, first, { items: ["stale-warning"] });
  await expect(editor.getByRole("status")).toContainText("No warnings were reported");
  await expect(editor.getByRole("alert")).toHaveCount(0);

  const pending = await requestExport(editor, "Export HWP");
  await editor.getByRole("button", { name: "Convert to PDF" }).click();
  await deliver(editor, pending, null);
  await expect(editor.locator(".banner")).toHaveCount(0);
});
