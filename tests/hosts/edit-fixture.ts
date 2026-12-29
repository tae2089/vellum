import { expect, type Page, type TestInfo } from "@playwright/test";
import { annotate, openComments } from "../more-menu";

export const form = "tests/fixtures/acroform-sample.pdf";
export const sample = "tests/fixtures/korean-sample.pdf";
export const nameField = (p: Page) => p.locator('[data-field-name="applicant_name"]');
export const comments = openComments;
export const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });

export async function openFile(p: Page, path: string, workspace = false) {
  await p.goto(workspace ? "/workspace.html" : "/");
  await p.locator("#file-picker").setInputFiles(path);
  await expect(p.locator(".page-slot canvas").first()).toBeVisible();
  if (path !== sample) await expect(nameField(p)).toBeVisible();
}
export async function save(p: Page, info: TestInfo, file: string) {
  const download = p.waitForEvent("download");
  await button(p, "Save PDF").click();
  const path = info.outputPath(file);
  await (await download).saveAs(path);
  return path;
}
export async function thread(p: Page, info: TestInfo) {
  await openFile(p, form);
  await annotate(p);
  await button(p, "Note").click();
  await p.locator(".note-input").fill("Root QA");
  await p
    .locator(".annotation-layer")
    .first()
    .click({ position: { x: 135, y: 330 } });
  await comments(p);
  await p.locator(".reply-input").fill("Child QA");
  await button(p, "Reply").click();
  await expect(p.locator(".review-reply")).toContainText("Child QA");
  await p.locator("[data-action=set-status]").selectOption("accepted");
  await expect(p.locator("[data-action=set-status]")).toHaveValue("accepted");
  return save(p, info, "thread.pdf");
}
export async function evidence(p: Page, n: number) {
  if (process.env.VELLUM_EVIDENCE && p.viewportSize() && p.url().includes(":5283/")) {
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/${n}.png` });
  }
}
