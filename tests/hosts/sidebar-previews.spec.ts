import { expect, type Page, test } from "@playwright/test";
import { button } from "./edit-fixture";

async function expectPainted(page: Page) {
  const previews = page.locator(".thumb-canvas");
  await expect(previews.first()).toBeVisible();
  for (const canvas of await previews.all()) {
    if (!(await canvas.evaluate((el) => el.getBoundingClientRect().top < innerHeight))) continue;
    await expect(canvas).toHaveAttribute(
      "data-rendered-page",
      (await canvas.getAttribute("data-page")) ?? "",
    );
    const painted = await canvas.evaluate((el: HTMLCanvasElement) => {
      const data = el.getContext("2d")?.getImageData(0, 0, el.width, el.height).data;
      return data?.some((value, index) => index % 4 === 0 && value < 245 && data[index + 3] > 0);
    });
    expect(painted).toBe(true);
  }
}

test("returning to Pages paints new thumbnails after replacement or load failure #2382", async ({
  page: p,
}, info) => {
  await p.goto("/");
  const picker = p.locator("#file-picker");
  const tab = (name: string) => p.getByRole("tab", { name, exact: true }).click();
  for (const [file, other] of [
    ["korean-sample.pptx", "Outline"],
    ["korean-sample.xlsx", "Comments"],
    ["rich-korean-sample.docx", "Outline"],
    ["korean-sample.hwp", "Comments"],
  ] as const) {
    await picker.setInputFiles(`tests/fixtures/${file}`);
    await expect(p.getByRole("status", { name: "Document status announcements" })).toHaveText(
      /Page 1 of/,
    );
    await expectPainted(p);
    if (file.endsWith(".hwp")) {
      await picker.setInputFiles({
        name: "corrupt.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: Buffer.from("bad zip"),
      });
      await expect(p.getByRole("alert")).toContainText("corrupt.docx");
    }
    await tab(other);
    await expect(p.locator(".thumb-canvas")).toHaveCount(0);
    await tab("Pages");
    await expectPainted(p);
    if (process.env.VELLUM_EVIDENCE && info.project.name === "wc" && file.endsWith(".pptx")) {
      await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2382.png` });
    }
    await button(p, "Hide Panel").click();
    await expect(p.locator(".thumb-canvas")).toHaveCount(0);
    await button(p, "Show Panel").click();
    await expectPainted(p);
  }
});
