import { expect, test } from "@playwright/test";
import type { VellumFormBuilderElement } from "../../packages/ui/src/components/form-builder.js";
import { mountBuilder } from "./form-builder-fixture";

test("#4097 commits quoted options and cancels edits without changing the saved choices", async ({
  page,
}) => {
  const { builder } = await mountBuilder(page, "en");
  const original = ["Seoul, KR", '광주 "중앙"', "Tokyo"];
  await builder.evaluate((el, options) => {
    const host = el as VellumFormBuilderElement;
    host.controller.addField({
      id: "cities",
      pageIndex: 0,
      type: "select",
      name: "Cities",
      rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
      options,
    });
    host.selectedId = "cities";
  }, original);
  const input = builder.locator('input[data-field-prop="options"]');
  const stored = () =>
    builder.evaluate(
      (el) => (el as VellumFormBuilderElement).controller.getField("cities")?.options,
    );
  const savedText = String.raw`"Seoul, KR", "광주 \"중앙\"", Tokyo`;
  await expect(input).toHaveValue(savedText);

  await input.fill(String.raw`"서울, 대한민국", "광주 \"중앙\"", Osaka`);
  await input.press("Escape");
  await expect(input).toHaveValue(savedText);
  expect(await stored()).toEqual(original);

  await input.fill(String.raw`"서울, 대한민국", "광주 \"중앙\"", Osaka`);
  await input.press("Enter");
  expect(await stored()).toEqual(["서울, 대한민국", '광주 "중앙"', "Osaka"]);

  await input.fill('"unterminated');
  await input.press("Enter");
  expect(await stored()).toEqual(["서울, 대한민국", '광주 "중앙"', "Osaka"]);
  await input.press("Escape");
  await expect(input).toHaveValue(String.raw`"서울, 대한민국", "광주 \"중앙\"", Osaka`);
});
