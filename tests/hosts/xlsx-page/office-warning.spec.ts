import { expect, test } from "@playwright/test";
import {
  connectorWorkbook,
  dynamicWarningWorkbook,
  warningSheetName,
} from "../../../packages/core/tests/xlsx-page/office-warning-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("Korean Office connector warning localizes its expanded body #2462", async ({
  page: p,
}, info) => {
  await p.goto("/");
  const viewer = p.locator("vellum-viewer").first();
  await viewer.evaluate((element: HTMLElement & { locale: string }) => {
    element.locale = "ko";
  });
  await p.locator("#file-picker").setInputFiles({
    name: "connector.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(connectorWorkbook()),
  });
  const banner = p.getByTestId("document-warnings-banner");
  await expect(banner).toContainText("문서 변환 경고");
  await p.getByTestId("document-warnings-toggle").click();
  const body = p.getByTestId("document-warnings-list");
  await expect(body).toContainText("시트의 연결선 도형을 지원하지 않아 표시하지 않습니다.");
  await captureSheet(p, info, 2462);
  await viewer.evaluate((element: HTMLElement & { locale: string }) => {
    element.locale = "en";
  });
  await expect(body).toContainText("Sheet contains an unsupported connector drawing object.");
});

test("Office warning banner translates warning values as text, not markup #2462", async ({
  page: p,
}, info) => {
  await p.goto("/");
  const viewer = p.locator("vellum-viewer").first();
  await viewer.evaluate((element: HTMLElement & { locale: string }) => {
    element.locale = "ko";
  });
  await p.locator("#file-picker").setInputFiles({
    name: "warnings.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(dynamicWarningWorkbook()),
  });
  await p.getByTestId("document-warnings-toggle").click();
  const body = p.getByTestId("document-warnings-list");
  await expect(body).toContainText(
    `시트 “${warningSheetName}”의 스레드 댓글은 아직 지원하지 않습니다.`,
  );
  await expect(body).toContainText("수식 셀 1개는 저장된 결과가 없어 빈칸으로 표시합니다.");
  await expect(body.locator("img")).toHaveCount(0);
  await captureSheet(p, info, 2462);
  await viewer.evaluate((element: HTMLElement & { locale: string }) => {
    element.locale = "en";
  });
  await expect(body).toContainText(
    `Sheet "${warningSheetName}" contains threaded comments which are not yet supported.`,
  );
});
