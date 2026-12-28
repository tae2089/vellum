import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { para, run, textBox } from "./fixture";

test("PPTX wraps emoji sequences whole #2888", async ({ page: p }, info) => {
  const family = "👨‍👩‍👧‍👦";
  await openSlide(
    p,
    textBox(40, 40, 150, 300, para(run(family.repeat(9)))) +
      textBox(360, 40, 95, 300, para(run("한글".normalize("NFD").repeat(12)))),
  );
  await captureSlide(p, info, 2888);
  const spans = p.locator(".text-layer span");
  await expect(spans.first()).toBeAttached();
  const lines = (await spans.allTextContents()).map((line) => line.trim()).filter(Boolean);
  const families = lines.filter((line) => line.includes("👨"));
  expect(families.length).toBeGreaterThan(1);
  for (const line of families) expect(line.split(family).join("")).toBe("");
  const hangul = lines.filter((line) => !line.includes("👨"));
  for (const line of hangul) expect(line.normalize("NFC")).toMatch(/^[한글]+$/);
});
